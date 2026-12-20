// Can a record be spread? (`{ ...p, x: 1 }`, emit.ts objectSpread). An object that comes from JavaScript
// (a parameter of an exported function, a part of one, a value stored from it, the result of JSON.parse…) may
// have more own keys than the declared ones, or in another order: JS would copy all of them with the spread, in their
// order, while the native record only has its fields in declaration order. A record made in XTR (a literal, which already
// lists its fields in that order, TSN047) has exactly those keys.
//
// The question is conservative: `newInXtr(e)` is true only if `e` is certainly a record made in XTR:
//   - an object literal (or `c ? a : b` with both sides like that);
//   - a local variable whose initial value and all its assignments are;
//   - a call to a local function whose `return`s are;
//   - a parameter of a local function that is not exported, not used as a value, and receives such a value in all its
//     calls (in that position, or its default value).
// Nothing else is: parameters of exported functions, methods and callbacks, fields and elements (a field of a local
// record may have received a JS object), `this.x`, `Map.get`, `JSON.parse`…
//
// Cycles (recursive functions, functions calling each other) are resolved by assuming true while computing (the
// greatest fixed point): a JS object can only enter through a leaf that is not new, which gives false without assuming
// anything. That is why a false is always cached, and a true only if it did not depend on any assumption.
import ts from 'typescript';

let CH: ts.TypeChecker | undefined;
const falseNodes = new Set<ts.Node>();
const certain = new Set<ts.Node>();
const inProgress = new Set<ts.Node>();
let assumptions = 0;

export function useCheckerOrigin(ch: ts.TypeChecker): void {
  CH = ch;
  falseNodes.clear();
  certain.clear();
  inProgress.clear();
}

function sin(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
  return e;
}

function symbol(n: ts.Node): ts.Symbol | undefined {
  let s = CH?.getSymbolAtLocation(n);
  if (s && s.flags & ts.SymbolFlags.Alias) s = CH!.getAliasedSymbol(s);
  return s;
}

/** A question about a node (a function, a parameter, a variable), with the cycle handling and caching described above. */
function memo(n: ts.Node, compute: () => boolean): boolean {
  if (falseNodes.has(n)) return false;
  if (certain.has(n)) return true;
  if (inProgress.has(n)) {
    assumptions++;
    return true;
  }
  inProgress.add(n);
  const before = assumptions;
  let r = false;
  try {
    r = compute();
  } finally {
    inProgress.delete(n);
  }
  if (!r) falseNodes.add(n);
  else if (assumptions === before) certain.add(n);
  return r;
}

/** `e` is certainly a record made in XTR (see above). */
export function newInXtr(e0: ts.Expression): boolean {
  if (!CH) return false;
  const e = sin(e0);
  if (ts.isObjectLiteralExpression(e)) return true;
  if (ts.isConditionalExpression(e)) return newInXtr(e.whenTrue) && newInXtr(e.whenFalse);
  if (ts.isCallExpression(e)) {
    const f = funcOf(e.expression);
    return f !== undefined && memo(f, () => returnsNew(f));
  }
  if (ts.isIdentifier(e)) {
    const d = symbol(e)?.valueDeclaration;
    if (!d) return false;
    if (ts.isParameter(d)) return memo(d, () => newParameter(d));
    if (ts.isVariableDeclaration(d)) return memo(d, () => newVariable(d));
  }
  return false;
}

type Func = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

/** The local function (with a body) that `callee` calls, if it is one. */
function funcOf(callee: ts.Expression): Func | undefined {
  const d = symbol(sin(callee))?.valueDeclaration;
  if (d && ts.isFunctionDeclaration(d) && d.body) return d;
  if (d && ts.isVariableDeclaration(d) && d.initializer) {
    const i = sin(d.initializer);
    if (ts.isArrowFunction(i) || ts.isFunctionExpression(i)) return i;
  }
  return undefined;
}

/** The `return`s of `f` (excluding those of nested functions) return a record made in XTR. */
function returnsNew(f: Func): boolean {
  if (!f.body) return false;
  if (!ts.isBlock(f.body)) return newInXtr(f.body);
  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok || ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    if (ts.isReturnStatement(n)) {
      if (!n.expression || !newInXtr(n.expression)) ok = false;
      return;
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(f.body, visit);
  return ok;
}

/** The name of the function `f` (its declaration or the variable holding it), if it has one. */
function nameOf(f: Func): ts.Identifier | undefined {
  if (ts.isFunctionDeclaration(f)) return f.name;
  const v = f.parent;
  if (ts.isVariableDeclaration(v) && ts.isIdentifier(v.name) && v.initializer && sin(v.initializer) === f) return v.name;
  return undefined;
}

/** `s` is exported by its file (with `export function`, `export { f }` or a re-export). */
function exported(s: ts.Symbol, sf: ts.SourceFile): boolean {
  const mod = CH!.getSymbolAtLocation(sf);
  if (!mod) return false;
  return CH!.getExportsOfModule(mod).some((x) => x === s || (x.flags & ts.SymbolFlags.Alias && CH!.getAliasedSymbol(x) === s));
}

/** The occurrences of the symbol `s` in `sf`, excluding its declaration. */
function uses(s: ts.Symbol, sf: ts.SourceFile, decl: ts.Identifier): ts.Identifier[] {
  const out: ts.Identifier[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n !== decl && n.text === decl.text && symbol(n) === s) out.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** A parameter of a local, non-exported function that is only called, always with a record made in XTR. */
function newParameter(p: ts.ParameterDeclaration): boolean {
  const f = p.parent;
  if (p.dotDotDotToken || !(ts.isFunctionDeclaration(f) || ts.isArrowFunction(f) || ts.isFunctionExpression(f))) return false;
  const name = nameOf(f);
  const s = name && symbol(name);
  if (!name || !s) return false;
  const sf = f.getSourceFile();
  if (exported(s, sf)) return false;
  if (p.initializer && !newInXtr(p.initializer)) return false;
  const i = f.parameters.indexOf(p);
  for (const u of uses(s, sf, name)) {
    const c = u.parent;
    // Used as a value (passed, stored): who calls it, and with what, is unknown.
    if (!ts.isCallExpression(c) || c.expression !== u) return false;
    if (c.arguments.slice(0, i + 1).some(ts.isSpreadElement)) return false;
    const a = c.arguments[i];
    if (a === undefined ? !p.initializer : !newInXtr(a)) return false;
  }
  return true;
}

/** A local variable (not from a `for … of`) whose initial value and all its assignments are records made in XTR. */
function newVariable(d: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(d.name) || !d.initializer) return false;
  const list = d.parent;
  if (!ts.isVariableDeclarationList(list) || ts.isForOfStatement(list.parent) || ts.isForInStatement(list.parent)) return false;
  // A top-level constant counts too (it is a literal); so do those inside functions.
  if (!newInXtr(d.initializer)) return false;
  const s = symbol(d.name);
  if (!s) return false;
  for (const u of uses(s, d.getSourceFile(), d.name)) {
    const b = u.parent;
    if (ts.isBinaryExpression(b) && b.left === u && b.operatorToken.kind === ts.SyntaxKind.EqualsToken && !newInXtr(b.right)) return false;
    // `[a, b] = [b, a]`: the swap gives it the other variable's value.
    if (ts.isArrayLiteralExpression(b) && ts.isBinaryExpression(b.parent) && b.parent.left === b) return false;
  }
  return true;
}
