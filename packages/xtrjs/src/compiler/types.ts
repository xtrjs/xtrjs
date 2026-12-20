import ts from 'typescript';
import type { Diagnostic } from './diagnostics.ts';
import { enumType, valueOfType } from './enums.ts';

/**
 * `mut`: an array parameter the function writes to (inferred, see emit.ts); it does not count for type equality.
 * `err`: the variable of a `catch (e)` (a JS error: `Error`, `RangeError`…); supports `instanceof`, `throw e`,
 * `e.message` and `e.name`.
 * `str`: a JS string (`string`), in Rust `TsnStr` (UTF-16 code units; see strings.ts).
 * `date`: a JS `Date`, in Rust `TsnDate`: a shared reference, as in JS (see dates.ts).
 * `intl.NumberFormat`, `intl.DateTimeFormat`, `intl.Collator`: an Intl object, in Rust `TsnIntl` (see intl.ts).
 */
export type Ty = 'i32' | 'f64' | 'bool' | 'void' | 'err' | 'str' | 'date' | IntlTy | ArrTy | RecTy | ListTy | MapTy | SetTy | OptTy | ClsTy | TupTy | UniTy | LitTy | FnTy | TableTy | RowTy | RowsTy;
/**
 * `Table<T>` of `xtrjs/store` (store.ts): a keyed collection of rows, only as a `#private` field of a store. `table`: the
 * row type, a flat record; `key`: the name of its key field, a required i32 or string (`keyTy`). In Rust
 * `TsnTable<K, T>` (table-runtime.ts). `key` is empty only for an annotation `Table<T>` without its `new Table(…)`.
 */
export type TableTy = { table: RecTy; key: string; keyTy: 'i32' | 'str' };
/** `Row<T>`: a row read from a table, a snapshot that later changes do not modify. In Rust `TsnRow<T>`: copying it shares it. */
export type RowTy = { row: RecTy };
/**
 * `Rows<T>`: rows read from a table, in a list. In Rust `Vec<TsnRow<T>>`, with a single owner like a list. It is also a
 * ListTy of its rows (`list`): reading it (length, an index, for…of, map, reduce, a read-only parameter) is reading a list
 * of shared values; only filter, sort and slice differ (they give a new Rows and never change their receiver).
 */
export type RowsTy = { rows: RecTy; list: RowTy };
/** The Rows of the record `r`. */
export function rowsOf(r: RecTy): RowsTy {
  return { rows: r, list: { row: r } };
}
/**
 * A function value (`(a: f64, b: f64) => f64`): in Rust `TsnFn<dyn Fn(f64, f64) -> f64>`, an `Rc` of a closure (see
 * closures.ts). Copying it shares the same function, as in JS. Its object parameters are borrowed read-only.
 */
export type FnTy = { fn: Ty[]; ret: Ty };
/**
 * A tuple `[A, B]` (also `readonly [A, B]`): in JS, a fixed-length array; in Rust, a tuple `(A, B,)`. It is an
 * object, with the single-owner rules of records (unions.ts).
 */
export type TupTy = { tup: Ty[] };
/**
 * A discriminated union of records (`{ kind: 'a'; … } | { kind: 'b'; … }`): in Rust an enum with one variant per record
 * (`V0`, `V1`…). `tag`: the literal field that tells them apart. `mut`: as in ListTy (a parameter the function changes).
 * See unions.ts.
 */
export type UniTy = { uni: string; rs: string; tag: string; vars: RecTy[]; mut?: boolean };
/** A literal value of a literal type (`'bus'`, `1`, `true`). */
export type Lit = string | number | boolean;
/**
 * Only at the boundary (ffi.ts): a value of a literal type or a union of literals (`'bus' | 'train'`), which inside is
 * its base type (`str`, `f64`, `bool`) and which the bridge checks when reading it (XTR_LITERALS). `enum`: only in JSON.parse,
 * the members of a numeric enum (with their name, for the message); at the boundary a numeric enum is not checked.
 */
export type LitTy = { lit: 'str' | 'f64' | 'bool'; vals: Lit[]; enum?: string };
/**
 * An instance of a class from the file (classes.ts): a reference, as in JS. In Rust `Rc<Root>`, where
 * `Root` is the hierarchy's struct (the class without `extends` it descends from). Copying it shares the object.
 */
export type ClsTy = { cls: string };
/**
 * `T | undefined` (u), `T | null` (n) or `T | null | undefined` (both): an optional value. In Rust, `Option<T>` (u or n)
 * or `TsnNu<T>` (both: Undef, Null, Val). T is neither void nor another optional. See optional.ts.
 */
export type OptTy = { opt: Ty; u: boolean; n: boolean };
/**
 * `Array<T>` / `T[]`: a growable Vec<T>. As a parameter, a read-only `&[T]`; with `mut` (a parameter the
 * function changes, inferred as for typed arrays), `&mut Vec<T>`: the changes reach the caller, as in JS.
 */
export type ListTy = { list: Ty; mut?: boolean };
/** `Map<K, V>`: TsnMap<K, V> (insertion order, SameValueZero keys). `mut`: as in ListTy. */
export type MapTy = { map: Ty; val: Ty; mut?: boolean };
/** `Set<T>`: TsnSet<T>. `mut`: as in ListTy. */
export type SetTy = { set: Ty; mut?: boolean };
export type ArrTy = { arr: Elem; mut?: boolean };
/**
 * Element type of a typed array. `u8c` is Uint8ClampedArray (same storage as Uint8Array, a different
 * conversion on write). On read, each element is an `f64` (f64, f32, u32) or an `i32` (the rest).
 */
export type Elem = 'f64' | 'i32' | 'f32' | 'i8' | 'i16' | 'u8' | 'u8c' | 'u16' | 'u32';
/**
 * A record field: f64, i32, boolean, another record, a typed array or an Array<T>. `constVal`: the value of a field of a
 * literal type (`kind: 'stop'`), which is not stored in Rust (it is a constant). `boundary`: the type with its literals for
 * the bridge (LitTy inside), if it has any (unions.ts). `json`: the one for JSON.parse, if different (with the members of
 * numeric enums, which the boundary does not check).
 */
export type Field = { name: string; ty: Ty; constVal?: Lit; boundary?: Ty; json?: Ty };
/**
 * Record: a top-level `type Name = { … }` alias. It is nominal (by name), even though TS is structural.
 * `mut`: a parameter the function changes (as in ListTy); it is a copy of the RecTy, never the one in `records`.
 */
/**
 * A record: `rec` is its name in the source (messages, JavaScript); `rs`, its name in Rust, which differs from `rec` when
 * another file declares another record (or a class) with the same name (each file's names are its own). Two records
 * are the same if they have the same `rs`.
 */
export type RecTy = { rec: string; fields: Field[]; mut?: boolean; rs?: string };

/** The Rust name of a record (also the key that identifies it). */
export function recRs(t: RecTy): string {
  return t.rs ?? t.rec;
}

/** The Intl classes Hermes implements (React Native 0.88/0.89), with their code (XTR_INTL_NUMBER_FORMAT…); see intl.ts. */
export const CLASSES_INTL = { NumberFormat: 0, DateTimeFormat: 1, Collator: 2 } as const;
export type IntlClass = keyof typeof CLASSES_INTL;
export type IntlTy = `intl.${IntlClass}`;
/** What Hermes lacks (`Intl.PluralRules` is undefined in Hermes): TSN080; anything else that is missing, TSN081. */
const INTL_WITHOUT_HERMES = ['PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Segmenter', 'DisplayNames', 'Locale', 'DurationFormat', 'supportedValuesOf'];
const INTL_METHODS_WITHOUT_HERMES = ['formatRange', 'formatRangeToParts'];

export function isIntl(t: Ty | undefined): t is IntlTy {
  return typeof t === 'string' && t.startsWith('intl.');
}

/** `Intl.X` (or `Intl.X.prototype.m`) that is not in the native code: TSN080 if Hermes lacks it, otherwise TSN081. */
export function noIntl(n: ts.Node, what: string): never {
  const c = what.replace(/^Intl\./, '');
  const m = /\.prototype\.(\w+)$/.exec(what)?.[1];
  if (INTL_WITHOUT_HERMES.includes(c) || (m && INTL_METHODS_WITHOUT_HERMES.includes(m))) {
    return fail(n, 'TSN080', `${what} is not available: Hermes (React Native 0.88/0.89) does not implement it, so the JavaScript version of this file would fail too; Hermes has Intl.NumberFormat, Intl.DateTimeFormat and Intl.Collator (format, compare)`);
  }
  return fail(n, 'TSN081', `${what} is not supported yet`);
}

/** The type of an `Intl.NumberFormat` annotation; undefined if it is not an Intl one. */
function intlType(node: ts.TypeReferenceNode): Ty | undefined {
  const n = node.typeName;
  if (!ts.isQualifiedName(n) || !ts.isIdentifier(n.left) || n.left.text !== 'Intl') return undefined;
  const c = n.right.text;
  if (Object.hasOwn(CLASSES_INTL, c)) return `intl.${c as IntlClass}`;
  return noIntl(node, `Intl.${c}`);
}

export function isArr(t: Ty | undefined): t is ArrTy {
  return typeof t === 'object' && 'arr' in t;
}

export function isRec(t: Ty | undefined): t is RecTy {
  return typeof t === 'object' && 'rec' in t;
}

export function isList(t: Ty | undefined): t is ListTy {
  return typeof t === 'object' && 'list' in t;
}
export function isMap(t: Ty | undefined): t is MapTy {
  return typeof t === 'object' && 'map' in t;
}
export function isSet(t: Ty | undefined): t is SetTy {
  return typeof t === 'object' && 'set' in t;
}
export function isOpt(t: Ty | undefined): t is OptTy {
  return typeof t === 'object' && 'opt' in t;
}
export function isCls(t: Ty | undefined): t is ClsTy {
  return typeof t === 'object' && 'cls' in t;
}
export function isFn(t: Ty | undefined): t is FnTy {
  return typeof t === 'object' && 'fn' in t;
}
/** `t` contains a function value (in an optional, an Array, a Map, a Set or a record field). */
export function withFunction(t: Ty, seen: Set<RecTy> = new Set()): boolean {
  if (isFn(t)) return true;
  if (isOpt(t)) return withFunction(t.opt, seen);
  if (isList(t)) return withFunction(t.list, seen);
  if (isMap(t)) return withFunction(t.val, seen);
  if (isRec(t) && !seen.has(t)) return seen.add(t), t.fields.some((f) => withFunction(f.ty, seen));
  return false;
}
export function isTup(t: Ty | undefined): t is TupTy {
  return typeof t === 'object' && 'tup' in t;
}
export function isUni(t: Ty | undefined): t is UniTy {
  return typeof t === 'object' && 'uni' in t;
}
export function isLitTy(t: Ty | undefined): t is LitTy {
  return typeof t === 'object' && 'lit' in t;
}
export function isTable(t: Ty | undefined): t is TableTy {
  return typeof t === 'object' && 'table' in t;
}
export function isRow(t: Ty | undefined): t is RowTy {
  return typeof t === 'object' && 'row' in t;
}
export function isRows(t: Ty | undefined): t is RowsTy {
  return typeof t === 'object' && 'rows' in t;
}
/**
 * What the file being compiled imports from `xtrjs/store`, by local name (modules.ts `storeNames`, set for each file):
 * `Table`, `Row` and `Rows` in an annotation are those types only if they come from there.
 */
export const STORE_NAMES = { types: new Map<string, 'Store' | 'Table' | 'Row' | 'Rows' | 'Transient'>() };
/** The types of the `type Mode = 'a' | 'b'` and `type U = A | B` aliases of the file being compiled (filled in by unions.ts). */
export const ALIAS = { types: new Map<string, Ty>() };
/**
 * A shared value: a string (Arc) or a class instance (Rc). It is read with `.clone()` (another reference to the
 * same value, as in JS) instead of being moved or borrowed; it does not follow the single-owner rules of objects.
 */
export function shared(t: Ty | undefined): boolean {
  // An optional of an instance (Option<Rc<…>>) too: reading it clones the reference, like reading the instance.
  // A row (an Rc) too: reading it clones the reference, and the row never changes.
  return t === 'str' || t === 'date' || isIntl(t) || isCls(t) || isFn(t) || isRow(t) || (isOpt(t) && (isCls(t.opt) || t.opt === 'date' || isFn(t.opt) || isRow(t.opt)));
}

/**
 * The classes of the file being compiled, by name (filled in by classes.ts before the types are read): a class
 * name in an annotation is its ClsTy. `root`: the name of the Rust struct of its hierarchy; `subclass(a, b)`: `a`
 * is `b` or descends from it.
 */
export const CLASSES: { types: Map<string, ClsTy>; root: (c: string) => string; subclass: (a: string, b: string) => boolean } = {
  types: new Map(),
  root: (c) => c,
  subclass: (a, b) => a === b,
};
/**
 * A JS object (array, record, Map, Set), or an optional of one: in JS it is shared by reference, so it is not
 * copied or aliased.
 */
export function isObj(t: Ty | undefined): boolean {
  if (isOpt(t)) return isObj(t.opt);
  // A class instance is a reference (Rc): copying it is exact, there is no single owner. Same for a function and a row.
  if (isCls(t) || isFn(t) || isRow(t)) return false;
  return typeof t === 'object';
}
export function isScalar(t: Ty | undefined): t is 'i32' | 'f64' | 'bool' {
  return t === 'i32' || t === 'f64' || t === 'bool';
}
/**
 * An Array, Map, Set or record parameter the function changes (directly or by passing it to another that changes it): in Rust
 * it is received by reference (`&mut`), and in an exported function the bridge writes its final state back to the same JS object.
 */
export function byRef(t: Ty | undefined): t is ListTy | MapTy | SetTy | RecTy | UniTy {
  return (isList(t) || isMap(t) || isSet(t) || isRec(t) || isUni(t)) && t.mut === true;
}
/** The Rust type is Copy: scalars and records whose fields are all Copy (constant fields are not stored). */
export function isCopy(t: Ty): boolean {
  if (isScalar(t)) return true;
  if (isOpt(t)) return isCopy(t.opt);
  if (isRec(t)) return t.fields.every((f) => f.constVal !== undefined || isCopy(f.ty));
  if (isTup(t)) return t.tup.every(isCopy);
  if (isUni(t)) return t.vars.every(isCopy);
  return false;
}
/**
 * A value read whole without borrowing: Copy, or a string (TsnStr: cloning adds a reference) or an optional of
 * one. This is how Map or Set entries and Array elements are read.
 */
export function shares(t: Ty): boolean {
  // Strings (Arc) and instances (Rc): cloning is sharing, like the JS reference.
  return isCopy(t) || shared(t) || (isOpt(t) && (t.opt === 'str' || t.opt === 'date'));
}
/** Flat record (scalar fields only): the original kind, which crosses the C boundary by value. */
export function isFlatRec(t: Ty): t is RecTy {
  return isRec(t) && t.fields.every((f) => isScalar(f.ty) && f.constVal === undefined && f.boundary === undefined);
}

export class CompileError extends Error {
  diag: Diagnostic;
  constructor(diag: Diagnostic) {
    super(diag.message);
    this.diag = diag;
  }
}

export function diagAt(node: ts.Node, code: string, message: string): Diagnostic {
  const sf = node.getSourceFile();
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return { file: sf.fileName, line: line + 1, col: character + 1, code, message };
}

/**
 * TSN011 message for a typed array inside an Array, a Map or a record. In JS it is a reference to the same
 * buffer (which other views may share); natively it would be a copy: decided elsewhere (see docs/errors/TSN011.md).
 */
export function insideTyped(t: ArrTy, what: string): string {
  return `a typed array (${ARRAY_NAME[t.arr]}) cannot be ${what}: there JavaScript keeps a reference to the same buffer, which other views may share, while natively it would be a copy; use Array<${elemVal(t.arr)}> (copied like any array), or pass the typed array as its own parameter`;
}

/** TSN011 message for a tuple (`[K, V]`). */
export const TUPLE = 'tuples (`[K, V]`) are not a type of the language: use a record (`type Pair = { k: i32; v: f64 }`); a Map is built from pairs written in place, `new Map<K, V>([[k1, v1], [k2, v2]])`';

export function fail(node: ts.Node, code: string, message: string): never {
  throw new CompileError(diagAt(node, code, message));
}

export function tyEq(a: Ty, b: Ty): boolean {
  if (isArr(a) || isArr(b)) {
    return isArr(a) && isArr(b) && a.arr === b.arr;
  }
  if (isRec(a) || isRec(b)) return isRec(a) && isRec(b) && recRs(a) === recRs(b);
  if (isList(a) || isList(b)) return isList(a) && isList(b) && tyEq(a.list, b.list);
  if (isMap(a) || isMap(b)) return isMap(a) && isMap(b) && tyEq(a.map, b.map) && tyEq(a.val, b.val);
  if (isSet(a) || isSet(b)) return isSet(a) && isSet(b) && tyEq(a.set, b.set);
  if (isOpt(a) || isOpt(b)) return isOpt(a) && isOpt(b) && a.u === b.u && a.n === b.n && tyEq(a.opt, b.opt);
  if (isCls(a) || isCls(b)) return isCls(a) && isCls(b) && a.cls === b.cls;
  if (isFn(a) || isFn(b)) return isFn(a) && isFn(b) && a.fn.length === b.fn.length && a.fn.every((x, i) => tyEq(x, b.fn[i])) && tyEq(a.ret, b.ret);
  if (isTup(a) || isTup(b)) return isTup(a) && isTup(b) && a.tup.length === b.tup.length && a.tup.every((x, i) => tyEq(x, b.tup[i]));
  if (isUni(a) || isUni(b)) return isUni(a) && isUni(b) && a.rs === b.rs;
  if (isTable(a) || isTable(b)) return isTable(a) && isTable(b) && recRs(a.table) === recRs(b.table) && a.key === b.key;
  if (isRow(a) || isRow(b)) return isRow(a) && isRow(b) && recRs(a.row) === recRs(b.row);
  if (isLitTy(a) || isLitTy(b)) return isLitTy(a) && isLitTy(b) && a.lit === b.lit && a.vals.length === b.vals.length && a.vals.every((x, i) => Object.is(x, b.vals[i]));
  return a === b;
}

/** `src` fits where `a` is expected: the same type, or a subclass (the same Rust Rc: upcasting is free). */
export function assignable(src: Ty, a: Ty): boolean {
  if (isCls(src) && isCls(a)) return CLASSES.subclass(src.cls, a.cls);
  if (isOpt(src) && isOpt(a)) return src.u === a.u && src.n === a.n && assignable(src.opt, a.opt);
  return tyEq(src, a);
}

export function tyName(t: Ty): string {
  if (isRows(t) || (isList(t) && isRow(t.list))) return `Rows<${isRows(t) ? t.rows.rec : (t.list as RowTy).row.rec}>`;
  if (isOpt(t)) return `${tyName(t.opt)}${t.n ? ' | null' : ''}${t.u ? ' | undefined' : ''}`;
  if (isList(t)) return `Array<${tyName(t.list)}>`;
  if (isMap(t)) return `Map<${tyName(t.map)}, ${tyName(t.val)}>`;
  if (isSet(t)) return `Set<${tyName(t.set)}>`;
  if (isCls(t)) return t.cls;
  if (isFn(t)) return `(${t.fn.map((x, i) => `p${i}: ${tyName(x)}`).join(', ')}) => ${tyName(t.ret)}`;
  if (isTup(t)) return `[${t.tup.map(tyName).join(', ')}]`;
  if (isUni(t)) return t.uni;
  if (isTable(t)) return `Table<${t.table.rec}${t.key ? `, '${t.key}'` : ''}>`;
  if (isRow(t)) return `Row<${t.row.rec}>`;
  if (isRows(t)) return `Rows<${t.rows.rec}>`;
  if (isLitTy(t)) return t.vals.map((v) => (typeof v === 'string' ? JSON.stringify(v).replace(/^"|"$/g, "'") : String(v))).join(' | ');
  return isArr(t) ? ARRAY_NAME[t.arr] : isRec(t) ? t.rec : t === 'bool' ? 'boolean' : t === 'err' ? 'a caught error' : t === 'str' ? 'string' : t === 'date' ? 'Date' : isIntl(t) ? t.replace('intl.', 'Intl.') : t;
}

/**
 * JS error classes that can be thrown, with their code in the ABI (XtrError.code, cpp/xtr_abi.h). They are
 * Hermes's, except AggregateError (it needs an array of errors).
 */
export const ERROR_KIND: Record<string, number> = {
  Error: 2, EvalError: 3, RangeError: 4, ReferenceError: 5, SyntaxError: 6, TypeError: 7, URIError: 8,
};

/** The language's arrays are JS typed arrays: they are passed to native code without copying. */
export const ARRAY_NAME: Record<Elem, string> = {
  f64: 'Float64Array', i32: 'Int32Array', f32: 'Float32Array', i8: 'Int8Array', i16: 'Int16Array',
  u8: 'Uint8Array', u8c: 'Uint8ClampedArray', u16: 'Uint16Array', u32: 'Uint32Array',
};
export const ARRAY_ELEM: Record<string, Elem> = Object.fromEntries(Object.entries(ARRAY_NAME).map(([e, n]) => [n, e as Elem]));
export const ELEMS = Object.keys(ARRAY_NAME) as Elem[];
/** Rust type each element is stored in. */
export const ELEM_RUST: Record<Elem, string> = { f64: 'f64', i32: 'i32', f32: 'f32', i8: 'i8', i16: 'i16', u8: 'u8', u8c: 'u8', u16: 'u16', u32: 'u32' };
/** Bytes per element (BYTES_PER_ELEMENT). */
export const ELEM_BYTES: Record<Elem, number> = { f64: 8, i32: 4, f32: 4, i8: 1, i16: 2, u8: 1, u8c: 1, u16: 2, u32: 4 };
/** Code of each (read-only) typed array in the registry ABI (cpp/xtr_abi.h: XTR_F64_ARRAY…). */
export const ABI_ARRAY: Record<Elem, number> = { f64: 4, i32: 5, f32: 9, i8: 10, i16: 11, u8: 12, u8c: 13, u16: 14, u32: 15 };
/** Type of an element's value when read: a JS number that fits in i32, or an f64. */
export function elemVal(e: Elem): 'f64' | 'i32' {
  return e === 'f64' || e === 'f32' || e === 'u32' ? 'f64' : 'i32';
}

/** `undefined` or `null` as a type (members of a `T | undefined` union). */
export function nullability(node: ts.TypeNode): 'u' | 'n' | undefined {
  if (node.kind === ts.SyntaxKind.UndefinedKeyword) return 'u';
  if (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword) return 'n';
  return undefined;
}

/**
 * `T | undefined`, `T | null`, `T | null | undefined` (in any order): the optional type. Also (unions.ts): a
 * union of literals of the same type (`'a' | 'b'`, `1 | 2`), which is its base type, and a discriminated union of records
 * (`A | B`, with a literal field that tells them apart); any of them also with undefined/null.
 */
function union(node: ts.UnionTypeNode, records?: Map<string, RecTy>): Ty {
  const rest = node.types.filter((t) => nullability(t) === undefined);
  const u = node.types.some((t) => nullability(t) === 'u');
  const n = node.types.some((t) => nullability(t) === 'n');
  let t: Ty;
  if (rest.length === 1) {
    if (!u && !n) return tyOfAnnotation(rest[0], records);
    t = tyOfAnnotation(rest[0], records);
  } else t = noNulls(rest, node, records);
  return u || n ? optional(t, u, n, node) : t;
}

/** A union without undefined/null of two or more members: literals of the same base type, or discriminated records. */
function noNulls(parts: ts.TypeNode[], node: ts.UnionTypeNode, records?: Map<string, RecTy>): Ty {
  const tys = parts.map((p) => tyOfAnnotation(p, records));
  // Literals (or literal aliases) of the same base type: that type (`'a' | 'b'` is a string; `true | false`, boolean).
  if ((tys[0] === 'str' || tys[0] === 'f64' || tys[0] === 'bool') && tys.every((x) => x === tys[0])) return tys[0];
  if (tys.every(isRec)) return unionOf(tys as RecTy[], node);
  if (tys.every((x) => isRec(x) || isUni(x))) return unionOf(tys.flatMap((x) => (isUni(x) ? x.vars : [x as RecTy])), node);
  const primitives = tys.every((x) => isScalar(x) || x === 'str');
  return fail(node, 'TSN120', primitives
    ? `the union "${node.getText()}" mixes different types: natively a value has one type, so every operation would have to check which one it holds; use one type, a discriminated union of records (\`{ kind: 'n'; n: f64 } | { kind: 's'; s: string }\`), or T | undefined`
    : `unsupported union type "${node.getText()}": the unions are \`T | undefined\`, \`T | null\`, unions of literals of one type (\`'a' | 'b'\`, \`1 | 2\`) and discriminated unions of records (each with a literal field that tells them apart)`);
}

/** The value of a literal type (`'a'`, `1`, `-1`, `true`); undefined if it is not one. */
export function literalOf(node: ts.TypeNode): Lit | undefined {
  if (ts.isParenthesizedTypeNode(node)) return literalOf(node.type);
  // `E.A` as a type: the member's literal (enums.ts).
  if (ts.isTypeReferenceNode(node)) return valueOfType(node);
  if (!ts.isLiteralTypeNode(node)) return undefined;
  const l = node.literal;
  if (ts.isStringLiteral(l) || ts.isNoSubstitutionTemplateLiteral(l)) return l.text;
  if (ts.isNumericLiteral(l)) return Number(l.text);
  // `-0` as a type is the literal 0 for TypeScript (and `-0 === 0` in JS).
  if (ts.isPrefixUnaryExpression(l) && l.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(l.operand)) return 0 - Number(l.operand.text) || 0;
  if (l.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (l.kind === ts.SyntaxKind.FalseKeyword) return false;
  return undefined;
}

/** The base type of a literal: a string, a number (f64, the JS number) or a boolean. */
export function baseOf(l: Lit): 'str' | 'f64' | 'bool' {
  return typeof l === 'string' ? 'str' : typeof l === 'number' ? 'f64' : 'bool';
}

/** The discriminated unions of records, by the (sorted) list of their variants: `A | B` and `B | A` are the same. */
export const UNIONS = { byKey: new Map<string, UniTy>(), freshOnes: [] as UniTy[] };

/** The key of a union: the Rust names of its variants, sorted. */
export function unionKey(vars: RecTy[]): string {
  return vars.map(recRs).sort().join('|');
}

/**
 * The field that tells the variants apart: the first (in the first variant's order) that all of them have with a literal
 * type of the same base type and a different value in each. undefined if there is none.
 */
export function labelOf(vars: RecTy[]): string | undefined {
  for (const f of vars[0].fields) {
    if (f.constVal === undefined) continue;
    const vs = vars.map((r) => r.fields.find((x) => x.name === f.name)?.constVal);
    if (vs.some((v) => v === undefined || baseOf(v) !== baseOf(f.constVal!))) continue;
    if (new Set(vs).size === vs.length) return f.name;
  }
  return undefined;
}

/** The union of some records (`A | B` written in an annotation): the same for the same list of variants. */
export function unionOf(vars: RecTy[], at: ts.Node, name?: string, rs?: string): UniTy {
  const distinct = vars.filter((v, i) => vars.findIndex((w) => recRs(w) === recRs(v)) === i);
  const key = unionKey(distinct);
  const existing = UNIONS.byKey.get(key);
  if (existing) return existing;
  const tag = labelOf(distinct);
  if (tag === undefined) {
    return fail(at, 'TSN121', `the records of the union "${name ?? at.getText()}" need a field with a literal type that tells them apart (\`kind: 'a'\` in one, \`kind: 'b'\` in the other), present in all of them: natively the value is one of the records, and only such a field says which`);
  }
  const u: UniTy = { uni: name ?? distinct.map((v) => v.rec).join(' | '), rs: rs ?? `TsnU_${distinct.map(recRs).join('_')}`, tag, vars: distinct };
  UNIONS.byKey.set(key, u);
  UNIONS.freshOnes.push(u);
  return u;
}

/** A tuple `[A, B]` (`readonly [A, B]`, `[x: A, y: B]`): its elements, with the same rules as an Array's. */
function tuple(node: ts.TupleTypeNode, records: Map<string, RecTy> | undefined): TupTy {
  if (node.elements.length === 0) fail(node, 'TSN122', 'an empty tuple `[]` is not supported: use an Array');
  return {
    tup: node.elements.map((e) => {
      const t = ts.isNamedTupleMember(e) ? e : undefined;
      if (ts.isOptionalTypeNode(e) || ts.isRestTypeNode(e) || t?.questionToken || t?.dotDotDotToken) {
        return fail(e, 'TSN122', `optional and rest elements of a tuple (\`${e.getText()}\`) are not supported yet: a tuple has a fixed length natively; use \`T | undefined\` for the element, or an Array`);
      }
      return element(t ? t.type : e, records, 'a tuple element');
    }),
  };
}

/** The optional of `t` (if `t` already is one, it merges both nullabilities). */
export function optional(t: Ty, u: boolean, n: boolean, at: ts.Node): OptTy {
  if (isOpt(t)) return { opt: t.opt, u: u || t.u, n: n || t.n };
  if (t === 'void' || t === 'err') fail(at, 'TSN011', `${t === 'void' ? 'void' : 'an error'} cannot be optional`);
  if (isIntl(t)) fail(at, 'TSN081', `${tyName(t)} | ${n ? 'null' : 'undefined'} is not supported yet: create the Intl object where it is used`);
  if (isArr(t)) fail(at, 'TSN099', `${tyName(t)} | ${n ? 'null' : 'undefined'} is not supported yet: typed arrays cannot be optional (use an empty array, or an Array<${elemVal(t.arr)}> | undefined)`);
  return { opt: t, u, n };
}

export function tyOfAnnotation(node: ts.TypeNode, records?: Map<string, RecTy>): Ty {
  if (ts.isUnionTypeNode(node)) return union(node, records);
  if (nullability(node)) return fail(node, 'TSN011', `"${node.getText()}" alone is not a type of the language: write \`T | ${node.getText()}\``);
  if (node.kind === ts.SyntaxKind.BooleanKeyword) return 'bool';
  // `number` is an f64: always the JavaScript result. Internally the compiler uses integers only where it proves they
  // give the same bits (bounded counters, see `integerLoop` in emit.ts).
  if (node.kind === ts.SyntaxKind.NumberKeyword) return 'f64';
  if (node.kind === ts.SyntaxKind.VoidKeyword) return 'void';
  if (node.kind === ts.SyntaxKind.StringKeyword) return 'str';
  if (ts.isParenthesizedTypeNode(node)) return tyOfAnnotation(node.type, records);
  if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword && (ts.isArrayTypeNode(node.type) || ts.isTupleTypeNode(node.type))) return tyOfAnnotation(node.type, records);
  {
    // `'bus'`, `1`, `true` as a type: its base type (TypeScript checks the value; the bridge, on entry).
    const l = literalOf(node);
    if (l !== undefined) {
      if (typeof l === 'string' && /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(l)) fail(node, 'TSN120', 'a string literal type with a lone surrogate is not supported');
      if (typeof l === 'string' && l.includes('\0')) fail(node, 'TSN120', 'a string literal type with a NUL character (`\\0`) is not supported: the bridge names the literals as C strings');
      return baseOf(l);
    }
  }
  if (ts.isArrayTypeNode(node)) return list(node.elementType, records);
  if (ts.isTypeReferenceNode(node) && ts.isQualifiedName(node.typeName)) {
    const i = intlType(node);
    if (i) return i;
  }
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const n = node.typeName.text;
    if (n === 'i32' || n === 'f64') return n;
    const fromStore = STORE_NAMES.types.get(n);
    if (fromStore === 'Table' || fromStore === 'Row' || fromStore === 'Rows') return storeType(node, fromStore, records);
    // `Transient<T>` is T: a field of a store that `persist` does not save (store.ts checks where it is, TSN155).
    if (fromStore === 'Transient') return node.typeArguments?.length === 1 ? tyOfAnnotation(node.typeArguments[0], records) : fail(node, 'TSN011', `unsupported type "${node.getText()}"`);
    if (n === 'Date' && !node.typeArguments && !records?.has(n) && !CLASSES.types.has(n)) return 'date';
    const ta = node.typeArguments ?? [];
    if ((n === 'Array' || n === 'ReadonlyArray') && ta.length === 1) return list(ta[0], records);
    if ((n === 'Map' || n === 'ReadonlyMap') && ta.length === 2) return { map: key(ta[0], records), val: element(ta[1], records, 'a Map value') };
    if ((n === 'Set' || n === 'ReadonlySet') && ta.length === 1) return { set: key(ta[0], records) };
    if (n in ARRAY_ELEM && !node.typeArguments) return { arr: ARRAY_ELEM[n] };
    // An object as a dictionary: JS orders its keys with the index-like ones ("2", "10") first, in ascending order,
    // then the rest in insertion order, and "__proto__" is not just another key. Map has none of that.
    if (n === 'Record' && ta.length === 2 && !records?.has(n)) {
      return fail(node, 'TSN011', `${node.getText()} is not supported: use Map<${ta[0].getText()}, ${ta[1].getText()}> (an object used as a dictionary puts integer-like keys such as "10" first, in ascending order, and treats "__proto__" specially; a Map keeps every key in insertion order)`);
    }
    const r = records?.get(n);
    if (r && !node.typeArguments) return r;
    const c = CLASSES.types.get(n);
    if (c && !node.typeArguments) return c;
    const a = ALIAS.types.get(n);
    if (a && !node.typeArguments) return a;
    // An enum: its inner type, f64 or string (enums.ts).
    const enumTy = node.typeArguments ? undefined : enumType(node);
    if (enumTy) return enumTy;
  }
  if (ts.isFunctionTypeNode(node)) return functionType(node, records);
  if (ts.isTypeLiteralNode(node)) {
    return fail(node, 'TSN011', `inline object types are not supported: declare the record at the top level (\`type Name = { … }\`) and use its name`);
  }
  if (ts.isTupleTypeNode(node)) return tuple(node, records);
  return fail(node, 'TSN011', `unsupported type "${node.getText()}"`);
}

/**
 * `Table<T>`, `Table<T, 'k'>`, `Row<T>`, `Rows<T>` of `xtrjs/store`. Where they may appear (a table only as a #private
 * field of a store, rows not inside other values) is checked with the checker (store.ts, TSN152 and TSN154).
 */
function storeType(node: ts.TypeReferenceNode, kind: 'Table' | 'Row' | 'Rows', records: Map<string, RecTy> | undefined): Ty {
  const ta = node.typeArguments ?? [];
  if (ta.length < 1 || ta.length > (kind === 'Table' ? 2 : 1)) return fail(node, 'TSN011', `unsupported type "${node.getText()}"`);
  const rec = rowRecord(ta[0], records);
  if (kind === 'Row') return { row: rec };
  if (kind === 'Rows') return rowsOf(rec);
  if (ta.length === 1) return { table: rec, key: '', keyTy: 'i32' };
  const k = literalOf(ta[1]);
  if (typeof k !== 'string') return fail(ta[1], 'TSN152', `the key of a table is the name of a field, as a string literal (\`Table<${rec.rec}, 'id'>\`), not "${ta[1].getText()}"`);
  return tableOf(rec, k, ta[1]);
}

/**
 * The row type of a table (TSN153): a record whose fields are flat, so that a row can be frozen, patched field by field
 * and stored as it is: numbers, booleans, strings, enums and literal types, or optionals of them.
 */
export function rowRecord(node: ts.TypeNode, records: Map<string, RecTy> | undefined): RecTy {
  const t = tyOfAnnotation(node, records);
  if (!isRec(t)) return fail(node, 'TSN153', `the rows of a table are records (\`type Coin = { id: i32; name: string; price: f64 }\`), not ${tyName(t)}`);
  for (const f of t.fields) {
    // In JavaScript `o.__proto__ = v` sets the prototype of the row instead of a field.
    if (f.name === '__proto__') fail(node, 'TSN153', `the row type "${t.rec}" has a field named "__proto__": in JavaScript, writing it changes the prototype of the row instead of setting a field; rename it`);
    const inner = isOpt(f.ty) ? f.ty.opt : f.ty;
    if (f.constVal === undefined && !isScalar(inner) && inner !== 'str') {
      fail(node, 'TSN153', `the field "${f.name}" of the row type "${t.rec}" is ${tyName(f.ty)}: the fields of a table's rows are numbers, booleans, strings, enums and literal types, or optionals of them, for now (a row is frozen and patched field by field); keep the other values in their own field or table, and their key in the row`);
    }
  }
  return t;
}

/** The table of rows `rec` by the field named `key` (TSN152 if it is not a required i32 or string field). */
export function tableOf(rec: RecTy, key: string, at: ts.Node): TableTy {
  const f = rec.fields.find((x) => x.name === key);
  if (!f) return fail(at, 'TSN152', `"${key}" is not a field of "${rec.rec}": the key of a table names one of the fields of its rows`);
  if (f.constVal !== undefined || (f.ty !== 'i32' && f.ty !== 'str')) {
    return fail(at, 'TSN152', `the key "${key}" of a table of "${rec.rec}" is ${f.constVal !== undefined ? 'a constant' : tyName(f.ty)}: a key is a required field of type i32 or string${f.ty === 'f64' ? ' (`number` is an f64: declare the field `i32`)' : ''}`);
  }
  return { table: rec, key, keyTy: f.ty };
}

/** `(a: f64, b: P) => R`: a function value (closures.ts). Named, typed parameters, no optionals or rest. */
function functionType(node: ts.FunctionTypeNode, records: Map<string, RecTy> | undefined): FnTy {
  if (node.typeParameters) fail(node, 'TSN118', 'generic function types are not supported yet');
  const fn = node.parameters.map((p) => {
    if (p.dotDotDotToken || p.questionToken || p.initializer) fail(p, 'TSN118', 'a parameter of a function type is a plain name with a type (no `?`, default value or rest) for now');
    if (!p.type) return fail(p, 'TSN012', 'a parameter of a function type needs a type annotation');
    const t = tyOfAnnotation(p.type, records);
    if (t === 'void') fail(p.type, 'TSN011', 'a parameter cannot be void');
    return t;
  });
  return { fn, ret: tyOfAnnotation(node.type, records) };
}

/** Element type of an Array: scalars, strings, records and other Arrays (typed arrays, Map and Set not yet). */
function element(node: ts.TypeNode, records: Map<string, RecTy> | undefined, what: string): Ty {
  const t = tyOfAnnotation(node, records);
  if (t === 'void') fail(node, 'TSN011', `void cannot be ${what}: use numbers, booleans, records or arrays`);
  if (isIntl(t)) fail(node, 'TSN081', `${tyName(t)} cannot be ${what} yet: keep the Intl object in a local, a parameter or a class field`);
  if (isArr(t)) fail(node, 'TSN011', insideTyped(t, what));
  if (isFn(t) || (isOpt(t) && isFn(t.opt))) fail(node, 'TSN118', `a function cannot be ${what} yet: put it in a record (\`type Handler = { f: ${tyName(isFn(t) ? t : (t as OptTy).opt)} }\`) and keep records in the array`);
  if (isMap(t) || isSet(t) || isArr(t) || (isOpt(t) && (isMap(t.opt) || isSet(t.opt) || isArr(t.opt)))) fail(node, 'TSN099', `${tyName(t)} cannot be ${what} yet: use numbers, booleans, records or arrays`);
  return t;
}
/** `new Map<K, V>()`, `new Set<T>()`: the type of their type arguments. */
export function mapOf(k: ts.TypeNode, v: ts.TypeNode, records?: Map<string, RecTy>): MapTy {
  return { map: key(k, records), val: element(v, records, 'a Map value') };
}
export function setOf(k: ts.TypeNode, records?: Map<string, RecTy>): SetTy {
  return { set: key(k, records) };
}
function list(node: ts.TypeNode, records: Map<string, RecTy> | undefined): ListTy {
  return { list: element(node, records, 'an array element') };
}
/** Map keys and Set elements: i32, f64, boolean or string (objects are compared by identity in JS). */
function key(node: ts.TypeNode, records: Map<string, RecTy> | undefined): Ty {
  const t = tyOfAnnotation(node, records);
  if (isOpt(t)) fail(node, 'TSN011', `Map keys and Set elements cannot be undefined or null (not ${tyName(t)})`);
  if (!isScalar(t) && t !== 'str') {
    fail(node, 'TSN011', `Map keys and Set elements are numbers, booleans or strings, not ${tyName(t)}: JavaScript compares objects by identity, native code would compare values`);
  }
  return t;
}

export function rustTy(t: Ty): string {
  if (isOpt(t)) return t.u && t.n ? `TsnNu<${rustTy(t.opt)}>` : `Option<${rustTy(t.opt)}>`;
  if (isList(t)) return `Vec<${rustTy(t.list)}>`;
  if (isMap(t)) return `TsnMap<${rustTy(t.map)}, ${rustTy(t.val)}>`;
  if (isSet(t)) return `TsnSet<${rustTy(t.set)}>`;
  if (isArr(t)) return `Vec<${ELEM_RUST[t.arr]}>`;
  if (isRec(t)) return recRs(t);
  if (isCls(t)) return `::std::rc::Rc<${CLASSES.root(t.cls)}>`;
  if (isFn(t)) return `TsnFn<dyn Fn(${t.fn.map(rustParamTy).join(', ')})${t.ret === 'void' ? '' : ` -> ${rustTy(t.ret)}`}>`;
  if (isTup(t)) return `(${t.tup.map((x) => `${rustTy(x)},`).join(' ')})`;
  if (isUni(t)) return t.rs;
  if (isTable(t)) return `TsnTable<${rustTy(t.keyTy)}, ${recRs(t.table)}>`;
  if (isRow(t)) return `TsnRow<${recRs(t.row)}>`;
  if (isRows(t)) return `Vec<TsnRow<${recRs(t.rows)}>>`;
  if (isLitTy(t)) return rustTy(t.lit);
  return t === 'void' ? '()' : t === 'bool' ? 'bool' : t === 'err' ? 'TsnErr' : t === 'str' ? 'TsnStr' : t === 'date' ? 'TsnDate' : isIntl(t) ? 'TsnIntl' : t;
}

/**
 * Parameters: typed arrays are slices; Arrays, Maps, Sets and non-Copy records, read-only borrows; those
 * the function changes (`byRef`), `&mut` borrows (a Copy record too).
 */
export function rustParamTy(t: Ty): string {
  if (byRef(t)) return `&mut ${rustTy(t)}`;
  if (isArr(t)) return `&${t.mut ? 'mut ' : ''}[${ELEM_RUST[t.arr]}]`;
  // An optional of a non-Copy object: borrowed like the object (Option<&T>, TsnNu<&T>), not a copy.
  if (isOpt(t) && !isCopy(t.opt) && !shared(t.opt)) return t.u && t.n ? `TsnNu<&${rustTy(t.opt)}>` : `Option<&${rustTy(t.opt)}>`;
  if (isList(t)) return `&[${rustTy(t.list)}]`;
  if (isObj(t) && !isCopy(t)) return `&${rustTy(t)}`;
  // An instance is received borrowed (`&Rc<…>`): the caller keeps its reference and the function does not touch the count.
  if (isCls(t)) return `&${rustTy(t)}`;
  return rustTy(t);
}
