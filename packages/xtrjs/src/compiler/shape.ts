// The shape of a store (docs/store-format.md, "The shape of a store"): what `persist` saves of each field of a store, as
// the JavaScript twin (store/format.cjs) and the Rust code of the store read it. The same function describes the store for
// both, from the compiler's type of each field (Ty) and TypeScript's (for the values of literal types and the members of
// enums, which Ty does not keep).
//
// Decisions:
// - A field declared `Transient<T>` is not in the shape, nor in the mask of saved fields.
// - A store's fields are all `#private` (TSN090): each is saved under its name without `#`.
// - A type that cannot be saved is `{ no: reason }` where it is (the field, an array's element, a record's field…), never a
//   compiler error: a store that is not persisted does not change. A type nested more than 64 levels deep is `{ no }` as a
//   whole field.
// - The same store gives the same shape whatever other files are compiled with it, and in whatever order (Metro compiles
//   one file and what it imports; `xtr build`, all of them): what TypeScript and the compiler order by creation is put in
//   an order of its own.
//   - The values of a literal union (and of a string enum, which is matched by value) are sorted: strings by code unit,
//     numbers ascending, false before true. Enum members keep their declaration order.
//   - A union's variants are sorted by the value of their tag, in the same order. The tag is the field that tells them
//     apart; if several do, the first of their names by code unit (the compiler takes the first in the order of the
//     union it registered first: `A | B` and `B | A` are one union).
//   - The tag of a variant written with an enum member (`{ dir: Dir.Back }`) is the first member in declaration order
//     with that value: with `enum Dir { Down = 5, Back = 5 }`, `Down` (TypeScript keeps either name for that value).
// - A field without an annotation has the base type of its value, the one the compiler gives it: `readonly #v = 1` is
//   'f64', not the literal 1, so that changing the constant does not change the shape. An annotation with a literal type
//   (`#v: 1 = 1`) keeps it.
// - A member of a numeric enum is never saved by its value alone: mixed with numbers or with another enum's members
//   (`1 | D.A`), its type is `{ no }`, and a union's tag is a field of one kind (`{ no }` if only mixed ones tell the
//   variants apart). Renumbering the enum would otherwise load a saved member as another one.
// - Numbers the format does not allow (docs/store-format.md, "Rules"): a `oneOf` has no NaN and an `enum` no -0 (the
//   compiler already rejects such a member, TSN099); a type with one is `{ no }`. NaN and ±Infinity elsewhere are kept.
// - One object per type: a record, a union or any other type used more than once (the same type in TypeScript and in
//   the compiler) is the same Shape object. The generated text writes a shape used more than once once, by its contents
//   (`persistMeta`), so the text does not depend on which objects are shared either.
import ts from 'typescript';
import type { RecordShape, Shape } from '../../store/index.d.cts';
import type { Class, Field as ClassField } from './classes.ts';
import { bit } from './effects.ts';
import {
  type Elem, type Field, isArr, isCls, isFn, isIntl, isList, isLitTy, isMap, isOpt, isRec, isSet, isTable, isTup, isUni, type Lit, recRs, type RecTy, type Ty, tyName, type UniTy,
} from './types.ts';

export type { Shape };

/** What `persist` saves of a store: its saved fields in declaration order (by source name, `#coins`), and their bits. */
export type StoreShape = { fields: [source: string, shape: Shape][]; mask: number };

const TYPED: Record<Elem, string> = {
  i8: 'Int8Array', u8: 'Uint8Array', u8c: 'Uint8ClampedArray', i16: 'Int16Array', u16: 'Uint16Array', i32: 'Int32Array', u32: 'Uint32Array', f32: 'Float32Array', f64: 'Float64Array',
};

/**
 * The version of the rules that give a store its shape (this file). A file that declares stores has it in its fingerprint
 * (xtr-file.ts, fileHash): a compiler whose rules give an unchanged file another shape then counts as another version
 * of the file, and its native code is not used with an older bundle. Raise it whenever a store's shape can change;
 * tests/store-shape.test.ts fails if the shape of its reference store changes and this does not.
 */
export const SHAPE_RULES = 1;

/** Levels a shape may have (store/format.cjs, MAX_DEPTH). */
const MAX_DEPTH = 64;

/** Why a type cannot be saved (docs/store-format.md, "Types that are { no }"). */
export const NO = {
  fn: 'a function',
  instance: 'a class instance',
  intl: 'an Intl object',
  deep: `its type is nested more than ${MAX_DEPTH} levels deep`,
  mixed: 'members of a numeric enum mixed with numbers or with members of another enum: saved by value, a member would load as another one after the enum is renumbered; use members of one enum, or numbers',
  mixedTags: 'a union whose variants are told apart only by members of a numeric enum mixed with numbers or with members of another enum: saved by value, a variant would load as another one after the enum is renumbered; tag every variant with a member of one enum, or with a number or a string',
} as const;

/**
 * The shape of the store `c`. `ch`: the checker of the program `c` was compiled from (literal values and enum members);
 * without it, literal types are their base type.
 */
export function storeShape(c: Class, ch: ts.TypeChecker | undefined): StoreShape {
  const b = new Builder(ch);
  const fields: [string, Shape][] = [];
  let mask = 0;
  c.fields.forEach((f: ClassField, i) => {
    if (f.transient) return;
    mask |= bit(i);
    // Without an annotation, the base type of the initializer (`readonly #v = 1` is a number, not the literal 1).
    let t = ch?.getTypeAtLocation(f.decl);
    if (t && ch && ts.isPropertyDeclaration(f.decl) && !f.decl.type) t = ch.getBaseTypeOfLiteralType(t);
    const s = b.shape(f.ty, t);
    fields.push([f.key, depth(s, new Map()) > MAX_DEPTH ? { no: NO.deep } : s]);
  });
  return { fields, mask };
}

/** The levels of a shape (a type with no inner type is 1). */
function depth(s: Shape, memo: Map<object, number>): number {
  if (typeof s !== 'object') return 1;
  const known = memo.get(s);
  if (known !== undefined) return known;
  let d = 1;
  for (const x of inner(s)) d = Math.max(d, 1 + depth(x, memo));
  memo.set(s, d);
  return d;
}

/** The types directly inside a shape. */
export function inner(s: Shape): Shape[] {
  if (typeof s !== 'object') return [];
  if ('optional' in s) return [s.optional];
  if ('record' in s) return s.record.map((f) => f[1]);
  if ('tuple' in s) return [...s.tuple];
  if ('array' in s) return [s.array];
  if ('map' in s) return [s.map, s.to];
  if ('set' in s) return [s.set];
  if ('union' in s) return [...s.variants];
  if ('table' in s) return [s.row];
  return [];
}

/** A Map key or a Set element: a number, a boolean, a string, a literal union or an enum. */
function isKey(s: Shape): boolean {
  return typeof s === 'string' ? s !== 'date' : 'oneOf' in s || 'enum' in s;
}

const literalValue = (t: ts.Type): Lit | undefined => {
  if (t.flags & ts.TypeFlags.StringLiteral) return (t as ts.StringLiteralType).value;
  if (t.flags & ts.TypeFlags.NumberLiteral) return (t as ts.NumberLiteralType).value;
  if (t.flags & ts.TypeFlags.BooleanLiteral) return (t as unknown as { intrinsicName: string }).intrinsicName === 'true';
  return undefined;
};

/** The values of a union of literals (`'a' | 'b'`, a string enum), without repeats, or undefined if a part is not a literal. */
function literals(parts: readonly ts.Type[]): Lit[] | undefined {
  const vs = parts.map(literalValue);
  if (vs.some((v) => v === undefined)) return undefined;
  return [...new Set((vs as Lit[]).map((v) => (v === 0 ? 0 : v)))];
}

/** Strings by code unit, numbers ascending (NaN last), false before true. */
function compare(a: Lit, b: Lit): number {
  if (typeof a === 'number' && typeof b === 'number' && (Number.isNaN(a) || Number.isNaN(b))) return Number.isNaN(a) ? (Number.isNaN(b) ? 0 : 1) : -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A literal union: its values sorted, or `{ no }` if one is NaN (a `oneOf` has none). */
function oneOf(vs: readonly Lit[]): Shape {
  if (vs.some((v) => typeof v === 'number' && Number.isNaN(v))) return { no: 'a literal that is NaN' };
  return { oneOf: [...vs].sort(compare) } as Shape;
}

/** The members of an enum declaration, in declaration order, with their values. */
function membersOf(d: ts.EnumDeclaration, ch: ts.TypeChecker): [name: string, value: number][] {
  return d.members.map((m) => [ts.isIdentifier(m.name) || ts.isStringLiteral(m.name) ? m.name.text : m.name.getText(), ch.getConstantValue(m) as number]);
}

/** An enum shape, or `{ no }` if a member's value is -0 (an `enum` has none). */
function enumShape(members: [string, number][]): Shape {
  if (members.some(([, v]) => Object.is(v, -0))) return { no: 'an enum member whose value is -0' };
  return { enum: members };
}

/** The fields that tell the variants of a union apart: in each one, a literal of the same base type and another value. */
function tags(vars: readonly RecTy[]): string[] {
  return vars[0].fields
    .map((f) => f.name)
    .filter((n) => {
      const vs = vars.map((r) => r.fields.find((x) => x.name === n)?.constVal);
      if (vs.some((v) => v === undefined || typeof v !== typeof vs[0])) return false;
      return vs.every((v, i) => vs.findIndex((w) => compare(v!, w!) === 0) === i);
    })
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The numeric enum a type's value is a member of, or undefined if it is not a member of one. */
function numericEnumOf(t: ts.Type | undefined): ts.EnumDeclaration | undefined {
  if (!t || !(t.flags & ts.TypeFlags.EnumLiteral) || typeof literalValue(t) !== 'number') return undefined;
  const d = t.symbol?.valueDeclaration;
  const e = d && ts.isEnumMember(d) ? d.parent : d;
  return e && ts.isEnumDeclaration(e) ? e : undefined;
}

class Builder {
  private ch: ts.TypeChecker | undefined;
  /** One shape per (TypeScript type, compiler type): records and unions by their Rust name, the rest by object. */
  private memo = new Map<ts.Type | undefined, Map<object | string, Shape>>();

  constructor(ch: ts.TypeChecker | undefined) {
    this.ch = ch;
  }

  shape(ty: Ty, t: ts.Type | undefined): Shape {
    if (typeof ty === 'string' && !ty.startsWith('intl.')) return this.scalar(ty, t);
    const key = isRec(ty) ? `r:${recRs(ty)}` : isUni(ty) ? `u:${ty.rs}` : (ty as object);
    let byTy = this.memo.get(t);
    if (!byTy) this.memo.set(t, (byTy = new Map()));
    const known = byTy.get(key);
    if (known) return known;
    const s = this.compound(ty, t);
    byTy.set(key, s);
    return s;
  }

  private args(t: ts.Type | undefined): readonly ts.Type[] {
    return t && this.ch && t.flags & ts.TypeFlags.Object ? this.ch.getTypeArguments(t as ts.TypeReference) : [];
  }

  private compound(ty: Ty, t: ts.Type | undefined): Shape {
    const ch = this.ch;
    if (isOpt(ty)) {
      const absent = ty.u && ty.n ? 'both' : ty.n ? 'null' : 'undefined';
      return { optional: this.shape(ty.opt, t && ch?.getNonNullableType(t)), absent };
    }
    if (isRec(ty)) return ty.fields.length ? this.record(ty, t) : { no: 'a record without fields' };
    if (isUni(ty)) return this.union(ty, t && ch?.getNonNullableType(t));
    if (isTup(ty)) {
      if (!ty.tup.length) return { no: 'an empty tuple' };
      const a = this.args(t);
      return { tuple: ty.tup.map((x, i) => this.shape(x, a[i])) };
    }
    if (isList(ty)) return { array: this.shape(ty.list, (t && ch?.getIndexTypeOfType(t, ts.IndexKind.Number)) ?? this.args(t)[0]) };
    if (isArr(ty)) return { typed: TYPED[ty.arr] } as Shape;
    if (isMap(ty)) {
      const a = this.args(t);
      return { map: this.key(this.shape(ty.map, a[0])), to: this.shape(ty.val, a[1]) };
    }
    if (isSet(ty)) return { set: this.key(this.shape(ty.set, this.args(t)[0])) };
    if (isTable(ty)) return { table: ty.key, row: this.record(ty.table, this.args(t)[0]) };
    if (isLitTy(ty)) return oneOf(ty.vals);
    if (isFn(ty)) return { no: NO.fn };
    if (isCls(ty)) return { no: NO.instance };
    if (isIntl(ty)) return { no: NO.intl };
    return { no: `a value of type ${tyName(ty)}` };
  }

  private key(s: Shape): Shape {
    if (typeof s === 'object' && 'no' in s) return s;
    return isKey(s) ? s : { no: 'a Map key or a Set element that is not a number, a boolean or a string' };
  }

  /** i32, f64, bool, str, date; with TypeScript's type, a literal union, a literal or an enum. */
  private scalar(ty: Ty, t: ts.Type | undefined): Shape {
    if (ty === 'i32' || ty === 'date') return ty;
    if (ty !== 'str' && ty !== 'f64' && ty !== 'bool') return { no: `a value of type ${tyName(ty)}` };
    const base = ty === 'str' ? 'string' : ty;
    if (!t) return base;
    const parts = t.isUnion() ? t.types : [t];
    // Members of one numeric enum keep their names; mixed with numbers or another enum's, they could only be saved by value.
    if (ty === 'f64' && parts.some((p) => p.flags & ts.TypeFlags.EnumLiteral)) return this.enumOf(parts) ?? { no: NO.mixed };
    const vs = literals(parts);
    const js = ty === 'str' ? 'string' : ty === 'f64' ? 'number' : 'boolean';
    if (!vs || vs.some((v) => typeof v !== js)) return base;
    if (ty === 'bool' && vs.length === 2) return 'bool';
    return oneOf(vs);
  }

  /** The members of a numeric enum that the parts of a type hold, in declaration order (aliases included). */
  private enumOf(parts: readonly ts.Type[]): Shape | undefined {
    const ch = this.ch;
    const decls = new Set(parts.map((p) => p.symbol?.valueDeclaration?.parent));
    const [d] = decls;
    if (!ch || decls.size !== 1 || !d || !ts.isEnumDeclaration(d)) return undefined;
    const values = new Set(parts.map(literalValue));
    if ([...values].some((v) => typeof v !== 'number')) return undefined;
    // A Set finds NaN, and 0 for -0.
    return enumShape(membersOf(d, ch).filter(([, v]) => values.has(v)));
  }

  private record(r: RecTy, t: ts.Type | undefined): RecordShape {
    const key = `r:${recRs(r)}`;
    let byTy = this.memo.get(t);
    if (!byTy) this.memo.set(t, (byTy = new Map()));
    const known = byTy.get(key);
    if (known) return known as RecordShape;
    const s: RecordShape = { record: r.fields.map((f) => [f.name, this.field(f, this.property(t, f.name))] as const) };
    byTy.set(key, s);
    return s;
  }

  private property(t: ts.Type | undefined, name: string): ts.Type | undefined {
    const p = t?.getProperty(name);
    return p && this.ch ? this.ch.getTypeOfSymbol(p) : undefined;
  }

  /**
   * A record's field: a constant one (`kind: 'stop'`, `dir: Dir.Up`) is the literal type of its one value; an enum
   * member is the first member of its enum, in declaration order, with that value (TypeScript keeps either name of two
   * members with one value).
   */
  private field(f: Field, t: ts.Type | undefined): Shape {
    if (f.constVal === undefined) return this.shape(f.ty, t);
    const v = f.constVal;
    const parts = t ? (t.isUnion() ? t.types : [t]) : [];
    // The enum of the type (a member whose value is not a literal, NaN, has the enum's type).
    const enums = new Set(parts.map((p) => {
      const d = p.symbol?.valueDeclaration;
      return d && ts.isEnumMember(d) ? d.parent : d;
    }));
    const [d] = enums;
    if (typeof v === 'number' && this.ch && enums.size === 1 && d && ts.isEnumDeclaration(d)) {
      const m = membersOf(d, this.ch).find(([, x]) => Object.is(x, v));
      if (m) return enumShape([m]);
    }
    return oneOf([v === 0 ? 0 : v]);
  }

  private union(u: UniTy, t: ts.Type | undefined): Shape {
    const parts = t ? (t.isUnion() ? t.types : [t]) : [];
    const partOf = (v: RecTy): ts.Type | undefined => {
      const tag = v.fields.find((f) => f.name === u.tag)?.constVal;
      return parts.find((p) => {
        const pt = this.property(p, u.tag);
        return pt !== undefined && Object.is(literalValue(pt), tag);
      });
    };
    if (!u.vars.length) return { no: 'an empty union' };
    // A tag of one kind in every variant: all members of one numeric enum, or none (numbers, strings, booleans). Mixed,
    // a member would be saved by its value alone.
    const oneKind = (n: string) => new Set(u.vars.map((v) => numericEnumOf(this.property(partOf(v), n)) ?? typeof v.fields.find((f) => f.name === n)!.constVal)).size === 1;
    const candidates = tags(u.vars);
    // The compiler keeps the variants and the tag of the first union it registered with them: an order of its own.
    const tag = candidates.find(oneKind);
    if (tag === undefined) return { no: NO.mixedTags };
    const valueOf = (v: RecTy) => v.fields.find((f) => f.name === tag)!.constVal!;
    const vars = [...u.vars].sort((a, b) => compare(valueOf(a), valueOf(b)));
    return { union: tag, variants: vars.map((v) => this.record(v, partOf(v))) };
  }
}

/**
 * The text of what `persist` saves of a store, as the generated code gives it to `__storeClass` (transform.ts):
 * `[fields, mask]`, or `[fields, mask, defs]`, the saved fields (`[source name, shape]`) and their bits in the effect
 * masks (StorePersistMeta in store/index.d.cts).
 * A shape also comes from the files the store's file imports, and Metro caches a file's output by its own text: xtrjs/metro
 * records those files and their hashes with the output, and its cache stores give a miss once one changed
 * (metro/imports.cjs), in Debug and Release bundles alike. It can still be stale where that record is not read: a running
 * Metro server transforms again only the file that changed, not the files that import it, until one of them changes or
 * the server restarts; and a bundler that uses xtrjs/babel without withXtr caches by the file's text alone. The
 * fingerprint is never stale (the wrapper mixes in the imported files' own at run time), so stale text never runs new
 * native code. Only `__storePersist` reads this text
 * (store/index.cjs): its `shape`, `sources` and `mask`, and `read`/`write` only on the JavaScript class. The native class
 * never depends on it: native code has its own description of the store, from the same compiler.
 * A shape that appears more than once (the same contents, whichever objects hold them) is written once, in `defs`, and
 * as `{"$":k}` everywhere it is used, so the text grows with the number of types, not with the number of times they
 * appear (a record of two fields of a record of two fields… would double at each level). Each one's inner shapes come
 * first in `defs`. It is JSON except for the numbers JSON does not have: NaN is `0/0`, Infinity `1/0`, -Infinity `-1/0`.
 */
export function persistMeta(p: StoreShape): string {
  // One object per contents (the first one found), so that what is shared depends only on the shape.
  const same = new Map<object, Shape>();
  const byText = new Map<string, Shape>();
  const index = new Map<object, number>();
  const one = <T extends Shape>(x: T): T => {
    if (typeof x !== 'object') return x;
    const known = same.get(x);
    if (known) return known as T;
    const text = literal(rebuild(x, (y) => (typeof y === 'object' ? { $: index.get(one(y) as object) } : y)));
    let r = byText.get(text);
    if (!r) {
      byText.set(text, (r = x));
      index.set(x, index.size);
    }
    same.set(x, r);
    return r as T;
  };
  const uses = new Map<object, number>();
  const count = (x: Shape) => {
    if (typeof x !== 'object') return;
    const n = (uses.get(x) ?? 0) + 1;
    uses.set(x, n);
    if (n === 1) inner(x).forEach((y) => count(one(y)));
  };
  p.fields.forEach(([, x]) => count(one(x)));
  const defs: unknown[] = [];
  const at = new Map<object, number>();
  const out = (x: Shape): unknown => {
    if (typeof x !== 'object') return x;
    const k = at.get(x);
    if (k !== undefined) return { $: k };
    const copy = rebuild(x, (y) => out(one(y)));
    if ((uses.get(x) ?? 0) < 2) return copy;
    at.set(x, defs.length);
    defs.push(copy);
    return { $: defs.length - 1 };
  };
  const fields = p.fields.map(([n, x]) => [n, out(one(x))]);
  return literal(defs.length ? [fields, p.mask, defs] : [fields, p.mask]);
}

/** A copy of the shape `x` with `f` applied to each of its inner shapes. */
function rebuild(x: Shape & object, f: (s: Shape) => unknown): unknown {
  if ('optional' in x) return { optional: f(x.optional), absent: x.absent };
  if ('record' in x) return { record: x.record.map(([n, t]) => [n, f(t)]) };
  if ('tuple' in x) return { tuple: x.tuple.map(f) };
  if ('array' in x) return { array: f(x.array) };
  if ('map' in x) return { map: f(x.map), to: f(x.to) };
  if ('set' in x) return { set: f(x.set) };
  if ('union' in x) return { union: x.union, variants: x.variants.map(f) };
  if ('table' in x) return { table: x.table, row: f(x.row) };
  return x;
}

/** JSON, with NaN, ±Infinity and -0 written as JavaScript expressions that give them (`0/0`, `1/0`, `-1/0`, `-0`). */
function literal(v: unknown): string {
  if (typeof v === 'number') return Number.isNaN(v) ? '0/0' : v === Infinity ? '1/0' : v === -Infinity ? '-1/0' : Object.is(v, -0) ? '-0' : JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(literal).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}:${literal(x)}`).join(',')}}`;
  return JSON.stringify(v);
}
