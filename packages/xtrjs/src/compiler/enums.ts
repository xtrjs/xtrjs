// Enums: `enum E { A, B = 5, C }`, `const enum`, string enums (`enum S { A = 'a' }`).
//
// Natively, an enum does not exist: each member is its value (a JS number, f64, or a string), like a literal, and the
// type `E` is f64 or string (the type `E.A` is that member's literal). In JS, the enum is the object Babel (the React
// Native preset also compiles `const enum` as a normal enum) or tsc creates: the values are the same numbers and strings,
// so they cross the boundary as such, unchecked (JS checks nothing either: an `E` accepts any number).
//
// So that Babel (the JS version, in Debug and as a fallback) and TypeScript give each member the same value, a member's
// value is a literal, an earlier member of the same enum, or an operation on them; with those forms both compute it at
// compile time with the same JS arithmetic (this is checked: TypeScript's value must equal `evaluate`'s, the same logic as
// Babel's). Anything else (other constants, other enums, calls) is TSN099: Babel would copy the expression and, for a
// number, would also create the reverse key for a value it does not know.
//
// The reverse key (`E[E.A]`, `E[x]`: the name of the last member with that value, like the JS object) gives undefined
// for a number that belongs to no member: TypeScript types it as string, so it is used with the rules of a read that may
// not exist (see `substitute` in emit.ts).
import ts from 'typescript';
import type { Diagnostic } from './diagnostics.ts';
import { CompileError, fail, type Lit, type Ty } from './types.ts';

let CH: ts.TypeChecker | undefined;

/** The checker of the program being checked or emitted (set by subset.ts and emit.ts). */
export function useCheckerEnums(c: ts.TypeChecker | undefined) {
  CH = c;
}

function symbol(n: ts.Node): ts.Symbol | undefined {
  let s = CH?.getSymbolAtLocation(n);
  if (s && s.flags & ts.SymbolFlags.Alias) s = CH!.getAliasedSymbol(s);
  return s;
}

/** The declaration of the enum named by `n` (an identifier, also as a type), if any. */
export function enumOf(n: ts.Node): ts.EnumDeclaration | undefined {
  const s = symbol(n);
  if (!s || !(s.flags & ts.SymbolFlags.Enum) || s.flags & ts.SymbolFlags.EnumMember) return undefined;
  return s.declarations?.find(ts.isEnumDeclaration);
}

/** The native type of an enum: string if its members are strings; otherwise f64. */
function base(d: ts.EnumDeclaration): 'f64' | 'str' {
  const m = d.members[0];
  return m && typeof CH?.getConstantValue(m) === 'string' ? 'str' : 'f64';
}

/** An annotation naming an enum (`E`) or one of its members (`E.A`): its type (f64 or string). */
export function enumType(node: ts.TypeReferenceNode): Ty | undefined {
  const n = node.typeName;
  const d = enumOf(n);
  if (d) return base(d);
  const v = valueOfType(node);
  return v === undefined ? undefined : typeof v === 'string' ? 'str' : 'f64';
}

/** The value of the type `E.A` (a member's literal), if `node` is one. */
export function valueOfType(node: ts.TypeNode): Lit | undefined {
  if (!ts.isTypeReferenceNode(node) || !ts.isQualifiedName(node.typeName) || node.typeArguments) return undefined;
  const s = symbol(node.typeName.right) ?? symbol(node.typeName);
  const m = s && s.flags & ts.SymbolFlags.EnumMember ? s.declarations?.find(ts.isEnumMember) : undefined;
  return m ? CH!.getConstantValue(m) : undefined;
}

/** `E.A` or `E['A']` as a value: the member's number or string. */
export function memberValue(e: ts.Expression): string | number | undefined {
  if (!CH || !(ts.isPropertyAccessExpression(e) || (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression))) || !enumOf(e.expression)) return undefined;
  // (getConstantValue on the expression only answers for a const enum, so we ask about the member's declaration.)
  const s = symbol(ts.isPropertyAccessExpression(e) ? e.name : e.argumentExpression);
  const m = s && s.flags & ts.SymbolFlags.EnumMember ? s.declarations?.find(ts.isEnumMember) : undefined;
  return m ? CH.getConstantValue(m) : undefined;
}

/** `E[x]` with `x` a number that is not a member known at compile time: the reverse key. The enum and its members, or undefined. */
export function inverse(e: ts.Expression): { d: ts.EnumDeclaration; members: { name: string; v: number }[] } | undefined {
  if (!ts.isElementAccessExpression(e) || memberValue(e) !== undefined) return undefined;
  const d = enumOf(e.expression);
  if (!d || base(d) !== 'f64') return undefined;
  return { d, members: d.members.map((m) => ({ name: nameOf(m), v: CH!.getConstantValue(m) as number })) };
}

export function nameOf(m: ts.EnumMember): string {
  return ts.isIdentifier(m.name) || ts.isStringLiteral(m.name) ? m.name.text : m.name.getText();
}

/** `E` used as a value (not `E.A` or `E[x]`): natively an enum is not an object. */
export function enumAsValue(n: ts.Identifier): boolean {
  return enumOf(n) !== undefined;
}

/**
 * The value of an initializer using Babel's logic (plugin-transform-typescript, `computeConstantValue`), only with
 * literals, operators and earlier members of the same enum. undefined if it contains anything else.
 */
function evaluate(e: ts.Expression, d: ts.EnumDeclaration, prevPre: Map<string, string | number>): string | number | undefined {
  if (ts.isParenthesizedExpression(e)) return evaluate(e.expression, d, prevPre);
  if (ts.isNumericLiteral(e)) return Number(e.text);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isIdentifier(e)) return e.text === 'Infinity' || e.text === 'NaN' ? Number(e.text) : prevPre.get(e.text);
  if ((ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) || (ts.isElementAccessExpression(e) && ts.isStringLiteral(e.argumentExpression))) {
    if (!ts.isIdentifier(e.expression) || e.expression.text !== d.name.text) return undefined;
    return prevPre.get(ts.isPropertyAccessExpression(e) ? e.name.text : (e.argumentExpression as ts.StringLiteral).text);
  }
  if (ts.isPrefixUnaryExpression(e)) {
    const v = evaluate(e.operand, d, prevPre);
    if (typeof v !== 'number') return undefined;
    if (e.operator === ts.SyntaxKind.PlusToken) return v;
    if (e.operator === ts.SyntaxKind.MinusToken) return -v;
    if (e.operator === ts.SyntaxKind.TildeToken) return ~v;
    return undefined;
  }
  if (ts.isBinaryExpression(e)) {
    const l = evaluate(e.left, d, prevPre);
    const r = evaluate(e.right, d, prevPre);
    if (l === undefined || r === undefined) return undefined;
    const K = ts.SyntaxKind;
    if (e.operatorToken.kind === K.PlusToken) return (l as number) + (r as number);
    if (typeof l !== 'number' || typeof r !== 'number') return undefined;
    switch (e.operatorToken.kind) {
      case K.BarToken: return l | r;
      case K.AmpersandToken: return l & r;
      case K.GreaterThanGreaterThanToken: return l >> r;
      case K.GreaterThanGreaterThanGreaterThanToken: return l >>> r;
      case K.LessThanLessThanToken: return l << r;
      case K.CaretToken: return l ^ r;
      case K.AsteriskToken: return l * r;
      case K.SlashToken: return l / r;
      case K.MinusToken: return l - r;
      case K.PercentToken: return l % r;
      case K.AsteriskAsteriskToken: return Math.pow(l, r);
    }
  }
  return undefined;
}

/** Checks the top-level enums of `sf` (see the header). */
export function validateEnums(sf: ts.SourceFile, diags: Diagnostic[]) {
  for (const d of sf.statements) {
    if (!ts.isEnumDeclaration(d)) continue;
    try {
      validate(d);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
}

function validate(d: ts.EnumDeclaration) {
  if (d.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) {
    fail(d, 'TSN099', `\`declare enum\` is not supported: it only describes an enum that exists somewhere else, and Babel removes it, so the JavaScript version would have no "${d.name.text}" at run time; declare the enum with its values (\`enum ${d.name.text} { … }\`)`);
  }
  const s = symbol(d.name);
  if ((s?.declarations?.filter(ts.isEnumDeclaration).length ?? 0) > 1) {
    fail(d.name, 'TSN099', `the enum "${d.name.text}" is declared more than once (TypeScript merges the declarations): declare all its members in one \`enum\``);
  }
  if (d.members.length === 0) fail(d.name, 'TSN099', `the enum "${d.name.text}" has no members: natively its type would have no values; add a member, or use another type`);
  const prevPre = new Map<string, string | number>();
  let last: number | undefined = -1;
  for (const m of d.members) {
    const name = nameOf(m);
    const ts_ = CH!.getConstantValue(m);
    let v: string | number | undefined;
    if (m.initializer) v = evaluate(m.initializer, d, prevPre);
    else v = typeof last === 'number' ? last + 1 : undefined;
    if (ts_ === undefined || v === undefined || !Object.is(v, ts_)) {
      fail(m.initializer ?? m, 'TSN099', `the value of the enum member "${d.name.text}.${name}" must be known when compiling, the same for TypeScript and Babel: a number or string literal, an earlier member of ${d.name.text}, or an operation on them (\`1 << 2\`, \`A | B\`, \`'a' + 'b'\`); write other values as literals`);
    }
    // -0: Babel keeps -0 in the object and tsc writes 0 (it prints the number with String): a different value per tool.
    if (Object.is(v, -0)) fail(m.initializer ?? m, 'TSN099', `the enum member "${d.name.text}.${name}" is -0: Babel keeps -0 but tsc writes 0, so its value would depend on the tool that compiles the JavaScript; write 0`);
    prevPre.set(name, v!);
    last = typeof v === 'number' ? v : undefined;
  }
  const types = new Set([...prevPre.values()].map((v) => typeof v));
  if (types.size > 1) {
    fail(d.name, 'TSN120', `the enum "${d.name.text}" mixes numbers and strings: natively a value has one type, so every use would have to check which one it holds; make all its members numbers or all strings`);
  }
}

/** An enum inside a function: TSN099 (only allowed at the top level of the file). */
export function enumLocal(n: ts.EnumDeclaration): never {
  return fail(n, 'TSN099', `an enum can only be declared at the top level of the file, not inside a function: move "${n.name.text}" out`);
}

/**
 * The end of a value-returning function that TypeScript believes is unreachable because the last statement is a
 * `switch` without `default` covering every member of a numeric enum. TypeScript accepts any number as a numeric enum
 * (`const d: Dir = x`), and so does the boundary (it does not check: JS does not either): JavaScript would then go through
 * the switch without entering any case and return undefined, which does not exist natively. TSN099: a `default` is
 * required. A string enum is like a union of literals: TypeScript accepts no other string, and the boundary checks it
 * (XTR_LITERALS).
 */
export function endWithoutDefault(latest: ts.Statement | undefined) {
  while (latest && ts.isBlock(latest)) latest = latest.statements[latest.statements.length - 1];
  if (!latest || !CH || !ts.isSwitchStatement(latest) || latest.caseBlock.clauses.some(ts.isDefaultClause)) return;
  const t = CH.getTypeAtLocation(latest.expression);
  const parts = t.isUnion() ? t.types : [t];
  if (!parts.some((p) => p.flags & ts.TypeFlags.EnumLiteral && p.flags & ts.TypeFlags.NumberLike)) return;
  fail(latest, 'TSN099', `this switch over the numeric enum value "${latest.expression.getText()}" covers every member and the function ends after it, but TypeScript accepts any number as a numeric enum (\`const d: E = x\`, \`E.A | E.B\`, a number from JavaScript), so JavaScript can get past every case and return undefined, which native code cannot return; add a \`default:\` clause that returns or throws`);
}
