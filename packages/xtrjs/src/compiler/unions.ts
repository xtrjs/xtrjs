// Unions, literal types and tuples (JS compatibility block).
//
// - A literal type (`'bus'`, `1`, `true`) and a union of literals of the same type (`'bus' | 'train'`) are, inside, their
//   base type (TsnStr, f64, bool): comparisons, switch and concatenation are those of that type, so they give the
//   same result as JS for any value. TypeScript checks the values in the code; at the boundary, the bridge checks
//   that what arrives from JS is one of the literals (XTR_LITERALS), just as it checks that a number is a number: an outside
//   value is an error of the call, never a path that TypeScript believes impossible (the end of an exhaustive switch).
// - A field with a single literal (`kind: 'stop'`) is a constant: it is not stored in the Rust struct.
// - A discriminated union of records (`{ kind: 'stop'; id: i32 } | { kind: 'walk'; m: f64 }`) is a Rust enum with one
//   variant per record (V0, V1…). Narrowing is TypeScript's: where the checker says the value is a
//   variant, the read is `(*x.tsn_v0())`, which checks the variant (if TypeScript was wrong because something changed the
//   value after checking it, a panic, not a different value). At the boundary, XTR_UNION: the bridge reads the tag
//   field and then the variant.
// - A tuple `[A, B]` is a Rust tuple `(A, B,)`, an object with the single-owner rules of records; it crosses the
//   boundary as a JS array of that length (XTR_TUPLE).
import ts from 'typescript';
import { implsUnion } from './memory.ts';
import type { Diagnostic } from './diagnostics.ts';
import { checker, type Ex, type FnEmitter, ident } from './emit.ts';
import { rsStrLit } from './strings.ts';
import {
  ALIAS, baseOf, unionKey, CompileError, labelOf, fail, isCopy, byRef, isList, isLitTy, isMap, isOpt, isRec, isSet, isTup, isUni, type Lit, type LitTy, nullability,
  optional, recRs, type RecTy, rustTy, tyName, tyOfAnnotation, type Ty, UNIONS, type UniTy, literalOf, type TupTy,
} from './types.ts';

const K = ts.SyntaxKind;

/** The members of a union, without parentheses. */
function members(t: ts.TypeNode): ts.TypeNode[] {
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  return ts.isUnionTypeNode(t) ? t.types.flatMap(members) : [t];
}

/** `type X = 'a' | 'b'`, `type X = 1`, `type X = A | B`, `type X = { … } | { … }` (also with undefined/null). */
export function isAliasUnion(s: ts.TypeAliasDeclaration): boolean {
  if (s.typeParameters) return false;
  let t = s.type;
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  return ts.isUnionTypeNode(t) || literalOf(t) !== undefined || isTuple(t);
}

/** `[A, B]`, `readonly [A, B]`. */
function isTuple(t: ts.TypeNode): boolean {
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  if (ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.ReadonlyKeyword) t = t.type;
  return ts.isTupleTypeNode(t);
}

/**
 * The names of the file's aliases that are not unions of records: literals, tuples and unions of them (with
 * undefined or null). Needed before declaring them: `type A = Mode | undefined` with `Mode` further down.
 */
export function aliasWithoutRecords(sf: ts.SourceFile, importedNames: Set<string> = new Set()): Set<string> {
  const alias = sf.statements.filter((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && isAliasUnion(s));
  // Literal aliases imported from another file are also of this kind.
  const out = new Set<string>(importedNames);
  for (let change = true; change; ) {
    change = false;
    for (const s of alias) {
      if (out.has(s.name.text)) continue;
      const ok = members(s.type).every(
        (m) => nullability(m) !== undefined || literalOf(m) !== undefined || isTuple(m) || !(ts.isTypeLiteralNode(m) || (ts.isTypeReferenceNode(m) && ts.isIdentifier(m.typeName) && !m.typeArguments && !out.has(m.typeName.text) && !['i32', 'f64'].includes(m.typeName.text))),
      );
      if (ok) {
        out.add(s.name.text);
        change = true;
      }
    }
  }
  return out;
}

/**
 * The union and literal aliases of a file. First they are declared (their names are valid in record fields,
 * declared before or after); the variants written inline (`{ kind: 'a'; … }`) are unnamed records that
 * collectRecords fills in along with the rest; then `complete` picks the tag of each union.
 */
export class AliasUnion {
  variants: [ts.TypeLiteralNode, RecTy][] = [];
  /** The literal and tuple aliases, resolved once all the names are known (`resolver`). */
  private allSimple: ts.TypeAliasDeclaration[] = [];
  private noRecords = new Set<string>();
  private unions: [ts.TypeAliasDeclaration, UniTy, ts.TypeNode[]][] = [];
  private records: Map<string, RecTy>;
  private rsOf: (name: string) => string | undefined;
  constructor(records: Map<string, RecTy>, rsOf: (name: string) => string | undefined) {
    this.records = records;
    this.rsOf = rsOf;
    ALIAS.types = new Map();
  }

  /** The names of the file's aliases without records (aliasWithoutRecords). */
  learn(sf: ts.SourceFile, importedNames?: Set<string>) {
    this.noRecords = aliasWithoutRecords(sf, importedNames);
  }

  /**
   * The literal and tuple aliases, once the names of all records and unions are known (the fields of the
   * records are filled in later on the same objects). One that uses another of these aliases waits until it is ready.
   */
  resolver(diags: Diagnostic[]) {
    let pendingItems = this.allSimple;
    while (pendingItems.length) {
      const another: ts.TypeAliasDeclaration[] = [];
      for (const s of pendingItems) {
        try {
          ALIAS.types.set(s.name.text, tyOfAnnotation(s.type, this.records));
        } catch (e) {
          if (!(e instanceof CompileError)) throw e;
          another.push(s);
        }
      }
      if (another.length === pendingItems.length) {
        // No progress: the errors are real (one per alias).
        for (const s of another) {
          try {
            ALIAS.types.set(s.name.text, tyOfAnnotation(s.type, this.records));
          } catch (e) {
            if (e instanceof CompileError) diags.push(e.diag);
            else throw e;
          }
        }
        return;
      }
      pendingItems = another;
    }
  }

  declare(s: ts.TypeAliasDeclaration, diags: Diagnostic[]) {
    const name = s.name.text;
    const all = members(s.type);
    const rest = all.filter((m) => nullability(m) === undefined);
    const u = all.some((m) => nullability(m) === 'u');
    const n = all.some((m) => nullability(m) === 'n');
    // A union of records: some member is an object written there or the name of a record (or of another union of records).
    if (this.noRecords.has(name)) {
      this.allSimple.push(s);
      return;
    }
    try {
      const rs = this.rsOf(name) ?? ident(name);
      const uni: UniTy = { uni: name, rs, tag: '', vars: [] };
      ALIAS.types.set(name, u || n ? optional(uni, u, n, s.type) : uni);
      rest.forEach((m, k) => {
        if (ts.isTypeLiteralNode(m)) this.variants.push([m, { rec: name, rs: `${rs}__v${k}`, fields: [] }]);
      });
      this.unions.push([s, uni, rest]);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }

  /** The variants and the tag of each union of records (the record fields are already known). */
  complete(diags: Diagnostic[]) {
    for (const [s, uni, rest] of this.unions) {
      try {
        const vars: RecTy[] = [];
        for (const m of rest) {
          if (ts.isTypeLiteralNode(m)) {
            vars.push(this.variants.find(([x]) => x === m)![1]);
            continue;
          }
          const t = tyOfAnnotation(m, this.records);
          if (isRec(t)) vars.push(t);
          else if (isUni(t)) vars.push(...t.vars);
          else fail(m, 'TSN120', `the union "${s.name.text}" mixes records with ${tyName(t)}: a discriminated union has only records (each with a literal field that tells them apart), plus undefined or null`);
        }
        const tag = labelOf(vars);
        if (tag === undefined) {
          // Its uses are still emitted (their code is not used): with the variants and some tag, nothing reads an empty union.
          uni.vars = vars;
          uni.tag = vars[0]?.fields[0]?.name ?? '';
          UNTOLD.add(uni);
          fail(s.type, 'TSN121', `the records of the union "${s.name.text}" need a field with a literal type that tells them apart (\`kind: 'a'\` in one, \`kind: 'b'\` in the other), present in all of them: natively the value is one of the records, and only such a field says which`);
        }
        uni.tag = tag;
        uni.vars = vars;
        const key = unionKey(vars);
        if (!UNIONS.byKey.has(key)) UNIONS.byKey.set(key, uni);
        UNIONS.freshOnes.push(uni);
      } catch (e) {
        if (e instanceof CompileError) diags.push(e.diag);
        else throw e;
      }
    }
  }
}

/** The unions whose records nothing tells apart (TSN121 where they are declared). */
const UNTOLD = new WeakSet<UniTy>();

/** The function that stops a narrowing TypeScript believed true (the value changed after checking it). */
export const UNION_RUNTIME = `
#[cold]
#[inline(never)]
pub fn tsn_union_bad() -> ! {
    panic!("a union value is not the variant TypeScript narrowed it to (it changed after the check; in JavaScript the code would read fields of the other variant)")
}
`;

/** The Rust enum of a discriminated union, with accessors for each variant (`tsn_v0`, `tsn_v0_mut`, `tsn_v0_into`). */
export function enumOf(u: UniTy): string[] {
  const copy = isCopy(u);
  const acc = u.vars.map((r, k) => {
    const R = recRs(r);
    return [
      `    #[inline] pub fn tsn_v${k}(&self) -> &${R} { match self { ${u.rs}::V${k}(x) => x, _ => tsn_union_bad() } }`,
      `    #[inline] pub fn tsn_v${k}_mut(&mut self) -> &mut ${R} { match self { ${u.rs}::V${k}(x) => x, _ => tsn_union_bad() } }`,
      `    #[inline] pub fn tsn_v${k}_into(self) -> ${R} { match self { ${u.rs}::V${k}(x) => x, _ => tsn_union_bad() } }`,
      // Where TypeScript's narrowing may not hold (a field, which a call could have changed): None if it is not.
      `    #[inline] pub fn tsn_v${k}_o(&self) -> Option<&${R}> { match self { ${u.rs}::V${k}(x) => Some(x), _ => None } }`,
      `    #[inline] pub fn tsn_v${k}_o_mut(&mut self) -> Option<&mut ${R}> { match self { ${u.rs}::V${k}(x) => Some(x), _ => None } }`,
      `    #[inline] pub fn tsn_v${k}_o_into(self) -> Option<${R}> { match self { ${u.rs}::V${k}(x) => Some(x), _ => None } }`,
    ].join('\n');
  });
  return [
    copy ? '#[derive(Clone, Copy, Debug, PartialEq)]' : '#[derive(Clone, Debug)]',
    `pub enum ${u.rs} { ${u.vars.map((r, k) => `V${k}(${recRs(r)})`).join(', ')} }`,
    '#[allow(unreachable_patterns)]',
    `impl ${u.rs} {`,
    ...acc,
    `    #[inline] pub fn tsn_variant(&self) -> u32 { match self { ${u.vars.map((_, k) => `${u.rs}::V${k}(_) => ${k}`).join(', ')} } }`,
    '}',
    ...implsUnion(u.rs, u.vars),
    '',
  ];
}

/** The enums of the unions created in this emission (aliases and inline), once each. */
export function pendingEnums(): string[] {
  const out: string[] = [];
  const facts = new Set<string>();
  for (const u of UNIONS.freshOnes) {
    if (facts.has(u.rs) || !u.vars.length) continue;
    facts.add(u.rs);
    out.push(...enumOf(u));
  }
  return out;
}

export function resetUnions() {
  UNIONS.byKey = new Map();
  UNIONS.freshOnes = [];
  ALIAS.types = new Map();
}

// ---------------------------------------------------------------- literals at the boundary

/** The value of a TypeScript literal type (`"a"`, `1`, `true`); undefined if it is not one. */
function literalValue(t: ts.Type): Lit | undefined {
  if (t.flags & ts.TypeFlags.StringLiteral) return (t as ts.StringLiteralType).value;
  if (t.flags & ts.TypeFlags.NumberLiteral) return (t as ts.NumberLiteralType).value;
  if (t.flags & ts.TypeFlags.BooleanLiteral) return (t as unknown as { intrinsicName: string }).intrinsicName === 'true';
  return undefined;
}

/** The literals of a TypeScript type (`'a' | 'b'`); undefined if some part is not a literal. */
function literalsOf(t: ts.Type): Lit[] | undefined {
  const parts = t.isUnion() ? t.types : [t];
  const vs = parts.map(literalValue);
  return vs.every((v) => v !== undefined) ? (vs as Lit[]) : undefined;
}

/**
 * The boundary type: `ty` with a LitTy where TypeScript says the value is a literal or a union of literals
 * (`boolean`, which is `true | false`, stays bool). Records and unions carry theirs in their fields.
 */
export function withLiterals(ty: Ty, t: ts.Type | undefined, enums = false): Ty {
  const ch = checker();
  if (!t || !ch) return ty;
  if (ty === 'str' || ty === 'f64' || ty === 'bool' || ty === 'i32') {
    // A numeric enum accepts any number in TypeScript (`const d: Dir = x`): at the boundary, just another number, not
    // checked (enums.ts). With `enums` (JSON.parse), only its members: a LitTy with the enum's name.
    // A string enum is like a union of its literals.
    if (ty !== 'str' && (t.isUnion() ? t.types : [t]).some((p) => p.flags & ts.TypeFlags.EnumLiteral)) {
      const vs = enums && ty === 'f64' ? literalsOf(t) : undefined;
      if (!vs || vs.some((v) => typeof v !== 'number')) return ty;
      return { lit: 'f64', vals: [...new Set(vs)], enum: ch.typeToString(t) };
    }
    const vs = literalsOf(t);
    if (!vs || ty === 'i32') return ty;
    if (ty === 'bool' && vs.length === 2) return ty;
    const lit: LitTy = { lit: baseOf(vs[0]), vals: [...new Set(vs)] };
    return lit.lit === ty ? lit : ty;
  }
  if (isOpt(ty)) {
    const inside = withLiterals(ty.opt, ch.getNonNullableType(t), enums);
    return inside === ty.opt ? ty : { ...ty, opt: inside };
  }
  const args = (t.flags & ts.TypeFlags.Object) !== 0 ? ch.getTypeArguments(t as ts.TypeReference) : [];
  if (isList(ty)) {
    const e = ch.getIndexTypeOfType(t, ts.IndexKind.Number) ?? args[0];
    const d = withLiterals(ty.list, e, enums);
    return d === ty.list ? ty : { ...ty, list: d };
  }
  if (isMap(ty) && args.length === 2) {
    const [k, v] = [withLiterals(ty.map, args[0], enums), withLiterals(ty.val, args[1], enums)];
    return k === ty.map && v === ty.val ? ty : { ...ty, map: k, val: v };
  }
  if (isSet(ty) && args.length === 1) {
    const k = withLiterals(ty.set, args[0], enums);
    return k === ty.set ? ty : { ...ty, set: k };
  }
  if (isTup(ty) && args.length === ty.tup.length) {
    const es = ty.tup.map((x, i) => withLiterals(x, args[i], enums));
    return es.every((x, i) => x === ty.tup[i]) ? ty : { tup: es };
  }
  return ty;
}

/** `t` without the boundary LitTys (each one, its base type). */
export function withoutLiterals(t: Ty): Ty {
  if (isLitTy(t)) return t.lit;
  if (isOpt(t)) return { ...t, opt: withoutLiterals(t.opt) };
  if (isList(t)) return { ...t, list: withoutLiterals(t.list) };
  if (isMap(t)) return { ...t, map: withoutLiterals(t.map), val: withoutLiterals(t.val) };
  if (isSet(t)) return { ...t, set: withoutLiterals(t.set) };
  if (isTup(t)) return { tup: t.tup.map(withoutLiterals) };
  return t;
}

/** `t` contains a union, a tuple or a literal (also in a record field), which the bridge checks separately. */
function withShapes(t: Ty, seen = new Set<Ty>()): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isUni(t) || isTup(t) || isLitTy(t)) return true;
  if (isOpt(t)) return withShapes(t.opt, seen);
  if (isList(t)) return withShapes(t.list, seen);
  if (isSet(t)) return withShapes(t.set, seen);
  if (isMap(t)) return withShapes(t.map, seen) || withShapes(t.val, seen);
  if (isRec(t)) return t.fields.some((f) => f.constVal !== undefined || withShapes(boundaryFieldType(f), seen));
  return false;
}

/**
 * A parameter of an exported function that the function mutates (the bridge writes it back into the JS object) cannot
 * contain unions, tuples or literals: the write-back does not know how to write them (TSN124).
 */
export function noWriteBack(params: Ty[], decl: ts.SignatureDeclaration) {
  params.forEach((t, k) => {
    if (byRef(t) && withShapes(t)) {
      fail(decl.parameters[k], 'TSN124', `"${decl.parameters[k].name.getText()}" is changed by the function, and ${tyName(t)} holds a union, a tuple or a literal type: the bridge cannot write those back into the JavaScript object yet. Return the new value instead of changing the argument`);
    }
  });
}

/**
 * The boundary type of a record field (with LitTy inside), or undefined if it has no literals. With `enums`, the one for
 * JSON.parse (also the members of numeric enums).
 */
export function annotationBoundary(ty: Ty, node: ts.TypeNode, enums = false): Ty | undefined {
  const ch = checker();
  if (!ch) return undefined;
  const fr = withLiterals(ty, ch.getTypeFromTypeNode(node), enums);
  return fr === ty ? undefined : fr;
}

/** `t` carries the members of a numeric enum (a LitTy with `enum`, only from JSON.parse). */
export function withEnum(t: Ty): boolean {
  if (isLitTy(t)) return t.enum !== undefined;
  if (isOpt(t)) return withEnum(t.opt);
  if (isList(t)) return withEnum(t.list);
  if (isTup(t)) return t.tup.some(withEnum);
  return false;
}

/** A record field as it crosses the boundary: its constant value or its literals as LitTy. */
export function boundaryFieldType(f: { ty: Ty; constVal?: Lit; boundary?: Ty }): Ty {
  if (f.constVal !== undefined) return { lit: baseOf(f.constVal), vals: [f.constVal] };
  return f.boundary ?? f.ty;
}

/** Rust for a constant literal value (that of a field `kind: 'stop'`). */
export function rsLit(v: Lit): string {
  if (typeof v === 'string') return rsStrLit(v);
  if (typeof v === 'boolean') return String(v);
  if (Number.isInteger(v) && Math.abs(v) < 2 ** 53) return `${v}.0_f64`;
  return `f64::from_bits(0x${new DataView(new Float64Array([v]).buffer).getBigUint64(0, true).toString(16)})`;
}

// ---------------------------------------------------------------- unions in the code

/**
 * The variant TypeScript narrows `n` to (a read of a union `u`), by the type of its tag at that point:
 * a single literal. undefined if it is still the union.
 */
export function narrowedVariant(n: ts.Node, u: UniTy): number | undefined {
  const ch = checker();
  const t = ch?.getTypeAtLocation(n);
  if (!ch || !t || t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return undefined;
  const parts = (t.isUnion() ? t.types : [t]).filter((p) => !(p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)));
  const ks = new Set<number>();
  for (const p of parts) {
    const prop = ch.getPropertyOfType(p, u.tag);
    if (!prop) return undefined;
    const vs = literalsOf(ch.getTypeOfSymbol(prop));
    if (!vs) return undefined;
    for (const v of vs) {
      const k = u.vars.findIndex((r) => Object.is(r.fields.find((f) => f.name === u.tag)?.constVal, v));
      if (k < 0) return undefined;
      ks.add(k);
    }
  }
  return ks.size === 1 ? [...ks][0] : undefined;
}

/**
 * A read of a union that TypeScript narrowed to a variant: the record of that variant, checked. `mut`: the
 * same place for writing it (`place(…, true)`). If it is stored somewhere else (moved) and is not Copy, the variant is taken
 * out of the value (which is left moved, like any stored object).
 */
export function narrowUnion(n: ts.Expression, r: Ex, moves: boolean, failure?: () => string): Ex {
  const u = r.ty as UniTy;
  const k = narrowedVariant(n, u);
  if (k === undefined) return r;
  const v = u.vars[k];
  if (failure) {
    // A field (or an element): a call between the check and the read could have changed it; if it is not the variant, the
    // XTR TypeError (`failure`, a `!`), which a catch can catch.
    const si = (c: string) => `match ${c} { Some(tsn_x) => tsn_x, None => ${failure()} }`;
    if (moves && !isCopy(v)) return { code: si(`(${r.code}).tsn_v${k}_o_into()`), ty: v };
    return { code: `(*${si(`(${r.code}).tsn_v${k}_o()`)})`, ty: v, mutCode: `(*${si(`(${r.code}).tsn_v${k}_o_mut()`)})` };
  }
  if (moves && !isCopy(v)) return { code: `(${r.code}).tsn_v${k}_into()`, ty: v };
  return { code: `(*(${r.code}).tsn_v${k}())`, ty: v, mutCode: `(*(${r.code}).tsn_v${k}_mut())` };
}

/** The variant of `u` that is the record `r` (by its Rust name), or -1. */
export function variantIndex(u: UniTy, r: RecTy): number {
  return u.vars.findIndex((x) => recRs(x) === recRs(r));
}

/** A variant's record where the union is expected: `U::Vk(value)`. */
export function aUnion(u: UniTy, r: Ex): string | undefined {
  if (isUni(r.ty) && r.ty.rs !== u.rs) {
    // A union inside a larger one (`type More = Base | C`): each variant maps to its own in the larger one (with the same tag).
    const sub = r.ty;
    const ks = sub.vars.map((v) => variantIndex(u, v));
    if (sub.tag !== u.tag || ks.some((k) => k < 0)) return undefined;
    return `(match ${r.code} { ${sub.vars.map((_, i) => `${sub.rs}::V${i}(tsn_x) => ${u.rs}::V${ks[i]}(tsn_x)`).join(', ')} })`;
  }
  if (!isRec(r.ty)) return undefined;
  const k = variantIndex(u, r.ty);
  return k < 0 ? undefined : `${u.rs}::V${k}(${r.code})`;
}

/**
 * An object literal where a union is expected: the variant is given by the tag's value (TypeScript already checked
 * that the literal is one of them).
 */
export function objectUnion(fe: FnEmitter, n: ts.ObjectLiteralExpression, u: UniTy): Ex {
  const p = n.properties.find((x) => (ts.isPropertyAssignment(x) || ts.isShorthandPropertyAssignment(x)) && ts.isIdentifier(x.name) && x.name.text === u.tag);
  const ch = checker();
  const node = p && ts.isPropertyAssignment(p) ? p.initializer : p && ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
  // Without the tag written, with spread (`{ ...l, meters: 3 }` with `l` narrowed): the one TypeScript gives the literal.
  const fromSpread = (): Lit | undefined => {
    if (!ch || !n.properties.some(ts.isSpreadAssignment)) return undefined;
    const s = ch.getTypeAtLocation(n).getProperty(u.tag);
    return s ? literalValue(ch.getTypeOfSymbolAtLocation(s, n)) : undefined;
  };
  // A union whose records nothing tells apart is already TSN121, where it is declared: one error, and no code is used.
  if (!u.vars.length || UNTOLD.has(u)) return { code: 'unreachable!()', ty: u };
  const v = node && ch ? literalValue(ch.getTypeAtLocation(node)) : fromSpread();
  const k = v === undefined ? -1 : u.vars.findIndex((r) => Object.is(r.fields.find((f) => f.name === u.tag)?.constVal, v));
  if (k < 0) return fail(n, 'TSN121', `the variant of this ${u.uni} literal is unknown: write its "${u.tag}" field as a literal (\`${u.tag}: ${JSON.stringify(u.vars[0].fields.find((f) => f.name === u.tag)?.constVal).replace(/"/g, "'")}\`)`);
  const r = fe.object(n, u.vars[k]);
  return { code: `${u.rs}::V${k}(${r.code})`, ty: u };
}

/**
 * `x.f` on a union that is not narrowed: a field that all variants have with the same type (the tag, or another common one,
 * as TypeScript allows). A constant in a variant is its value.
 */
export function unionField(fe: FnEmitter, n: ts.PropertyAccessExpression, b: Ex): Ex {
  const u = b.ty as UniTy;
  const name = n.name.text;
  const fs = u.vars.map((r) => r.fields.find((f) => f.name === name));
  if (fs.some((f) => f === undefined)) return fail(n.name, 'TSN013', `${u.uni} has no field "${name}" in every variant: check "${u.tag}" first`);
  const ty = fs[0]!.ty;
  if (fs.some((f) => tyName(f!.ty) !== tyName(ty))) return fail(n.name, 'TSN099', `the field "${name}" has a different type in each variant of ${u.uni}: check "${u.tag}" first`);
  const comp = ty === 'str' || ty === 'date' || (isOpt(ty) && (ty.opt === 'str' || ty.opt === 'date'));
  if (!isCopy(ty) && !comp) return fail(n.name, 'TSN099', `the field "${name}" (${tyName(ty)}) of ${u.uni} can only be read after checking "${u.tag}" (it is an object, borrowed from the variant)`);
  const arms = fs.map((f, k) => `${u.rs}::V${k}(${f!.constVal !== undefined ? '_' : 'tsn_x'}) => ${f!.constVal !== undefined ? rsLit(f!.constVal) : `tsn_x.${ident(name)}${comp ? '.clone()' : ''}`}`);
  void fe;
  return { code: `(match &(${b.code}) { ${arms.join(', ')} })`, ty };
}

/**
 * `x.kind === 'stop'` (and `!==`, in either order) with `x` a union: the variant, without building the string. undefined if
 * it is not that form.
 */
export function compareTag(fe: FnEmitter, n: ts.BinaryExpression): Ex | undefined {
  const k = n.operatorToken.kind;
  if (k !== K.EqualsEqualsEqualsToken && k !== K.ExclamationEqualsEqualsToken) return undefined;
  const lit = (x: ts.Expression): Lit | undefined => {
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return x.text;
    if (ts.isNumericLiteral(x)) return Number(x.text);
    if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken && ts.isNumericLiteral(x.operand)) return -Number(x.operand.text);
    if (x.kind === K.TrueKeyword) return true;
    if (x.kind === K.FalseKeyword) return false;
    return undefined;
  };
  for (const [a, b] of [[n.left, n.right], [n.right, n.left]] as const) {
    let x: ts.Expression = a;
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    if (!ts.isPropertyAccessExpression(x)) continue;
    const v = lit(b);
    if (v === undefined) continue;
    // Only a union of objects (according to TypeScript) is evaluated here: the rest (a caught error, a record) goes its own way.
    const c = checker();
    const tt = c?.getTypeAtLocation(x.expression);
    if (!tt || !tt.isUnion() || !tt.types.some((t) => (t.flags & ts.TypeFlags.Object) !== 0)) continue;
    const base = fe.ex(x.expression);
    if (!isUni(base.ty) || base.ty.tag !== x.name.text) continue;
    const u = base.ty;
    const ks = u.vars.flatMap((r, i) => (Object.is(r.fields.find((f) => f.name === u.tag)?.constVal, v) ? [i] : []));
    const pat = ks.length ? ks.map((i) => `${u.rs}::V${i}(_)`).join(' | ') : '_';
    const code = ks.length ? `matches!(&(${base.code}), ${pat.split(' | ').map((p) => `&${p}`).join(' | ')})` : `{ let _ = &(${base.code}); false }`;
    return { code: k === K.EqualsEqualsEqualsToken ? code : `(!${code})`, ty: 'bool' };
  }
  return undefined;
}

// ---------------------------------------------------------------- tuples

/** `[a, b]` where a tuple is expected: `(a, b,)`, each element with its type. */
export function literalTuple(fe: FnEmitter, els: readonly ts.Expression[], at: ts.Node, t: TupTy): Ex {
  if (els.some((x) => ts.isSpreadElement(x) || ts.isOmittedExpression(x))) return fail(at, 'TSN122', 'a tuple literal lists its elements (no spread or holes)');
  if (els.length !== t.tup.length) return fail(at, 'TSN013', `expected ${t.tup.length} elements for ${tyName(t)}, not ${els.length}`);
  return { code: `(${els.map((x, i) => `${fe.value(x, t.tup[i])},`).join(' ')})`, ty: t };
}

/** The constant index of a tuple element (`t[0]`); TSN122 if it is not one. */
export function tupleIndex(e: ts.Expression, t: TupTy): number {
  let x = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  const k = ts.isNumericLiteral(x) ? Number(x.text) : NaN;
  if (!Number.isInteger(k) || k < 0 || k >= t.tup.length) {
    return fail(e, 'TSN122', `a tuple element is read with a constant index (\`t[0]\` … \`t[${t.tup.length - 1}]\`): natively each element of ${tyName(t)} has its own type and place`);
  }
  return k;
}

/** `t[k]` on a tuple: the element (a string or a Date is shared, as when reading a field). */
export function tupleElement(fe: FnEmitter, n: ts.ElementAccessExpression, t: TupTy): Ex {
  const k = tupleIndex(n.argumentExpression, t);
  const b = fe.ex(n.expression);
  const ty = t.tup[k];
  const comp = ty === 'str' || ty === 'date' || (isOpt(ty) && (ty.opt === 'str' || ty.opt === 'date'));
  return { code: `(${b.code}).${k}${comp ? '.clone()' : ''}`, ty, mutCode: `(${b.mutCode ?? b.code}).${k}` };
}

/** What cannot be written in a tuple (yet): its elements. */
export function noTupleWrite(at: ts.Node): never {
  return fail(at, 'TSN122', 'writing an element of a tuple is not supported yet: build a new tuple (`t = [x, t[1]]`)');
}

export { rustTy };
