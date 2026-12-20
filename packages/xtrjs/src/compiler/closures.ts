// Closures: functions declared inside functions (`function f() {}`, `const f = () => …`) and functions as values.
//
// A local function is lifted to a Rust function of its own. The variables it uses from the functions around it (its
// captures) become extra parameters, passed at each call: by value if neither the function nor any local function it
// reaches writes them, `&mut` if one does (a number, a boolean, a string, an instance or a function), and objects
// (arrays, records, maps, sets, typed arrays) like any other object parameter (`&T`, or `&mut T` when it changes them,
// deduced with the same fixpoint as parameters). JavaScript shares the variable between the function and the code
// around it; passing it at each call gives the same values, because the code around does not run while the function
// does. Recursion and mutual recursion are ordinary calls. See docs/language.md#closures.
import ts from 'typescript';
import { CompileError, shared, fail, isCls, isCopy, isFn, isObj, isOpt, isScalar, type FnTy, type OptTy, type Ty, tyEq, tyName, tyOfAnnotation, rustTy, rustParamTy } from './types.ts';
import { checker, queue, type Ex, type FnEmitter, ident, paramsOf, reallyThrows, type Param, escapesClosure, type Sig } from './emit.ts';
import { optNone } from './optional.ts';
import { inCycle, markLimitValue, markStackValue, partition, taken, limitValue } from './recursion.ts';

/** A variable of an outer function that a local function uses. */
export type Capture = {
  sym: ts.Symbol;
  /** Its name in JavaScript. */
  name: string;
  /** Its declaration (VariableDeclaration, ParameterDeclaration or BindingElement). */
  decl: ts.Declaration;
  /** The local function (or one it calls) reassigns it: it is passed as `&mut`. */
  writes: boolean;
  /** The function names it in its own body (if not, the parameter gets a hidden name that nothing can shadow). */
  direct: boolean;
};

/** `this` of a method, used by a local arrow function (passed as the method's `this`). */
const THIS = '<this>';

export type Local = {
  /** The function: a declaration, or the arrow / function of a `const`, or an anonymous arrow used as a value. */
  node: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
  name: string;
  /** The name of the Rust function. */
  rs: string;
  captures: Capture[];
  usesThis: boolean;
  /** The local functions it names (calls or uses as values), declared outside it. */
  deps: Set<Local>;
  sig?: Sig;
  /** Types of the captures (fixed at the first use, with those of the function that uses it). */
  types?: Ty[];
  /** Pass in which its body was emitted (one per fixpoint pass, and the final one). */
  passNo: number;
  /** The body, while the return type of an unannotated arrow is being inferred. */
  inferring?: boolean;
  /** Its direct captures have already been collected. */
  analyzed?: boolean;
  /** `const f: (x: f64) => f64 = (x) => …`: the declared type (gives the types of unannotated parameters). */
  typ?: ts.FunctionTypeNode;
  /** The cell of each capture (or undefined if it is a Rust variable), fixed with the signature. */
  cells?: ('cell' | 'ref' | undefined)[];
};

type Pass = { n: number; markFn?: (fn: Sig, param: string) => void; thrower?: (fn: Sig) => void; output?: string[] };

let LOCALES = new Map<ts.Node, Local>();
let COUNT = 0;
let PASS: Pass = { n: 0 };

/** When starting to emit a program. */
export function resetLocals() {
  LOCALES = new Map();
  CELLS = new WeakMap();
  COUNT = 0;
  PASS = { n: 0 };
}

/** Each fixpoint pass (markFn/thrower) and the final one (`output`: the Rust functions that get lifted). */
export function startPass(markFn?: Pass['markFn'], thrower?: Pass['thrower'], output?: string[]) {
  PASS = { n: PASS.n + 1, markFn, thrower, output };
}

const isFunction = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionLike(n) && !ts.isFunctionTypeNode(n) && !ts.isConstructorTypeNode(n) && !ts.isCallSignatureDeclaration(n) && !ts.isMethodSignature(n) && !ts.isIndexSignatureDeclaration(n) && !ts.isConstructSignatureDeclaration(n);

/** The function that contains `n` (not counting `n`). */
function funcOf(n: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let p = n.parent; p; p = p.parent) if (isFunction(p)) return p;
  return undefined;
}

function inside(n: ts.Node, ancestor: ts.Node): boolean {
  for (let p: ts.Node | undefined = n; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

/** `const f = (…) => …` (or `function (…) {}`) inside a function: a named local function. */
function constFunction(d: ts.Node): d is ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.ArrowFunction | ts.FunctionExpression } {
  if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || !d.initializer) return false;
  const i = d.initializer;
  if (!ts.isArrowFunction(i) && !ts.isFunctionExpression(i)) return false;
  const l = d.parent;
  return ts.isVariableDeclarationList(l) && (l.flags & ts.NodeFlags.Const) !== 0 && (!d.type || ts.isFunctionTypeNode(d.type)) && funcOf(d) !== undefined;
}

/** The local function that `d` declares (a nested declaration or a `const` with an arrow), if it is one. */
function localOfDecl(d: ts.Node | undefined): Local | undefined {
  if (!d) return undefined;
  if (ts.isFunctionDeclaration(d) && d.name && d.body && funcOf(d)) return registerFn(d, d.name.text);
  if (constFunction(d)) {
    const l = registerFn(d.initializer, d.name.text);
    l.typ = d.type as ts.FunctionTypeNode | undefined;
    return l;
  }
  return undefined;
}

function registerFn(node: Local['node'], name: string): Local {
  let l = LOCALES.get(node);
  if (!l) {
    l = { node, name, rs: `tsn_f${COUNT++}_${name.replace(/[^A-Za-z0-9_]/g, '_')}`, captures: [], usesThis: false, deps: new Set(), passNo: 0 };
    LOCALES.set(node, l);
  }
  return l;
}

/** The symbol of the variable that `id` names (in shorthand `{ x }`, the variable, not the property). */
function symbol(id: ts.Identifier): ts.Symbol | undefined {
  const c = checker();
  if (!c) return undefined;
  if (id.parent && ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id) return c.getShorthandAssignmentValueSymbol(id.parent);
  return c.getSymbolAtLocation(id);
}

function declOf(s: ts.Symbol | undefined): ts.Declaration | undefined {
  return s?.valueDeclaration ?? s?.declarations?.[0];
}

/** `id` is the target of an assignment (`x = …`, `x += …`, `x++`, `[a, b] = …`). */
function isWritten(id: ts.Identifier): boolean {
  let x: ts.Node = id;
  while (x.parent && (ts.isParenthesizedExpression(x.parent) || ts.isNonNullExpression(x.parent))) x = x.parent;
  const p = x.parent;
  if (!p) return false;
  if (ts.isBinaryExpression(p) && p.left === x && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return true;
  if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)) return true;
  // `[a, b] = [b, a]`: the elements on the left-hand side.
  if (ts.isArrayLiteralExpression(p) && p.parent && ts.isBinaryExpression(p.parent) && p.parent.left === p && p.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return true;
  return false;
}

/**
 * `id` is a variable that a local function (declared inside the one that declares it) reassigns: TypeScript keeps a
 * narrowing (`if (x !== undefined)`) across a call to that function, even if the call leaves it undefined.
 */
export function reassignedByLocal(id: ts.Identifier): boolean {
  const s = symbol(id);
  const d = declOf(s);
  if (!s || !d) return false;
  const outside = ts.findAncestor(d.parent, isFunction);
  if (!outside) return false;
  let si = false;
  const visit = (n: ts.Node, inLocal: boolean) => {
    if (si) return;
    if (inLocal && ts.isIdentifier(n) && symbol(n) === s && isWritten(n)) si = true;
    ts.forEachChild(n, (c) => visit(c, inLocal || isFunction(c)));
  };
  visit(outside, false);
  return si;
}

/** A variable or parameter declared inside a function (not at top level): what a local function captures. */
function isLocalVariable(d: ts.Declaration): boolean {
  if (!(ts.isVariableDeclaration(d) || ts.isParameter(d) || ts.isBindingElement(d))) return false;
  if (constFunction(d)) return false;
  return funcOf(d) !== undefined || ts.isParameter(d);
}

/**
 * The direct captures of `l` (what its body names from the outer functions) and the outer local functions it
 * names. Then `close` adds those of these functions.
 */
function directOnes(l: Local) {
  const f = l.node;
  const bySym = new Map<ts.Symbol, Capture>();
  const visit = (n: ts.Node) => {
    if (n.kind === ts.SyntaxKind.ThisKeyword) {
      // `this` of an arrow: that of the outer method (a nested `function` has its own: TSN005).
      let p = n.parent;
      while (p && p !== f && !(isFunction(p) && !ts.isArrowFunction(p))) p = p.parent;
      if (p === f) l.usesThis = true;
    }
    if (ts.isIdentifier(n)) {
      const s = symbol(n);
      const d = declOf(s);
      if (s && d && !inside(d, f)) {
        const dep = localOfDecl(d);
        if (dep && dep !== l) l.deps.add(dep);
        else if (!dep && isLocalVariable(d)) {
          let c = bySym.get(s);
          if (!c) bySym.set(s, (c = { sym: s, name: n.text, decl: d, writes: false, direct: true }));
          if (isWritten(n)) c.writes = true;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  f.parameters.forEach((p) => p.initializer && visit(p.initializer));
  if (f.body) visit(f.body);
  l.captures = [...bySym.values()];
}

/** The captures of `l` and of all the local functions it reaches (fixpoint: mutual recursion too). */
function close(l: Local) {
  const all = new Set<Local>();
  const pendingItems = [l];
  while (pendingItems.length) {
    const x = pendingItems.pop()!;
    if (all.has(x)) continue;
    all.add(x);
    if (!x.analyzed) {
      x.analyzed = true;
      directOnes(x);
    }
    for (const d of x.deps) pendingItems.push(d);
  }
  let change = true;
  while (change) {
    change = false;
    for (const x of all) {
      for (const d of x.deps) {
        if (d.usesThis && !x.usesThis) {
          x.usesThis = true;
          change = true;
        }
        for (const c of d.captures) {
          // A variable of `x` itself is not one of its captures.
          if (inside(c.decl, x.node)) continue;
          const existing = x.captures.find((k) => k.sym === c.sym);
          if (!existing) {
            x.captures.push({ ...c, direct: false });
            change = true;
          } else if (c.writes && !existing.writes) {
            existing.writes = true;
            change = true;
          }
        }
      }
    }
  }
}


/**
 * The local function that `id` names (a nested declaration or a `const` with an arrow, in a function), if it is one.
 */
export function localOf(id: ts.Expression): Local | undefined {
  if (!ts.isIdentifier(id)) return undefined;
  const d = declOf(symbol(id));
  const l = localOfDecl(d);
  if (!l) return undefined;
  if (!l.sig) close(l);
  return l;
}

/** An arrow or anonymous function used as a value (`apply((x) => x * 2)`, `return () => n`): an unnamed local function. */
export function anonymousLocal(f: ts.ArrowFunction | ts.FunctionExpression): Local {
  const l = registerFn(f, 'closure');
  if (!l.sig) close(l);
  return l;
}

/** The name under which the capture `c` is seen in the emitter `fe` at point `at`, checking that it is the same variable. */
function nameIn(fe: FnEmitter, c: Capture, at: ts.Node, l: Local): string {
  const vis = fe.capVis?.get(c.sym);
  if (vis !== undefined && vis !== c.name) return vis;
  const c0 = checker();
  const s = c0?.resolveName(c.name, at, ts.SymbolFlags.Value, false);
  if (s !== c.sym) {
    fail(at, 'TSN118', `"${l.name}" uses the variable "${c.name}" declared at line ${line(c.decl)}, but here "${c.name}" is another variable: rename one of them`);
  }
  if (vis === undefined) {
    // A variable of this same function: it must already exist (in JS, before its declaration it is a ReferenceError).
    const decl = c.decl;
    const before = !ts.isParameter(decl) && at.getStart() < decl.getEnd();
    if (before || !fe.info(c.name)) {
      fail(at, 'TSN117', `"${l.name}" uses "${c.name}", which is declared at line ${line(decl)}, after this call: in JavaScript this call throws a ReferenceError (the variable is not initialized yet); call "${l.name}" after the declaration of "${c.name}"`);
    }
  }
  return c.name;
}

function line(n: ts.Node): number {
  return n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
}

/** An identifier with no place in the tree that names `name` at `at` (the argument for a capture). */
export function synthetic(name: string, at: ts.Node): ts.Identifier {
  const id = ts.factory.createIdentifier(name);
  ts.setTextRange(id, { pos: at.getStart(), end: at.getEnd() });
  (id as { parent: ts.Node }).parent = at;
  return id;
}

/** A type that can be passed as `&mut` when the local function reassigns it. */
function reassignable(t: Ty): boolean {
  return isScalar(t) || t === 'str' || isCls(t) || isFn(t) || (isOpt(t) && !isObj(t));
}

/** The arguments for the captures of `l` in a call from `fe` at `at` (synthetic identifiers, in order). */
export function captureArgs(fe: FnEmitter, l: Local, at: ts.Node): ts.Identifier[] {
  return l.captures.map((c) => synthetic(nameIn(fe, c, at, l), at));
}

/** The signature of `l` (with its captures as parameters) and, once per pass, its Rust function. */
export function lift(fe: FnEmitter, l: Local, at: ts.Node, expected?: FnTy): Sig {
  const f = l.node;
  if (l.usesThis && !fe.cls) fail(at, 'TSN005', `"${l.name}" uses \`this\`, which only exists inside the instance members of a class`);
  if (l.usesThis && fe.ctor) fail(at, 'TSN118', `"${l.name}" uses \`this\` inside a constructor: a local function that uses \`this\` is supported in methods and accessors, not yet in constructors`);
  if (!l.sig) {
    if (f.typeParameters) fail(f.typeParameters[0], 'TSN118', 'generic local functions are not supported yet: move the function to the top level of the file');
    if (f.asteriskToken) fail(f, 'TSN099', 'generator functions are not supported');
    if (ts.isFunctionDeclaration(f) && !f.type) fail(f.name ?? f, 'TSN012', `"${l.name}" needs a return type annotation`);
    if (l.typ) {
      const t = tyOfAnnotation(l.typ, fe.records);
      if (isFn(t)) expected = t;
    }
    // An unannotated parameter takes its type from the expected function type (`apply((x) => x * 2)`, `const f: T = (x) => …`).
    const params = f.parameters.map((p, i): Param => {
      if (!p.type && !p.initializer && expected && i < expected.fn.length && ts.isIdentifier(p.name) && !p.questionToken && !p.dotDotDotToken) return { name: p.name.text, ty: expected.fn[i] };
      return paramsOf({ parameters: [p] } as unknown as ts.SignatureDeclarationBase, fe.records, false)[0];
    });
    for (const p of params) if (p.pattern) fail(f, 'TSN118', 'destructured parameters are not supported in local functions yet');
    const types = l.captures.map((c) => {
      const name = nameIn(fe, c, at, l);
      const t = fe.lookup(name);
      if (t === undefined) return fail(at, 'TSN117', `"${l.name}" uses "${c.name}", which does not exist here yet`);
      if (t === 'err') fail(at, 'TSN048', `"${l.name}" uses the caught error "${c.name}": errors cannot be passed yet`);
      if (c.writes && !reassignable(t) && !fe.info(name)?.cell) {
        fail(at, 'TSN118', `"${l.name}" reassigns "${c.name}" (${tyName(t)}), a variable of the function around it: a local function can change an object in place (push, set, fields), but not replace it yet; return the new value instead`);
      }
      return noMut(t);
    });
    l.types = types;
    // A variable in a shared cell is passed as the cell (function values see it too).
    const cells = l.captures.map((c) => fe.info(nameIn(fe, c, at, l))?.cell);
    l.cells = cells;
    const caps: Param[] = l.captures.map((c, i) => ({ name: c.direct ? c.name : `tsn_k${i}_${c.name}`, ty: types[i], capture: cells[i] ? 'cell' : c.writes ? 'mut' : 'val', writes: c.writes }));
    for (const c of caps) if (params.some((p) => p.name === c.name)) fail(f, 'TSN118', `"${l.name}" has a parameter "${c.name}" and also uses the variable "${c.name}" of the function around it`);
    const ret = f.type ? tyOfAnnotation(f.type, fe.records) : expected && expected.ret !== 'void' ? expected.ret : undefined;
    l.sig = { params: [...params, ...caps], ret: ret ?? 'void', rs: l.rs, local: params.length };
    if (ret === undefined) l.sig.ret = inferReturn(fe, l, at);
  } else {
    // Another call: the arguments for the captures must exist here with the same type.
    l.captures.forEach((c, i) => {
      const t = fe.lookup(nameIn(fe, c, at, l));
      if (t === undefined) fail(at, 'TSN117', `"${l.name}" uses "${c.name}", which does not exist here yet`);
      if (!tyEq(noMut(t), l.types![i])) fail(at, 'TSN013', `"${c.name}" is ${tyName(t)} here, but ${tyName(l.types![i])} where "${l.name}" was first used`);
      if (fe.info(nameIn(fe, c, at, l))?.cell !== l.cells![i]) fail(at, 'TSN115', `"${c.name}" is shared with a function value in one place where "${l.name}" is used and not in another: call "${l.name}" from one function only`);
    });
  }
  if (l.inferring) fail(at, 'TSN012', `"${l.name}" calls itself: annotate its return type (\`(…): f64 => …\`)`);
  if (l.passNo !== PASS.n) {
    l.passNo = PASS.n;
    const lines = emitLocal(fe, l, l.sig, PASS.markFn, PASS.thrower);
    PASS.output?.push(...lines);
  }
  return l.sig;
}

/** A type without the mutated-parameter mark (`mut`): the local function's one is deduced separately. */
function noMut(t: Ty): Ty {
  if (typeof t === 'object' && 'mut' in t) {
    const r = { ...(t as object) } as { mut?: boolean };
    delete r.mut;
    return r as Ty;
  }
  return t;
}

/** The type of what an unannotated arrow returns: that of its expression (or of its first `return`). */
function inferReturn(fe: FnEmitter, l: Local, at: ts.Node): Ty {
  const f = l.node;
  const sample = ts.isBlock(f.body!) ? firstReturn(f.body!) : (f.body as ts.Expression);
  if (!sample) return 'void';
  const k = unparen(sample);
  if (ts.isNumericLiteral(k)) return 'f64';
  const test = { ...l.sig!, params: l.sig!.params.map((p) => ({ ...p })), throws: true };
  l.inferring = true;
  try {
    const e = fe.updated(test, () => {}, () => {});
    prepare(e, fe, l, test);
    return e.ex(sample).ty;
  } catch (err) {
    if (!(err instanceof CompileError)) throw err;
    if (err.diag.code === 'TSN012') throw err;
    return fail(f, 'TSN012', `the type "${l.name}" returns is unknown (${err.diag.code}: ${err.diag.message}): annotate it (\`(…): f64 => …\`)`);
  } finally {
    l.inferring = false;
  }
  void at;
}

function unparen(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

function firstReturn(n: ts.Node): ts.Expression | undefined {
  return ts.forEachChild(n, (c) => (ts.isReturnStatement(c) ? c.expression : isFunction(c) ? undefined : firstReturn(c)));
}

/** Declares in `e` (the emitter of `l`'s body) its parameters and its captures. */
function prepare(e: FnEmitter, outside: FnEmitter, l: Local, sig: Sig) {
  e.classes = outside.classes;
  if (l.usesThis) e.cls = outside.cls;
  e.capVis = new Map();
  const n = sig.local ?? sig.params.length;
  const ownList: Sig = { ...sig, params: sig.params.slice(0, n) };
  e.constants(l.node, ownList.params);
  e.parameters(ownList);
  sig.params.slice(n).forEach((p, i) => {
    e.declare(p.name, p.ty, true);
    if (p.capture === 'mut') e.info(p.name)!.deref = true;
    if (p.capture === 'cell') e.info(p.name)!.cell = l.cells![i];
    e.capVis!.set(l.captures[i].sym, p.name);
  });
}

/** The Rust function of `l`. */
function emitLocal(outside: FnEmitter, l: Local, sig: Sig, markFn: Pass['markFn'], thrower: Pass['thrower']): string[] {
  const e = outside.updated(sig, markFn, thrower);
  prepare(e, outside, l, sig);
  const f = l.node;
  const body = f.body!;
  if (ts.isBlock(body)) body.statements.forEach((s) => e.stmt(s));
  else {
    // `(…) => expr`: `return expr`.
    const r = ts.factory.createReturnStatement(body);
    ts.setTextRange(r, body);
    (r as { parent: ts.Node }).parent = f;
    if (sig.ret === 'void') e.line(`${e.discard(body)};`);
    else e.stmt(r);
  }
  e.verifyMarks();
  const latest = ts.isBlock(body) ? body.statements[body.statements.length - 1] : ts.factory.createReturnStatement();
  queue(e, sig, latest);
  const n = sig.local ?? sig.params.length;
  const params = [
    ...(l.usesThis ? [`this: &${rustTy({ cls: outside.cls!.name })}`] : []),
    ...sig.params.map((p, i) =>
      i >= n && p.capture === 'cell'
        ? `${ident(p.name)}: &${cellType(p.ty, l.cells![i - n]!)}`
        : i >= n && p.capture === 'mut'
          ? `${ident(p.name)}: &mut ${rustTy(p.ty)}`
          : `mut ${ident(p.name)}: ${rustParamTy(p.ty)}`,
    ),
  ].join(', ');
  const ret = sig.throws ? ` -> Result<${rustTy(sig.ret)}, TsnErr>` : sig.ret === 'void' ? '' : ` -> ${rustTy(sig.ret)}`;
  if (sig.stack) {
    const list = [
      ...(l.usesThis ? [`this: &${rustTy({ cls: outside.cls!.name })}`] : []),
      ...sig.params.map((p, i) => (i >= n && p.capture === 'cell' ? `${ident(p.name)}: &${cellType(p.ty, l.cells![i - n]!)}` : i >= n && p.capture === 'mut' ? `${ident(p.name)}: &mut ${rustTy(p.ty)}` : `mut ${ident(p.name)}: ${rustParamTy(p.ty)}`)),
    ];
    return partition('', l.rs, list, [...(l.usesThis ? ['this'] : []), ...sig.params.map((p) => ident(p.name))], ret, [], e.lines);
  }
  return [`fn ${l.rs}(${params})${ret} {`, ...e.lines, '}', ''];
}

// ---- shared cells ----
//
// A function used as a value can be called after its enclosing function has returned, so it does not receive its captures on each call: it
// carries what it uses. If the variable does not change, a copy is enough. If it changes (written by the function, another local function or
// the surrounding code), JavaScript shares it: natively it lives in a shared cell (`Rc<Cell<T>>` for numbers and
// booleans, `Rc<RefCell<T>>` for strings and functions) that the surrounding code, the local functions and the function
// values read and write. Only those variables: the rest remain Rust variables.

/** The variables that live in a cell, per analyzed top-level function (or method). */
let CELLS = new WeakMap<ts.Node, Set<ts.Declaration>>();

/** An argument of a call to a library function (`xs.map(cb)`, `a.sort(cmp)`): an inline callback. */
function inlineCallback(n: ts.Node): boolean {
  const p = n.parent;
  if (!p || !(ts.isCallExpression(p) || ts.isNewExpression(p)) || !p.arguments?.includes(n as ts.Expression)) return false;
  const c = checker();
  const d = c?.getResolvedSignature(p)?.declaration;
  return d !== undefined && d.getSourceFile().isDeclarationFile;
}

/** `n` (an arrow, an anonymous function or the name of a local function) is used as a value and not called there. */
function usageAsValue(n: ts.Node): boolean {
  let x = n;
  while (x.parent && (ts.isParenthesizedExpression(x.parent) || ts.isNonNullExpression(x.parent))) x = x.parent;
  const p = x.parent;
  if (!p) return false;
  if (ts.isCallExpression(p) && p.expression === x) return false;
  if (inlineCallback(x)) return false;
  if (ts.isVariableDeclaration(p) && (p.name === x || (p.initializer === x && constFunction(p)))) return false;
  if (ts.isFunctionDeclaration(p) && p.name === x) return false;
  return true;
}

/** The outermost function that contains `n` (a top-level function or a class member). */
function exterior(n: ts.Node): ts.FunctionLikeDeclaration | undefined {
  let r: ts.FunctionLikeDeclaration | undefined;
  for (let f = funcOf(n); f; f = funcOf(f)) r = f;
  return r;
}

/** The variable of a `for (let …; …; …)`: each iteration has its own in JS (see `reassigned`); it does not go in a cell. */
function inForHeader(d: ts.Declaration): boolean {
  const l = d.parent;
  return ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(l) && l.parent !== undefined && ts.isForStatement(l.parent);
}

/** `d` is written somewhere (outside its declaration). */
function isReassigned(d: ts.Declaration, sym: ts.Symbol, scope: ts.Node): boolean {
  const name = ts.getNameOfDeclaration(d)?.getText();
  const visit = (n: ts.Node): boolean => {
    if (ts.isIdentifier(n) && n.text === name && isWritten(n) && symbol(n) === sym) return true;
    return ts.forEachChild(n, visit) ?? false;
  };
  return visit(scope);
}

function cellsOf(f: ts.FunctionLikeDeclaration): Set<ts.Declaration> {
  let r = CELLS.get(f);
  if (r) return r;
  r = new Set();
  CELLS.set(f, r);
  const values: Local[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n !== f && usageAsValue(n)) values.push(registerFn(n, 'closure'));
    else if (ts.isIdentifier(n) && usageAsValue(n)) {
      const l = localOfDecl(declOf(symbol(n)));
      if (l && l.node !== n.parent) values.push(l);
    }
    ts.forEachChild(n, visit);
  };
  visit(f);
  for (const l of values) {
    if (!l.sig) close(l);
    for (const c of l.captures) {
      if (r.has(c.decl) || inForHeader(c.decl)) continue;
      if (c.writes || isReassigned(c.decl, c.sym, f)) r.add(c.decl);
    }
  }
  return r;
}

/**
 * The variable `d` is named inside a local function or a function value (not an inline callback of a
 * library method, which is emitted in the same body): those functions receive it as a number (`f64`), so it cannot
 * be stored as an integer (the `number` counters, see `saturable` in emit.ts).
 */
export function usedInOtherFunction(d: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(d.name)) return false;
  const sym = symbol(d.name);
  const homeFn = funcOf(d);
  if (!sym || !homeFn) return false;
  const name = d.name.text;
  const visit = (n: ts.Node): boolean => {
    if (ts.isIdentifier(n) && n.text === name && n !== d.name && symbol(n) === sym) {
      for (let f = funcOf(n); f && f !== homeFn; f = funcOf(f)) {
        if (!((ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && inlineCallback(f))) return true;
      }
    }
    return ts.forEachChild(n, visit) ?? false;
  };
  return visit(homeFn);
}

/** The variable or parameter `d` lives in a shared cell (see above), if its type allows it. */
export function inCell(d: ts.Declaration | undefined, t: Ty): 'cell' | 'ref' | undefined {
  if (!d || !(isScalar(t) || t === 'str' || isFn(t))) return undefined;
  const f = exterior(d);
  if (!f || !cellsOf(f).has(d)) return undefined;
  return isScalar(t) ? 'cell' : 'ref';
}

/** The Rust type of the cell for a variable of type `t`. */
export function cellType(t: Ty, k: 'cell' | 'ref'): string {
  return `::std::rc::Rc<::std::cell::${k === 'cell' ? 'Cell' : 'RefCell'}<${rustTy(t)}>>`;
}

/** Creates the cell with the value `code`. */
export function newCell(code: string, k: 'cell' | 'ref'): string {
  return `::std::rc::Rc::new(::std::cell::${k === 'cell' ? 'Cell' : 'RefCell'}::new(${code}))`;
}

/** Reads the cell `v` (a Rust variable holding the Rc, or a reference to it). */
export function readCell(v: string, k: 'cell' | 'ref'): string {
  // A RefCell borrow ends at the `let`: nothing keeps it alive while the rest of the expression is evaluated.
  return k === 'cell' ? `${v}.get()` : `{ let tsn_x = ${v}.borrow().clone(); tsn_x }`;
}

/** Writes `code` (already evaluated: a Rust variable or a side-effect-free value) into the cell `v`. */
export function putCell(v: string, code: string, k: 'cell' | 'ref'): string {
  return k === 'cell' ? `${v}.set(${code})` : `*${v}.borrow_mut() = ${code}`;
}

// ---- functions as values ----

/** The function type of `t` (or of the present value of an optional). */
function fnType(t: Ty | undefined): FnTy | undefined {
  return isFn(t) ? t : isOpt(t) && isFn(t.opt) ? t.opt : undefined;
}

/**
 * The variable of capture `c` is reassigned somewhere in its function (outside its declaration). The variable of a
 * `for (let …)` that only changes in the loop header does not count if the closure is created in the body: each iteration
 * has its own variable in JS, and that iteration's one no longer changes.
 */
function reassigned(c: Capture, site: ts.Node): ts.Node | undefined {
  const d = c.decl;
  const f = ts.isParameter(d) ? d.parent : funcOf(d);
  if (!f) return undefined;
  const list = ts.isVariableDeclaration(d) ? d.parent : undefined;
  const forLoop = list && ts.isVariableDeclarationList(list) && list.parent && ts.isForStatement(list.parent) && (list.flags & ts.NodeFlags.Let) !== 0 ? list.parent : undefined;
  const visit = (n: ts.Node): ts.Node | undefined => {
    if (ts.isIdentifier(n) && n.text === c.name && isWritten(n) && symbol(n) === c.sym) {
      const header = forLoop && ((forLoop.incrementor && inside(n, forLoop.incrementor)) || (forLoop.condition && inside(n, forLoop.condition)));
      if (!(header && inside(site, forLoop.statement))) return n;
    }
    return ts.forEachChild(n, visit);
  };
  return visit(f);
}

/** A type that a stored closure can carry as a copy without changing what it sees: values and shared references. */
function copiable(t: Ty): boolean {
  if (isOpt(t)) return copiable(t.opt);
  return isScalar(t) || shared(t);
}

/**
 * A function as a value (`TsnFn`): a local function (named or an arrow written there) or a top-level one, with
 * the `expected` type if there is one. A local function carries a copy of each outer variable it uses, or the shared
 * cell if the variable changes (numbers, booleans, strings and functions: see `inCell`); anything else is TSN115.
 */
export function functionValue(fe: FnEmitter, n: ts.Expression, expected: Ty | undefined): Ex | undefined {
  const x = unparen(n);
  const fnExpected = fnType(expected);
  let l: Local | undefined;
  let sig: Sig;
  let name: string;
  if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) {
    if (x.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) fail(x, 'TSN010', 'async arrow functions and function expressions are not supported');
    l = anonymousLocal(x);
    sig = lift(fe, l, x, fnExpected);
    name = 'this function';
  } else if (ts.isIdentifier(x)) {
    l = localOf(x);
    if (l) sig = lift(fe, l, x, fnExpected);
    else if (fe.lookup(x.text) === undefined && fe.sigs.has(x.text)) sig = fe.sigs.get(x.text)!;
    else return undefined;
    name = `"${x.text}"`;
  } else return undefined;
  if (sig.async) fail(x, 'TSN010', `${name} is async: it cannot be used as a value (it would return a promise)`);
  const ownList = sig.params.slice(0, sig.local ?? sig.params.length);
  const rest = ownList.find((p) => p.rest);
  if (rest) fail(x, 'TSN118', `${name} has a rest parameter ("...${rest.name}"): a function with a rest parameter cannot be used as a value yet (only called directly); take an array parameter (\`${rest.name}: ${tyName(rest.ty)}\`) instead`);
  const t: FnTy = fnExpected ?? { fn: ownList.map((p) => noMut(p.ty)), ret: sig.ret };
  taken(sig);
  // A function that only throws the stack RangeError (recursive, recursion.ts) can be a value: that error comes out as the
  // marked panic, which the call through the value catches and throws as the RangeError (catchValue in emit.ts).
  if (sig.throws && reallyThrows(sig)) {
    fail(x, 'TSN118', `${name} can throw an error that it does not catch: a function that throws cannot be used as a value yet (only called directly); catch the error inside it, or call it directly`);
  }
  // The parameters: those of the function type, in order; those the function does not declare are ignored (as in JS).
  t.fn.forEach((pt, i) => {
    const p = ownList[i];
    if (!p) return;
    if (!tyEq(noMut(p.ty), pt)) fail(x, 'TSN013', `the parameter "${p.name}" of ${name} is ${tyName(p.ty)}, but the function type ${tyName(t)} passes ${tyName(pt)}`);
    if ((typeof p.ty === 'object' && 'mut' in p.ty && p.ty.mut) || (isObj(p.ty) && !isOpt(p.ty) && (p.ty as { mut?: boolean }).mut)) {
      fail(x, 'TSN118', `${name} changes its parameter "${p.name}": a function used as a value receives objects read-only for now; change a copy and return it, or call the function directly`);
    }
  });
  for (let i = t.fn.length; i < ownList.length; i++) {
    const p = ownList[i];
    if (!(isOpt(p.ty) && p.ty.u)) fail(x, 'TSN013', `${name} has ${ownList.length} parameters, but the function type ${tyName(t)} passes ${t.fn.length}`);
  }
  if (t.ret !== 'void' && !(tyEq(sig.ret, t.ret) || (isCls(sig.ret) && isCls(t.ret) && tyEq(sig.ret, t.ret)))) {
    fail(x, 'TSN013', `${name} returns ${tyName(sig.ret)}, but the function type ${tyName(t)} returns ${tyName(t.ret)}`);
  }
  const id = fe.uid++;
  const pre: string[] = [];
  const capArgs: string[] = [];
  if (l?.usesThis) {
    if (fe.ctor) fail(x, 'TSN118', `${name} uses \`this\` inside a constructor: not supported yet`);
    pre.push(`let tsn_this${id} = this.clone();`);
  }
  if (l) {
    const n0 = sig.local ?? sig.params.length;
    l.captures.forEach((c, i) => {
      const ct = sig.params[n0 + i].ty;
      const cell = l!.cells![i];
      if (cell) {
        // The shared cell: the function value carries another reference to it.
        const v = `tsn_c${id}_${i}`;
        pre.push(`let ${v} = ::std::rc::Rc::clone(&${ident(nameIn(fe, c, x, l!))});`);
        capArgs.push(`&${v}`);
        return;
      }
      if (c.writes) {
        fail(x, 'TSN115', `${name} changes "${c.name}" (${tyName(ct)}), a variable of the function around it, and is used as a value here: a function value shares a number, a boolean, a string or a function that changes, but not ${inForHeader(c.decl) ? 'the variable of a `for (let …)` loop' : tyName(ct)} yet; call the function directly, or keep the state in an object (a field of a class instance)`);
      }
      const r = reassigned(c, x);
      if (r) {
        fail(x, 'TSN115', `${name} uses "${c.name}" (${tyName(ct)}), which changes at line ${line(r)}, and is used as a value here: a function value shares a number, a boolean, a string or a function that changes, but not ${inForHeader(c.decl) ? 'the variable of a `for (let …)` loop changed in its body' : tyName(ct)} yet; use a \`const\` (or copy the value to a \`const\` before creating the function), or keep the state in an object (a field of a class instance)`);
      }
      if (!copiable(ct)) {
        fail(x, 'TSN115', `${name} uses "${c.name}" (${tyName(ct)}) and is used as a value here: a function value cannot keep an array, a record, a Map or a Set of the function around it yet (natively the object has one owner); pass it as a parameter, or keep it in a field of a class instance`);
      }
      const v = `tsn_c${id}_${i}`;
      pre.push(`let ${v}: ${rustTy(ct)} = ${fe.want(synthetic(nameIn(fe, c, x, l!), x), ct)};`);
      capArgs.push(isCls(ct) ? `&${v}` : isCopy(ct) ? v : `${v}.clone()`);
    });
  }
  const params = t.fn.map((pt, i) => `tsn_a${i}: ${rustParamTy(pt)}`).join(', ');
  const args = ownList.map((p, i) => (i < t.fn.length ? `tsn_a${i}` : optNone(p.ty as OptTy, 'u')));
  const recv = l?.usesThis ? [`&tsn_this${id}`] : [];
  const target = l ? l.rs : (sig.rs ?? ident((x as ts.Identifier).text));
  const call0 = `${target}(${[...recv, ...args, ...capArgs].join(', ')})`;
  // A function from another file (already emitted without the stack check) that this value puts into a cycle: the
  // closure checks it (recursion.ts).
  const keep = inCycle(sig) && !sig.stack ? 'if tsn_sp() <= tsn_stack_lim() { tsn_stack_panic(tsn_err_stack()) } ' : '';
  const call1 = sig.throws ? `match ${call0} { Ok(tsn_v) => tsn_v, Err(tsn_e) => tsn_stack_panic(tsn_e) }` : call0;
  const callCode = keep ? `{ ${keep}${call1} }` : call1;
  if (keep || sig.throws) markStackValue(rustTy(t));
  // One that may release the string-limit error while unwinding: a try around a call to the value
  // catches it there (emit.ts, `catchLimit`).
  if (sig.limit) markLimitValue(rustTy(t));
  const body = t.ret === 'void' && sig.ret !== 'void' ? `{ let _ = ${callCode}; }` : t.ret === 'void' ? `{ ${callCode}; }` : callCode;
  const arrow = `move |${params}|${t.ret === 'void' ? '' : ` -> ${rustTy(t.ret)}`} { ${body} }`;
  const T = rustTy(t).slice('TsnFn<'.length, -1);
  // What it holds and may be in a cycle (an instance of a registered hierarchy, another function, a function
  // cell): the function is registered for cycle collection (CLASSES_RUNTIME) with the addresses of those nodes.
  const dirs: string[] = [];
  if (l?.usesThis) dirs.push(`tsn_this${id}.tsn_children(&mut |d| { tsn_d${id}[tsn_k${id}] = d; tsn_k${id} += 1; });`);
  if (l) {
    const n0 = sig.local ?? sig.params.length;
    l.captures.forEach((_, i) => {
      const ct = sig.params[n0 + i].ty;
      const v = `tsn_c${id}_${i}`;
      if (l!.cells![i]) {
        if (isFn(ct)) dirs.push(`tsn_d${id}[tsn_k${id}] = tsn_dir(&${v}); tsn_k${id} += 1;`);
      } else if (isCls(ct) || isFn(ct) || (isOpt(ct) && (isCls(ct.opt) || isFn(ct.opt)))) dirs.push(`${v}.tsn_children(&mut |d| { tsn_d${id}[tsn_k${id}] = d; tsn_k${id} += 1; });`);
    });
  }
  if (!dirs.length) return { code: `TsnFn::<${T}>(::std::rc::Rc::new({ ${pre.join(' ')} ${arrow} }), TsnLoose)`, ty: t };
  // Each source gives at most one address: they fit in an array on the stack.
  return { code: `{ ${pre.join(' ')} let mut tsn_d${id} = [0usize; ${dirs.length}]; let mut tsn_k${id} = 0usize; ${dirs.join(' ')} let _ = tsn_k${id}; let tsn_f = TsnFn::<${T}>(::std::rc::Rc::new(${arrow}), TsnLoose); tsn_cycles_fn(&tsn_f, &tsn_d${id}); tsn_f }`, ty: t };
}

/** A function of type `t` that is never called: the one put into a function cell when breaking a cycle. */
export function emptyFunc(t: FnTy): string {
  const params = t.fn.map((pt, i) => `_tsn_a${i}: ${rustParamTy(pt)}`).join(', ');
  return `|| TsnFn::<${rustTy(t).slice('TsnFn<'.length, -1)}>(::std::rc::Rc::new(|${params}|${t.ret === 'void' ? '' : ` -> ${rustTy(t.ret)}`} { tsn_no_value() }), TsnLoose)`;
}

/** A call to a function value (`f(x)`, `r.f(x)`, `this.cb(x)`): `(f.0)(x)`, with the arguments like those of a function. */
export function callValue(fe: FnEmitter, n: ts.CallExpression, t: FnTy, callee0: string, name: string): Ex {
  // The value, if reading it can throw (`this.fs[i]!.f()`), goes first into a local: the caught call is a closure.
  let callee = callee0;
  const limit = limitValue(rustTy(t)) && !fe.catches(t);
  const pre = (fe.catches(t) || limit) && escapesClosure(callee) ? `let tsn_fv${fe.uid} = (${callee}).clone();` : '';
  if (pre) callee = `tsn_fv${fe.uid++}`;
  // If the closure can release the limit error while unwinding (and `catchValue` does not already catch it), the call is like
  // that of a `limit` function (inside a try it is caught there).
  const sig: Sig = { params: t.fn.map((ty, i) => ({ name: `p${i}`, ty })), ret: t.ret, rs: `(${callee}.0)`, limit };
  fe.arity(n, name, sig);
  const catches = fe.catches(t);
  if (catches) fe.insideCatch++;
  let code: string;
  try {
    code = fe.callCode(n, name, sig);
  } finally {
    if (catches) fe.insideCatch--;
  }
  const callCode = fe.catchValue(n, code, t);
  return { code: pre ? `{ ${pre} ${callCode} }` : callCode, ty: t.ret };
}

export type { FnTy };
