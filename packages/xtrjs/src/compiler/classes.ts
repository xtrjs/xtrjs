// Classes: `class C { … }` in the file, with fields, a constructor, methods, accessors, static members and
// `extends` between classes of the file. See docs/language.md#classes.
//
// Design (each decision, with its cost if it turned out wrong, in the documentation):
// - An instance is a reference, as in JS: `Rc<Root>`. Copying it shares the object; a change through any name is
//   seen through all of them (no single-owner rules). `===` compares identity (`Rc::ptr_eq`).
// - A hierarchy (a class without `extends` and its descendants) is a single Rust struct with all the fields of all
//   its classes and a `tsn_tag` tag holding the instance's class: upcasting is free, `instanceof` compares the
//   tag, and a method that some subclass overrides is dispatched with a `match` on it.
// - Each field lives in a cell (`Cell` if it is Copy, `RefCell` otherwise) and is only touched through the generated
//   accessors (`tsn_get_*`/`tsn_set_*`), which never call user code: no RefCell borrow stays alive while other
//   code runs, so there are no borrow panics and the evaluation order is JS's.
// - A hierarchy that can form cycles (a field whose type reaches the hierarchy itself) registers its instances:
//   when the exported call that created them ends (no instance leaves a call), their reference fields are
//   cleared, which breaks the cycles Rc does not free; and its Drop releases long chains without recursion.
import { GENERIC } from './subset.ts';
import ts from 'typescript';
import { callValue } from './closures.ts';
import { addCall } from './recursion.ts';
import { CLASSES, type ClsTy, CompileError, ERROR_KIND, isIntl, fail, isArr, isCls, isFn, isCopy, isList, isMap, isOpt, isRec, isSet, isTable, isTup, isUni, literalOf, optional as tyOptional, recRs, rowRecord, rustParamTy, rustTy, STORE_NAMES, type RecTy, type TableTy, tableOf, type Ty, tyEq, tyName, tyOfAnnotation } from './types.ts';
import { useTable } from './table-runtime.ts';
import type { Diagnostic } from './diagnostics.ts';
import { checker, type Ex, type FnEmitter, ident, type Param, type Sig } from './emit.ts';
import { optSome, optIs, optNone, optPattern } from './optional.ts';
import { isStoreBase } from './store.ts';

const K = ts.SyntaxKind;

export type Field = {
  /** The name in TS (`x`, or `#x` if it is JS-private). */
  key: string;
  /** The Rust struct field. */
  rust: string;
  ty: Ty;
  init?: ts.Expression;
  decl: ts.Node;
  cls: Class;
  /** Declared `Transient<T>` (of `xtrjs/store`): a field of a store that `persist` does not save (shape.ts). */
  transient?: true;
};

export type Method = {
  key: string;
  typ: 'm' | 'get' | 'set' | 'static';
  decl: ts.MethodDeclaration | ts.AccessorDeclaration;
  sig: Sig;
  /** The Rust function (without `this` if static). */
  rust: string;
  cls: Class;
  isAbstract: boolean;
};

export type Class = {
  name: string;
  decl: ts.ClassDeclaration;
  parentName?: string;
  parent?: Class;
  root: Class;
  children: Class[];
  tag: number;
  isAbstract: boolean;
  /** A custom error class (`extends Error`, or extends another one that does): see errors below. */
  error?: { base: string };
  /**
   * `extends Store` (the one of `xtrjs/store`, store.ts): natively an ordinary class without a parent, whose `super()`
   * makes no code; JavaScript keeps the `extends` (it is what notifies).
   */
  isStore: boolean;
  fields: Field[];
  methods: Method[];
  constants: Map<string, Ex>;
  ctor?: ts.ConstructorDeclaration;
  init: Sig;
  updated: Sig;
  rustInit: string;
  rustNew: string;
  // Only on the root of a hierarchy:
  all: Class[];
  /** Fields of the whole hierarchy by key (a public field redeclared in a subclass is the same one). */
  store: Map<string, Field>;
  cyclic: boolean;
};

/** State of a constructor while it is emitted: which fields already have a value and whether `this` may escape yet. */
export type CtorState = { cls: Class; assigned: Set<string>; beforeSuper: boolean; error?: boolean };

/** The Rust names the generated code uses: they cannot be class names. */
const PRELUDE_RUST = new Set(['TsnErr', 'TsnErrKind', 'Vec', 'Box', 'String', 'Option', 'Result', 'Some', 'None', 'Ok', 'Err', 'Copy', 'Clone', 'Debug', 'PartialEq', 'Default', 'Send', 'Sync', 'Sized', 'Drop', 'Fn', 'FnMut', 'FnOnce', 'Iterator', 'IntoIterator', 'ToString', 'Into', 'From', 'Rc', 'Cell', 'RefCell', 'Weak', 'Any']);

const ERRORS = Object.keys(ERROR_KIND);

/** The reason for TSN064 (module state), at the end of each message. */
const STATE = 'is module state: JavaScript keeps it in the module (which the app can also read) and native code would keep a second copy, in Rust, that the app never sees; a module with a different hash, Debug and Release run on different copies, and async calls run on other threads. Keep the state in an instance (or a local) and pass it';

const unparen = (e: ts.Expression): ts.Expression => {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
};

const hasMod = (n: ts.Node, k: ts.SyntaxKind) => (ts.canHaveModifiers(n) ? (ts.getModifiers(n) ?? []).some((m) => m.kind === k) : false);

function memberName(n: ts.PropertyName | ts.PrivateIdentifier, at: ts.Node): string {
  if (ts.isIdentifier(n)) return n.text;
  if (ts.isPrivateIdentifier(n)) return n.text; // includes the '#'
  return fail(at, 'TSN061', 'class members are named with an identifier or a #private name (no computed or quoted names)');
}

/** The classes of a file, by name. Filled in two steps: `prepareClasses` and `classMembers`. */
export type Classes = Map<string, Class>;

/**
 * Step 1 (before the records): names, inheritance, tags. Leaves in CLASSES the types of the classes that are not
 * errors, so annotations can find them. `seen`: type names already used in other files.
 */
export function prepareClasses(sf: ts.SourceFile, diags: Diagnostic[], seen: Map<string, string>): Classes {
  const classes: Classes = new Map();
  CLASSES.types = new Map();
  const types = new Set(sf.statements.filter(ts.isTypeAliasDeclaration).map((s) => s.name.text));
  for (const s of sf.statements) {
    if (!ts.isClassDeclaration(s)) continue;
    try {
      if (!s.name) fail(s, 'TSN044', 'a class needs a name (`export default class` is not supported)');
      const name = s.name.text;
      if (hasMod(s, K.DefaultKeyword)) fail(s, 'TSN044', 'exports are named: write `export class Name`');
      if (hasMod(s, K.DeclareKeyword)) fail(s, 'TSN006', '`declare class` is not supported');
      if (s.typeParameters) fail(s.typeParameters[0], 'TSN006', GENERIC);
      if (ts.getDecorators(s)?.length) fail(s, 'TSN006', 'decorators are not supported');
      if (PRELUDE_RUST.has(name)) fail(s.name, 'TSN006', `"${name}" cannot be a class name: it is a Rust type that the generated code uses`);
      if (classes.has(name) || types.has(name)) fail(s.name, 'TSN006', `"${name}" is already declared in this file`);
      const other = seen.get(name);
      if (other) fail(s.name, 'TSN006', `the type "${name}" is already declared in ${other}: class and record names are shared by all the *.xtr.ts files`);
      let parentName: string | undefined;
      let isStore = false;
      for (const h of s.heritageClauses ?? []) {
        if (h.token !== K.ExtendsKeyword) continue; // `implements`: types only (TypeScript checks the shape)
        const t = h.types[0];
        if (isStoreBase(checker()!, t.expression)) {
          isStore = true;
          continue;
        }
        if (!ts.isIdentifier(t.expression) || t.typeArguments) fail(t, 'TSN006', '`extends` names a class of this file or an error class (`Error`, `RangeError`…)');
        parentName = t.expression.text;
      }
      const c: Class = {
        name, decl: s, parentName, isStore, root: undefined as unknown as Class, children: [], tag: 0, isAbstract: hasMod(s, K.AbstractKeyword),
        fields: [], methods: [], constants: new Map(), init: { params: [], ret: 'void' }, updated: { params: [], ret: 'void' },
        rustInit: `tsn_k_${name}__init`, rustNew: `tsn_k_${name}__new`, all: [], store: new Map(), cyclic: false,
      };
      classes.set(name, c);
      seen.set(name, sf.fileName);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
  // Inheritance: the parent is a class of the file or a JS error class (that the file does not redefine).
  for (const c of [...classes.values()]) {
    try {
      if (c.parentName === undefined) continue;
      const p = classes.get(c.parentName);
      if (p) {
        c.parent = p;
        p.children.push(c);
      } else if (ERRORS.includes(c.parentName)) {
        c.error = { base: c.parentName };
      } else {
        fail(c.decl.heritageClauses!.find((h) => h.token === K.ExtendsKeyword)!.types[0], 'TSN006', `"${c.parentName}" is not a class of this file: a class extends another class declared in the same *.xtr.ts file, or an error class (Error, RangeError, TypeError…)`);
      }
    } catch (e) {
      if (e instanceof CompileError) {
        diags.push(e.diag);
        classes.delete(c.name);
      } else throw e;
    }
  }
  // Roots, inheritance cycles and inherited error classes.
  for (const c of classes.values()) {
    const seenClasses = new Set<Class>();
    let r = c;
    while (r.parent && !seenClasses.has(r)) {
      seenClasses.add(r);
      r = r.parent;
    }
    c.root = r;
  }
  for (const c of classes.values()) {
    if (c.root.error) c.error = { base: c.root.error.base };
  }
  for (const r of classes.values()) {
    if (r.root !== r) continue;
    const order: Class[] = [];
    const visit = (c: Class) => {
      c.tag = order.length;
      order.push(c);
      c.children.forEach(visit);
    };
    visit(r);
    r.all = order;
  }
  for (const c of classes.values()) if (!c.error) CLASSES.types.set(c.name, { cls: c.name });
  CLASSES.root = (n) => classes.get(n)?.root.name ?? n;
  CLASSES.subclass = (a, b) => {
    for (let c = classes.get(a); c; c = c.parent) if (c.name === b) return true;
    return false;
  };
  return classes;
}

/** `a` is `b` or descends from it. */
export function descend(a: Class, b: Class): boolean {
  for (let c: Class | undefined = a; c; c = c.parent) if (c === b) return true;
  return false;
}

/** The classes of the hierarchy that are `c` or descend from it. */
export function subtree(c: Class): Class[] {
  return c.root.all.filter((k) => descend(k, c));
}

/** Types allowed in a class field: numbers, booleans, strings, Date, instances, collections and their optionals. */
function typeOfField(t: Ty, at: ts.Node, error: boolean): Ty {
  const inside = isOpt(t) ? t.opt : t;
  // A table: where it may be (a #private field of a store) is checked by store.ts (TSN152).
  const collection = isList(inside) || isMap(inside) || isSet(inside) || isRec(inside) || isArr(inside) || isTup(inside) || isUni(inside) || isTable(inside);
  const ok = inside === 'f64' || inside === 'i32' || inside === 'bool' || inside === 'str' || (!error && (isCls(inside) || inside === 'date' || isIntl(inside) || isFn(inside) || collection));
  if (!ok) {
    return fail(at, 'TSN061', error
      ? `a field of an error class is a number, a boolean or a string (or an optional of one), not ${tyName(t)}: the error crosses to JavaScript by running its constructor again there`
      : `a class field of type ${tyName(t)} is not supported: fields are numbers, booleans, strings, Dates, instances of classes, functions, arrays, maps, sets, records, tuples and unions of records, or optionals of the scalars, Dates, instances and functions`);
  }
  if (collection && isOpt(t)) {
    const empty = isRec(inside) || isUni(inside) ? 'a record with default values' : isTup(inside) ? 'a tuple with default values' : isList(inside) ? '`[]`' : isMap(inside) ? '`new Map()`' : '`new Set()`';
    return fail(at, 'TSN061', `an optional field that holds ${isRec(inside) ? 'a record' : isUni(inside) ? 'a union of records' : isTup(inside) ? 'a tuple' : 'an array, a map or a set'} (${tyName(t)}) is not supported yet: natively an object inside an optional cannot be changed in place yet (not even in a local, \`x!.push(v)\` is TSN099), and TypeScript keeps \`this.f\` narrowed across calls that may set it back to undefined, so each use would need its own check; give it an empty value (${empty}) and, if "absent" and "empty" must differ, a boolean field next to it`);
  }
  return t;
}

/** The class types inside a type (elements, Map values, optionals). */
export function classesIn(t: Ty, out: Set<string> = new Set()): Set<string> {
  if (isCls(t)) out.add(t.cls);
  else if (isOpt(t)) classesIn(t.opt, out);
  else if (isList(t)) classesIn(t.list, out);
  else if (isMap(t)) classesIn(t.val, out);
  else if (isSet(t)) classesIn(t.set, out);
  return out;
}

/** A field holding a collection (Array, Map, Set or record): it lives in a RefCell and is borrowed (fields.ts). */
export function isCollectionField(t: Ty): boolean {
  return isList(t) || isMap(t) || isSet(t) || isRec(t) || isArr(t) || isTup(t) || isUni(t) || isTable(t);
}

/** `new Table…(…)` with the `Table` of `xtrjs/store` (also renamed). */
export function isNewTable(e: ts.Expression | undefined): e is ts.NewExpression {
  return !!e && ts.isNewExpression(e) && ts.isIdentifier(e.expression) && STORE_NAMES.types.get(e.expression.text) === 'Table';
}

/**
 * The type of a table field: from its annotation (`Table<Coin, 'id'>`), from its `new Table<Coin>('id')`, or both (they
 * must agree). The key is the string literal given to `new` (TSN152 otherwise); without a `new` in the declaration
 * store.ts reports TSN152 and the key stays empty.
 */
function tableField(m: ts.PropertyDeclaration, records: Map<string, RecTy>): TableTy {
  const ann = m.type ? tyOfAnnotation(m.type, records) : undefined;
  if (ann !== undefined && !isTable(ann)) return fail(m.type!, 'TSN152', `a \`new Table\` is kept in a field of type Table, not ${tyName(ann)}`);
  const ini = m.initializer && unparen(m.initializer);
  if (!isNewTable(ini)) return ann!;
  const ta = ini.typeArguments ?? [];
  const rec = ta.length ? rowRecord(ta[0], records) : ann?.table;
  if (!rec) return fail(ini, 'TSN012', `the field "${memberName(m.name, m)}" needs the type of its rows: \`new Table<Coin>('id')\``);
  if (ann && ta.length && recRs(ann.table) !== recRs(rec)) fail(ta[0], 'TSN013', `the field is ${tyName(ann)} and its \`new Table\` has rows of type ${rec.rec}`);
  const a = ini.arguments?.[0];
  const arg = a && unparen(a);
  if (!arg || ini.arguments!.length !== 1 || !(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
    return fail(arg ?? ini, 'TSN152', `the key of a table is the name of one of its fields, written as a string literal: \`new Table<${rec.rec}>('id')\``);
  }
  const typed = ta.length > 1 ? literalOf(ta[1]) : undefined;
  if (ta.length > 1 && typed !== arg.text) fail(ta[1], 'TSN152', `the key in the type (${ta[1].getText()}) is not the key given to \`new Table\` ('${arg.text}')`);
  if (ann && ann.key && ann.key !== arg.text) fail(arg, 'TSN152', `the field's type has the key '${ann.key}' and its \`new Table\` the key '${arg.text}'`);
  return tableOf(rec, arg.text, arg);
}

/** The parameters of a signature (like a function's: optional, with default values). */
function parameters(ps: readonly ts.ParameterDeclaration[], records: Map<string, RecTy>): Param[] {
  return ps.map((p): Param => {
    if (p.dotDotDotToken) fail(p, 'TSN099', 'rest parameters in methods and constructors are not supported yet (functions have them): take an array parameter (`xs: T[]`) and pass `[a, b, ...c]`');
    if (!ts.isIdentifier(p.name)) fail(p, 'TSN099', 'parameter not supported (no destructuring in methods and constructors)');
    if (ts.getModifiers(p)?.length) fail(p, 'TSN061', 'parameter properties (`constructor(public x: f64)`) are not supported: declare the field and assign it in the constructor');
    const name = (p.name as ts.Identifier).text;
    const lit = p.initializer && unparen(p.initializer);
    const fromLiteral: Ty | undefined = !lit ? undefined : ts.isNumericLiteral(lit) || (ts.isPrefixUnaryExpression(lit) && ts.isNumericLiteral(lit.operand)) ? 'f64' : lit.kind === K.TrueKeyword || lit.kind === K.FalseKeyword ? 'bool' : ts.isStringLiteral(lit) ? 'str' : undefined;
    if (!p.type && !fromLiteral) fail(p, 'TSN012', `the parameter "${name}" needs a type annotation`);
    let ty = p.type ? tyOfAnnotation(p.type, records) : fromLiteral!;
    if (p.questionToken) ty = tyOptional(ty, true, false, p);
    if (!p.initializer) return { name: name, ty };
    return { name: name, ty: tyOptional(ty, true, false, p), def: p.initializer, inside: ty };
  });
}

/** The value of a static constant (`static readonly K = 1`): a number, boolean or string literal. */
function constant(d: ts.PropertyDeclaration, records: Map<string, RecTy>): Ex {
  const ini = d.initializer && unparen(d.initializer);
  const ann = d.type ? tyOfAnnotation(d.type, records) : undefined;
  if (ini && (ts.isNumericLiteral(ini) || (ts.isPrefixUnaryExpression(ini) && ini.operator === K.MinusToken && ts.isNumericLiteral(ini.operand)))) {
    const neg = ts.isPrefixUnaryExpression(ini);
    const lit = neg ? (ini.operand as ts.NumericLiteral) : (ini as ts.NumericLiteral);
    const v = Number(lit.text.replace(/_/g, '')) * (neg ? -1 : 1);
    const t = ann ?? 'f64';
    if (t === 'i32') {
      if (!Number.isInteger(v) || v < -2147483648 || v > 2147483647) fail(ini, 'TSN014', `the literal ${v} does not fit in i32`);
      return { code: `${v}_i32`, ty: 'i32' };
    }
    if (t !== 'f64') fail(ini, 'TSN013', `expected ${tyName(t)} but got a number`);
    const s = lit.text.replace(/_/g, '');
    return { code: neg ? `(-${s}_f64)` : `${s}_f64`, ty: 'f64' };
  }
  if (ini && (ini.kind === K.TrueKeyword || ini.kind === K.FalseKeyword)) return { code: ini.kind === K.TrueKeyword ? 'true' : 'false', ty: 'bool' };
  if (ini && ts.isStringLiteral(ini)) return { code: `TsnStr::from_slice(&[${[...ini.text].flatMap((ch) => [...Array(ch.length).keys()].map((i) => ch.charCodeAt(i))).map((u) => `${u}_u16`).join(', ')}])`, ty: 'str' };
  // An object (instance, array, Map…) can be changed even if the field is readonly: it is module state.
  const t = ann ?? (ini ? checker()?.getTypeAtLocation(ini) : undefined);
  const scalar = ann ? ann === 'f64' || ann === 'i32' || ann === 'bool' || ann === 'str' : !!t && !!((t as ts.Type).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.StringLike));
  if (!scalar) return fail(d, 'TSN064', `a static field that holds an object ${STATE}`);
  return fail(d, 'TSN061', 'a static constant is `static readonly NAME = <a number, boolean or string literal>` for now (constant expressions are pending)');
}

/**
 * Step 2 (after the records): fields, constructor, methods and accessors of each class, and their signatures. Error
 * classes are validated here too (their members are emitted by `errors`).
 */
export function classMembers(classes: Classes, records: Map<string, RecTy>, diags: Diagnostic[]) {
  // Parents before children (a subclass's implicit constructor uses the parent's parameters).
  const order = [...classes.values()].filter((c) => c.root === c).flatMap((r) => r.all);
  for (const c of [...classes.values()].filter((x) => !order.includes(x))) order.push(c);
  const badOnes = new Set<Class>();
  for (const c of order) {
    try {
      if (c.parent && badOnes.has(c.parent)) {
        badOnes.add(c);
        continue;
      }
      members(c, records);
    } catch (e) {
      if (e instanceof CompileError) {
        diags.push(e.diag);
        badOnes.add(c);
      } else throw e;
    }
  }
  for (const c of badOnes) {
    classes.delete(c.name);
    CLASSES.types.delete(c.name);
  }
  for (const r of new Set([...classes.values()].map((c) => c.root))) {
    try {
      if (!r.error) hierarchy(r);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
  markCyclic(classes);
}

function members(c: Class, records: Map<string, RecTy>) {
  const error = c.error !== undefined;
  for (const m of c.decl.members) {
    if (ts.isSemicolonClassElement(m)) continue;
    if (ts.getDecorators(m as ts.HasDecorators)?.length) fail(m, 'TSN006', 'decorators are not supported');
    const isStatic = hasMod(m, K.StaticKeyword);
    if (ts.isPropertyDeclaration(m)) {
      const key = memberName(m.name, m);
      if (isStatic) {
        if (error) fail(m, 'TSN062', 'a custom error class declares only instance fields and a constructor');
        if (!hasMod(m, K.ReadonlyKeyword)) fail(m, 'TSN064', `a static field that is not \`readonly\` ${STATE}; a constant is \`static readonly NAME = <literal>\``);
        if (ts.isPrivateIdentifier(m.name)) fail(m, 'TSN061', 'static #private fields are not supported: use `static readonly NAME = <literal>`');
        c.constants.set(key, constant(m, records));
        continue;
      }
      if (hasMod(m, K.DeclareKeyword) || hasMod(m, K.AbstractKeyword) || hasMod(m, K.AccessorKeyword)) fail(m, 'TSN061', `${hasMod(m, K.DeclareKeyword) ? '`declare`' : hasMod(m, K.AbstractKeyword) ? 'abstract' : '`accessor`'} fields are not supported`);
      if (m.exclamationToken) fail(m, 'TSN061', '`x!: T` (a field without a value until some code sets it, `undefined` in JavaScript until then) is not supported: give it a value in its declaration or in the constructor, or declare it `T | undefined`');
      const lit = m.initializer && unparen(m.initializer);
      const fromLiteral: Ty | undefined = !lit ? undefined : ts.isNumericLiteral(lit) || (ts.isPrefixUnaryExpression(lit) && ts.isNumericLiteral(lit.operand)) ? 'f64' : lit.kind === K.TrueKeyword || lit.kind === K.FalseKeyword ? 'bool' : ts.isStringLiteral(lit) || ts.isNoSubstitutionTemplateLiteral(lit) ? 'str' : undefined;
      const table = isNewTable(lit) || (m.type && ts.isTypeReferenceNode(m.type) && ts.isIdentifier(m.type.typeName) && STORE_NAMES.types.get(m.type.typeName.text) === 'Table');
      if (!m.type && !fromLiteral && !table) fail(m, 'TSN012', `the field "${key}" needs a type annotation`);
      let ty = table ? tableField(m, records) : m.type ? tyOfAnnotation(m.type, records) : fromLiteral!;
      if (m.questionToken) ty = tyOptional(ty, true, false, m);
      typeOfField(ty, m.type ?? m, error);
      if (c.fields.some((f) => f.key === key)) fail(m.name, 'TSN061', `duplicate field "${key}"`);
      const rust = key.startsWith('#') ? `p_${c.name}_${key.slice(1)}` : `f_${key}`;
      let ann = m.type;
      while (ann && ts.isParenthesizedTypeNode(ann)) ann = ann.type;
      const transient = !!ann && ts.isTypeReferenceNode(ann) && ts.isIdentifier(ann.typeName) && STORE_NAMES.types.get(ann.typeName.text) === 'Transient';
      c.fields.push({ key, rust, ty, init: m.initializer, decl: m, cls: c, ...(transient ? { transient: true as const } : {}) });
      continue;
    }
    if (ts.isConstructorDeclaration(m)) {
      if (!m.body) fail(m, 'TSN061', 'constructor overloads are not supported: declare one constructor');
      if (c.ctor) fail(m, 'TSN061', 'a class has one constructor');
      c.ctor = m;
      continue;
    }
    if (ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
      const key = memberName(m.name, m);
      const isAbstract = hasMod(m, K.AbstractKeyword);
      if (error) fail(m, 'TSN062', 'a custom error class declares only instance fields and a constructor: methods and accessors would be called on the error object, which natively is not an instance');
      if (!m.body && !isAbstract) fail(m, 'TSN061', 'method overloads are not supported: declare one method');
      if (ts.isMethodDeclaration(m) && (m.asteriskToken || m.questionToken)) fail(m, 'TSN061', m.asteriskToken ? 'generator methods are not supported' : 'optional methods are not supported');
      if (m.typeParameters) fail(m.typeParameters[0], 'TSN011', 'generic methods are not supported');
      const typ: Method['typ'] = ts.isGetAccessorDeclaration(m) ? 'get' : ts.isSetAccessorDeclaration(m) ? 'set' : isStatic ? 'static' : 'm';
      if (isStatic && typ !== 'static') fail(m, 'TSN061', 'static accessors are not supported');
      if (isStatic && ts.isPrivateIdentifier(m.name)) fail(m, 'TSN061', 'static #private methods are not supported');
      if (typ === 'get' && !m.type) fail(m.name, 'TSN012', `the getter "${key}" needs a return type annotation`);
      if (typ === 'm' || typ === 'static') {
        if (!m.type) fail(m.name, 'TSN012', `"${key}" needs a return type annotation`);
      }
      const params = parameters(m.parameters, records);
      const ret: Ty = typ === 'set' ? 'void' : tyOfAnnotation(m.type!, records);
      if (typ === 'set' && params.length !== 1) fail(m, 'TSN013', 'a setter takes one parameter');
      if (c.methods.some((x) => x.key === key && (x.typ === typ || (x.typ !== 'get' && x.typ !== 'set') || (typ !== 'get' && typ !== 'set')))) fail(m.name, 'TSN061', `duplicate member "${key}"`);
      const pre = { m: 'm', get: 'g', set: 's', static: 'e' }[typ];
      const priv = key.startsWith('#') ? 'p' : '';
      c.methods.push({ key, typ, decl: m, sig: { params, ret }, rust: `tsn_k_${c.name}__${priv}${pre}_${key.replace('#', '')}`, cls: c, isAbstract });
      continue;
    }
    if (ts.isClassStaticBlockDeclaration(m)) fail(m, 'TSN064', `a static block runs when the module loads: what it sets up ${STATE}`);
    if (ts.isIndexSignatureDeclaration(m)) fail(m, 'TSN061', 'index signatures are not supported: objects have a fixed shape');
    fail(m, 'TSN061', 'class member not supported');
  }
  if (c.fields.some((f) => c.methods.some((m) => m.key === f.key))) {
    const f = c.fields.find((x) => c.methods.some((m) => m.key === x.key))!;
    fail(f.decl, 'TSN061', `"${f.key}" is both a field and a method or accessor`);
  }
  // Constructor: init (on an already created instance) and new (creates it and calls init).
  if (c.ctor) c.init = { params: parameters(c.ctor.parameters, records), ret: 'void' };
  else if (c.parent) c.init = { params: c.parent.init.params, ret: 'void' };
  else if (c.error) c.init = { params: [{ name: 'message', ty: { opt: 'str', u: true, n: false } }], ret: 'void' };
  else c.init = { params: [], ret: 'void' };
  const init = c.init;
  if (error) validateError(c);
  c.updated = { params: init.params, ret: c.error ? 'void' : { cls: c.name } };
  Object.defineProperty(c.updated, 'throws', { get: () => init.throws === true, set: () => {}, enumerable: true });
  c.updated.targets = [init];
  // A store's `super()` (Store's constructor) is checked by validateStores (TSN151).
  if (c.ctor && c.parent === undefined && !c.error && !c.isStore) {
    const sup = (function search(n: ts.Node): ts.Node | undefined {
      if (ts.isCallExpression(n) && n.expression.kind === K.SuperKeyword) return n;
      return ts.forEachChild(n, search);
    })(c.ctor.body!);
    if (sup) fail(sup, 'TSN006', '`super(…)` in a class without `extends`');
  }
  if (c.ctor && (c.parent || c.error)) {
    // `super(…)` once, as a statement of the constructor body (not inside an if or a loop): before it, the object
    // does not exist yet in JS; this way we know where the fields become initialized.
    const tops = c.ctor.body!.statements.filter((s) => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && s.expression.expression.kind === K.SuperKeyword);
    const all: ts.Node[] = [];
    (function search(n: ts.Node) {
      if (ts.isCallExpression(n) && n.expression.kind === K.SuperKeyword) all.push(n);
      ts.forEachChild(n, search);
    })(c.ctor.body!);
    if (tops.length !== 1 || all.length !== 1) fail(c.ctor, 'TSN061', 'the constructor of a subclass calls `super(…)` exactly once, as a statement of its body (not inside an `if` or a loop)');
  }
}

/**
 * A custom error class crosses into JavaScript by running its constructor again there, with the same arguments
 * (see `errors` in docs/language.md): the constructor and the initializers must produce the same result both times.
 * They may only use their parameters, literals and language operations; no console, Math.random or functions of the
 * file (which might use them), and no `return`. Parameters, like fields: numbers, booleans and strings.
 */
function validateError(c: Class) {
  const sf = c.decl.getSourceFile();
  const functions = new Set(sf.statements.filter(ts.isFunctionDeclaration).map((f) => f.name?.text));
  const visit = (n: ts.Node) => {
    if (ts.isReturnStatement(n)) fail(n, 'TSN062', '`return` in the constructor of a custom error class is not supported');
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const f = unparen(n.expression);
      const impure = (ts.isIdentifier(f) && functions.has(f.text)) || (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && (f.expression.text === 'console' || (f.expression.text === 'Math' && f.name.text === 'random')));
      if (impure) fail(n, 'TSN062', `the constructor of a custom error class cannot call ${f.getText()}: the error crosses to JavaScript by running its constructor again there, which must give the same result (no console, Math.random or functions of the file)`);
      if (ts.isNewExpression(n) && ts.isIdentifier(f) && !ERRORS.includes(f.text)) fail(n, 'TSN062', 'the constructor of a custom error class cannot create objects');
    }
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) fail(n, 'TSN062', 'the constructor of a custom error class cannot create functions');
    ts.forEachChild(n, visit);
  };
  for (const f of c.fields) {
    if (['message', 'stack', 'cause'].includes(f.key)) fail(f.decl, 'TSN062', `a custom error class cannot declare "${f.key}": it is a property of every error (set the message with \`super(message)\`)`);
    if (f.key === 'name' && f.ty !== 'str') fail(f.decl, 'TSN013', 'the `name` of an error is a string');
    if (f.init) visit(f.init);
  }
  if (c.ctor) {
    for (const p of c.init.params) {
      const d = isOpt(p.ty) ? p.ty.opt : p.ty;
      if (d !== 'f64' && d !== 'i32' && d !== 'bool' && d !== 'str') fail(c.ctor.parameters.find((x) => x.name.getText() === p.name) ?? c.ctor, 'TSN062', `a parameter of the constructor of a custom error class is a number, a boolean or a string (or an optional of one), not ${tyName(p.ty)}: the error crosses to JavaScript with its arguments`);
    }
    visit(c.ctor.body!);
  }
}

/** Hierarchy checks: clashing names, overrides with the same signature, the field store. */
function hierarchy(r: Class) {
  const typeOf = new Map<string, { kind: 'field' | 'm' | 'acc'; c: Class; ty?: Ty }>();
  for (const c of r.all) {
    for (const f of c.fields) {
      if (f.key.startsWith('#')) {
        r.store.set(`${c.name}${f.key}`, f);
        continue;
      }
      const prev = typeOf.get(f.key);
      if (prev && prev.kind !== 'field') fail(f.decl, 'TSN061', `"${f.key}" is a ${prev.kind === 'm' ? 'method' : 'accessor'} in ${prev.c.name} and a field here: in JavaScript the field would hide it on the instance; use another name`);
      if (prev && !tyEq(prev.ty!, f.ty)) fail(f.decl, 'TSN013', `the field "${f.key}" is ${tyName(prev.ty!)} in ${prev.c.name}: a subclass redeclares it with the same type`);
      if (!prev) {
        typeOf.set(f.key, { kind: 'field', c, ty: f.ty });
        r.store.set(f.key, f);
      }
    }
    for (const m of c.methods) {
      if (m.key.startsWith('#') || m.typ === 'static') continue;
      const kind = m.typ === 'm' ? 'm' : 'acc';
      const prev = typeOf.get(m.key);
      if (prev && prev.kind !== kind) fail(m.decl.name, 'TSN061', `"${m.key}" is a ${prev.kind === 'field' ? 'field' : prev.kind === 'm' ? 'method' : 'accessor'} in ${prev.c.name}: a subclass cannot redefine it as a ${kind === 'm' ? 'method' : 'accessor'}`);
      if (!prev) typeOf.set(m.key, { kind, c });
    }
  }
  // An override has the same types (in Rust, the same dispatched function): parameters and result.
  for (const c of r.all) {
    for (const m of c.methods) {
      if (m.key.startsWith('#') || m.typ === 'static') continue;
      for (let p = c.parent; p; p = p.parent) {
        const o = p.methods.find((x) => x.key === m.key && x.typ === m.typ);
        if (!o) continue;
        const equal = o.sig.params.length === m.sig.params.length && o.sig.params.every((q, i) => tyEq(q.ty, m.sig.params[i].ty)) && tyEq(o.sig.ret, m.sig.ret);
        if (!equal) fail(m.decl.name, 'TSN013', `"${m.key}" overrides the one of ${p.name} with other types: an override has the same parameter and return types (${o.sig.params.map((q) => tyName(q.ty)).join(', ')}) => ${tyName(o.sig.ret)}`);
        break;
      }
    }
  }
  // Families: all the implementations of a method (or accessor) in the hierarchy change the same parameters.
  const families = new Map<string, Sig[]>();
  for (const c of r.all) {
    for (const m of c.methods) {
      if (m.key.startsWith('#') || m.typ === 'static') continue;
      const k = `${m.typ} ${m.key}`;
      if (!families.has(k)) families.set(k, []);
      families.get(k)!.push(m.sig);
    }
  }
  for (const sigs of families.values()) for (const s of sigs) s.family = sigs;
}

/** There is a function inside the type (also in a record, a tuple, a union, an optional or a collection). */
export function withFn(t: Ty, seen: Set<RecTy> = new Set()): boolean {
  if (isFn(t)) return true;
  if (isOpt(t)) return withFn(t.opt, seen);
  if (isList(t)) return withFn(t.list, seen);
  if (isMap(t)) return withFn(t.val, seen);
  if (isTup(t)) return t.tup.some((x) => withFn(x, seen));
  if (isUni(t)) return t.vars.some((x) => withFn(x, seen));
  if (isRec(t) && !seen.has(t)) return (seen.add(t), t.fields.some((f) => withFn(f.ty, seen)));
  return false;
}

/**
 * Hierarchies that can form cycles: a field whose type (or that of a field of that class…) reaches the hierarchy
 * itself, or reaches a function value (which can hold any instance: one of the hierarchy itself, or one that reaches
 * it). Their instances are registered for cycle collection (CLASSES_RUNTIME).
 */
function markCyclic(classes: Classes) {
  const roots = [...new Set([...classes.values()].map((c) => c.root))].filter((r) => !r.error);
  const edges = new Map<Class, Set<Class>>();
  const functions = new Set<Class>();
  for (const r of roots) {
    const s = new Set<Class>();
    for (const f of r.store.values()) {
      if (withFn(f.ty)) functions.add(r);
      for (const n of classesInside(f.ty)) {
        const d = classes.get(n);
        if (d) s.add(d.root);
      }
    }
    edges.set(r, s);
  }
  for (const r of roots) {
    const stack = [r];
    const seenClasses = new Set<Class>();
    while (stack.length) {
      const x = stack.pop()!;
      if ((x === r && seenClasses.size > 0) || functions.has(x)) {
        r.cyclic = true;
        break;
      }
      if (seenClasses.has(x)) continue;
      seenClasses.add(x);
      stack.push(...(edges.get(x) ?? []));
    }
  }
}

/** The fields that can point to cycle-collection nodes: instances and functions, on their own or inside another value. */
function withNodes(r: Class): Field[] {
  return [...r.store.values()].filter((f) => classesInside(f.ty).size > 0 || withFn(f.ty));
}

/** The classes of the instances inside the type at any depth (classesIn does not enter records, tuples or unions). */
function classesInside(t: Ty, out: Set<string> = new Set(), seen: Set<RecTy> = new Set()): Set<string> {
  if (isCls(t)) out.add(t.cls);
  else if (isOpt(t)) classesInside(t.opt, out, seen);
  else if (isList(t)) classesInside(t.list, out, seen);
  else if (isMap(t)) classesInside(t.val, out, seen);
  else if (isTup(t)) for (const x of t.tup) classesInside(x, out, seen);
  else if (isUni(t)) for (const x of t.vars) classesInside(x, out, seen);
  else if (isRec(t) && !seen.has(t)) {
    seen.add(t);
    for (const f of t.fields) classesInside(f.ty, out, seen);
  }
  return out;
}

// --------------------------------------------------------------------------------------------- Rust for each hierarchy

/** How a field is stored: the cell, its initial value (never read: see `CtorState`) and its accessors. */
function cell(t: Ty): { typ: string; initial: string; get: (c: string) => string; set: (c: string, v: string) => string } {
  if (isCollectionField(t)) {
    // A collection is not read whole (that would be a copy): it is borrowed (fields.ts, tsn_ref_/tsn_mut_).
    return { typ: `::std::cell::RefCell<Option<${rustTy(t)}>>`, initial: '::std::cell::RefCell::new(None)', get: () => '', set: (c, v) => `let _tsn_old = ${c}.replace(Some(${v}));` };
  }
  // An instance, a Date (TsnDate), an Intl object (TsnIntl) or a function (TsnFn): shared references as in JS;
  // reading the field gives the same object.
  if (isCls(t) || t === 'date' || isIntl(t) || isFn(t)) {
    return {
      typ: `::std::cell::RefCell<Option<${rustTy(t)}>>`,
      initial: '::std::cell::RefCell::new(None)',
      get: (c) => `match &*${c}.borrow() { Some(tsn_v) => tsn_v.clone(), None => tsn_no_value() }`,
      set: (c, v) => `let _tsn_old = ${c}.replace(Some(${v}));`,
    };
  }
  const ini = isOpt(t) ? optNone(t, 'u') : t === 'f64' ? '0.0_f64' : t === 'i32' ? '0_i32' : t === 'bool' ? 'false' : 'TsnStr::new()';
  if (isCopy(t)) return { typ: `::std::cell::Cell<${rustTy(t)}>`, initial: `::std::cell::Cell::new(${ini})`, get: (c) => `${c}.get()`, set: (c, v) => `${c}.set(${v});` };
  return { typ: `::std::cell::RefCell<${rustTy(t)}>`, initial: `::std::cell::RefCell::new(${ini})`, get: (c) => `${c}.borrow().clone()`, set: (c, v) => `let _tsn_old = ${c}.replace(${v});` };
}

/** The reference fields (instances) of a hierarchy: the ones cleared by cycle breaking and released by Drop. */
function references(r: Class): Field[] {
  return [...r.store.values()].filter((f) => classesIn(f.ty).size > 0);
}

/** The struct of a hierarchy, its accessors and, if it can form cycles, its non-recursive Drop and cycle breaking. */
export function structOf(r: Class): string[] {
  const fields = [...r.store.values()];
  const out = [
    `pub struct ${r.name} { pub tsn_tag: u32, ${fields.map((f) => `${f.rust}: ${cell(f.ty).typ}`).join(', ')} }`,
    `impl ${r.name} {`,
    `    #[inline] fn tsn_new(tag: u32) -> ${r.name} { ${r.name} { tsn_tag: tag, ${fields.map((f) => `${f.rust}: ${cell(f.ty).initial}`).join(', ')} } }`,
    ...fields.flatMap((f) => {
      const c = cell(f.ty);
      const T = rustTy(f.ty);
      if (isCollectionField(f.ty)) {
        return [
          `    #[inline] fn tsn_ref_${f.rust}(&self) -> ::std::cell::Ref<'_, ${T}> { ::std::cell::Ref::map(self.${f.rust}.borrow(), |tsn_o| match tsn_o { Some(tsn_v) => tsn_v, None => tsn_no_value() }) }`,
          `    #[inline] fn tsn_mut_${f.rust}(&self) -> ::std::cell::RefMut<'_, ${T}> { ::std::cell::RefMut::map(self.${f.rust}.borrow_mut(), |tsn_o| match tsn_o { Some(tsn_v) => tsn_v, None => tsn_no_value() }) }`,
          `    #[inline] fn tsn_set_${f.rust}(&self, tsn_v: ${T}) { ${c.set(`self.${f.rust}`, 'tsn_v')} }`,
        ];
      }
      return [
        `    #[inline] fn tsn_get_${f.rust}(&self) -> ${T} { ${c.get(`self.${f.rust}`)} }`,
        `    #[inline] fn tsn_set_${f.rust}(&self, tsn_v: ${T}) { ${c.set(`self.${f.rust}`, 'tsn_v')} }`,
      ];
    }),
    '}',
  ];
  // The estimated size of what its fields hold (memory.ts): Cell fields are numbers and Copy records.
  const onHeap = fields.filter((f) => !cell(f.ty).typ.startsWith('::std::cell::Cell<'));
  out.push(
    `impl ${r.name} {`,
    `    pub fn tsn_size_fields(&self, ${onHeap.length ? 'p' : '_'}: &mut TsnBudget) -> usize { 0 ${onHeap.map((f) => `+ self.${f.rust}.try_borrow().map(|x| x.tsn_tam(p)).unwrap_or(0)`).join(' ')} }`,
    '}',
    `impl TsnTam for ::std::rc::Rc<${r.name}> { fn tsn_tam(&self, p: &mut TsnBudget) -> usize { tsn_tam_rc(self, p, |x, p| x.tsn_size_fields(p)) } }`,
  );
  // What points to an instance of this hierarchy (in a field, an element…): a node if it is registered.
  out.push(
    `impl TsnChildren for ::std::rc::Rc<${r.name}> { #[inline] fn tsn_children(&self, ${r.cyclic ? 'v' : '_'}: &mut dyn FnMut(usize)) { ${r.cyclic ? 'v(tsn_dir(self));' : ''} } }`,
  );
  if (r.cyclic) {
    const refs = references(r);
    const nodes = withNodes(r);
    // Reference fields live in RefCell<Option<…>> (instances, functions, collections) or, if optional,
    // in RefCell<Option<…>>/RefCell<TsnNu<…>>: clearing them means setting their value to nothing.
    const empty = (f: Field) => (isCls(f.ty) || isFn(f.ty) || isCollectionField(f.ty) ? 'None' : optNone(f.ty as never, 'u'));
    out.push(
      `impl TsnNode for ${r.name} {`,
      `    fn tsn_children(&self, ${nodes.length ? 'v' : '_'}: &mut dyn FnMut(usize)) { ${nodes.map((f) => `if let Ok(x) = self.${f.rust}.try_borrow() { x.tsn_children(v); }`).join(' ')} }`,
      `    fn tsn_break(&self) { ${nodes.map((f) => `if let Ok(mut x) = self.${f.rust}.try_borrow_mut() { let _old = ::std::mem::replace(&mut *x, ${empty(f)}); drop(x); }`).join(' ')} }`,
      '}',
      `impl Drop for ${r.name} {`,
      '    fn drop(&mut self) {',
      ...refs.map((f) => (isCls(f.ty) ? `        if let Some(tsn_x) = self.${f.rust}.get_mut().take() { tsn_release(tsn_x); }` : isCollectionField(f.ty) ? `        if let Some(tsn_x) = self.${f.rust}.get_mut().take() { tsn_x.tsn_release_in(); }` : `        if let ${isOpt(f.ty) && f.ty.u && f.ty.n ? 'TsnNu::Val' : 'Some'}(tsn_x) = ::std::mem::replace(self.${f.rust}.get_mut(), ${optNone(f.ty as never, 'u')}) { tsn_release(tsn_x); }`)),
      '        tsn_release_stack();',
      '    }',
      '}',
    );
  }
  return out;
}

/**
 * Class runtime: the never-read value of an uninitialized field, cycle breaking at the end of each exported call
 * (`tsn_cycles_mark`, ffi.rs) and the non-recursive Drop of long chains (`tsn_release`).
 */
export const CLASSES_RUNTIME = `
// ---- classes ----
#[cold]
#[inline(never)]
fn tsn_no_value() -> ! { panic!("a field was read before the constructor gave it a value (undefined in JavaScript)") }

/// JS identity (\`===\` between instances): the same reference, not the same contents.
pub trait TsnIdent { fn tsn_ident(&self, o: &Self) -> bool; }
impl<T> TsnIdent for ::std::rc::Rc<T> { fn tsn_ident(&self, o: &Self) -> bool { ::std::rc::Rc::ptr_eq(self, o) } }
impl<T> TsnIdent for Option<::std::rc::Rc<T>> {
    fn tsn_ident(&self, o: &Self) -> bool { match (self, o) { (None, None) => true, (Some(a), Some(b)) => ::std::rc::Rc::ptr_eq(a, b), _ => false } }
}
impl<T> TsnIdent for TsnNu<::std::rc::Rc<T>> {
    fn tsn_ident(&self, o: &Self) -> bool {
        match (self, o) { (TsnNu::Undef, TsnNu::Undef) | (TsnNu::Null, TsnNu::Null) => true, (TsnNu::Val(a), TsnNu::Val(b)) => ::std::rc::Rc::ptr_eq(a, b), _ => false }
    }
}

// ---- cycles: collection by trial deletion (docs/language.md#cycles) ----
//
// Rc does not free objects that point to each other. Those that can form cycles are registered: the instances of
// hierarchies that can reach themselves (through instance or function fields), function values that hold one of
// them, a function or a function cell, and the shared cells of functions. Collection works as in CPython: for each
// node, its strong references minus the ones coming from other registered nodes; those with any from outside (a
// Rust variable, the native state of a JS object, an unregistered object) are roots, and whatever is reachable from
// them stays alive. The rest is garbage: its fields (instances) and cells are cleared, and Rc frees it.
// A function value does not change after it is created and only holds what already existed, so every cycle goes
// through an instance or a cell, which are what gets cleared. Nothing is freed while something outside reaches it:
// if a count does not add up, the node looks reachable (it stays), never the other way round.
//
// When: at the end of each top-level exported call (ffi.rs), over the nodes created in it (those reached by earlier
// nodes stay); a full collection when the node count doubles since the last one, and at the start of the call
// after the bridge releases an exported instance that is still alive (free_handle: it may be in a cycle).

/// A node that can be in a cycle: an instance of a hierarchy that can form them.
pub trait TsnNode {
    /// The addresses of the nodes it points to (once per strong reference).
    fn tsn_children(&self, v: &mut dyn FnMut(usize));
    /// Clears its references (only called on garbage).
    fn tsn_break(&self);
}
/// Whatever points to nodes inside a value (a field, an element): \`v\` receives the address of each one.
pub trait TsnChildren { fn tsn_children(&self, v: &mut dyn FnMut(usize)); }
macro_rules! tsn_children_leaf { ($($t:ty),*) => { $(impl TsnChildren for $t { #[inline] fn tsn_children(&self, _: &mut dyn FnMut(usize)) {} })* } }
tsn_children_leaf!(f64, f32, i32, i16, i8, u32, u16, u8, bool, (), TsnStr, TsnDate, TsnIntl);
impl<T: TsnChildren> TsnChildren for Vec<T> { fn tsn_children(&self, v: &mut dyn FnMut(usize)) { for x in self { x.tsn_children(v); } } }
impl<T: TsnChildren> TsnChildren for Option<T> { fn tsn_children(&self, v: &mut dyn FnMut(usize)) { if let Some(x) = self { x.tsn_children(v); } } }
impl<T: TsnChildren> TsnChildren for TsnNu<T> { fn tsn_children(&self, v: &mut dyn FnMut(usize)) { if let TsnNu::Val(x) = self { x.tsn_children(v); } } }
impl<K: TsnKey, V: TsnChildren> TsnChildren for TsnMap<K, V> { fn tsn_children(&self, v: &mut dyn FnMut(usize)) { for e in self.slots.iter().flatten() { e.1.tsn_children(v); } } }
impl<K: TsnKey> TsnChildren for TsnSet<K> { fn tsn_children(&self, _: &mut dyn FnMut(usize)) {} }
impl<F: ?Sized> TsnChildren for TsnFn<F> { #[inline] fn tsn_children(&self, v: &mut dyn FnMut(usize)) { v(tsn_dir(&self.0)); } }
macro_rules! tsn_children_tuple { ($($n:tt $t:ident),*) => { impl<$($t: TsnChildren),*> TsnChildren for ($($t,)*) { fn tsn_children(&self, v: &mut dyn FnMut(usize)) { $(self.$n.tsn_children(v);)* } } } }
tsn_children_tuple!(0 A);
tsn_children_tuple!(0 A, 1 B);
tsn_children_tuple!(0 A, 1 B, 2 C);
tsn_children_tuple!(0 A, 1 B, 2 C, 3 D);
tsn_children_tuple!(0 A, 1 B, 2 C, 3 D, 4 E);
tsn_children_tuple!(0 A, 1 B, 2 C, 3 D, 4 E, 5 G);
tsn_children_tuple!(0 A, 1 B, 2 C, 3 D, 4 E, 5 G, 6 H);
tsn_children_tuple!(0 A, 1 B, 2 C, 3 D, 4 E, 5 G, 6 H, 7 I);

/// The address of a node: that of its value inside the Rc (the same for an Rc, a Weak and a \`dyn\`).
#[inline]
pub fn tsn_dir<T: ?Sized>(x: &::std::rc::Rc<T>) -> usize { ::std::rc::Rc::as_ptr(x) as *const () as usize }

/// A registered node that is not an instance: a function value or a function cell.
trait TsnNodeDyn {
    fn dir(&self) -> usize;
    fn strongCount(&self) -> usize;
    fn children(&self, v: &mut dyn FnMut(usize));
    fn breakCycle(&self);
    /// Keeps a strong reference to itself until \`release\` (while the cycles of the garbage are broken).
    fn retain(&self);
    fn release(&self);
}
/// A function value: what it holds does not change, so its children are recorded when it is created (up to 3 without separate memory).
struct TsnNodeFn<F: ?Sized> { w: ::std::rc::Weak<F>, few: [usize; 3], many: Option<Box<[usize]>>, strong: ::std::cell::RefCell<Option<::std::rc::Rc<F>>> }
impl<F: ?Sized + 'static> TsnNodeDyn for TsnNodeFn<F> {
    fn dir(&self) -> usize { ::std::rc::Weak::as_ptr(&self.w) as *const () as usize }
    fn strongCount(&self) -> usize { self.w.strong_count() }
    fn children(&self, v: &mut dyn FnMut(usize)) {
        match &self.many { Some(m) => { for &d in m.iter() { v(d); } } None => { for &d in self.few.iter() { if d != 0 { v(d); } } } }
    }
    fn breakCycle(&self) {}
    fn retain(&self) { *self.strong.borrow_mut() = self.w.upgrade(); }
    fn release(&self) { let f = self.strong.borrow_mut().take(); drop(f); }
}
/// A shared cell of a function (\`Rc<RefCell<TsnFn>>\`): broken by putting in a function that is never called.
struct TsnNodeCell<T> { w: ::std::rc::Weak<::std::cell::RefCell<T>>, empty: fn() -> T, strong: ::std::cell::RefCell<Option<::std::rc::Rc<::std::cell::RefCell<T>>>> }
impl<T: TsnChildren + 'static> TsnNodeDyn for TsnNodeCell<T> {
    fn dir(&self) -> usize { ::std::rc::Weak::as_ptr(&self.w) as *const () as usize }
    fn strongCount(&self) -> usize { self.w.strong_count() }
    fn children(&self, v: &mut dyn FnMut(usize)) {
        if let Some(c) = self.w.upgrade() { if let Ok(x) = c.try_borrow() { x.tsn_children(v); } }
    }
    fn breakCycle(&self) {
        if let Some(c) = self.w.upgrade() {
            let old = match c.try_borrow_mut() { Ok(mut x) => ::std::mem::replace(&mut *x, (self.empty)()), Err(_) => return };
            drop(old);
        }
    }
    fn retain(&self) { *self.strong.borrow_mut() = self.w.upgrade(); }
    fn release(&self) { let f = self.strong.borrow_mut().take(); drop(f); }
}

enum TsnReg { Inst(::std::rc::Weak<dyn TsnNode>), Din(Box<dyn TsnNodeDyn>) }
impl TsnReg {
    #[inline]
    fn dir(&self) -> usize { match self { TsnReg::Inst(w) => ::std::rc::Weak::as_ptr(w) as *const () as usize, TsnReg::Din(d) => d.dir() } }
    #[inline]
    fn strongCount(&self) -> usize { match self { TsnReg::Inst(w) => w.strong_count(), TsnReg::Din(d) => d.strongCount() } }
    fn children(&self, v: &mut dyn FnMut(usize)) {
        match self {
            // Without bumping the count: the node stays alive while the collection runs (nothing runs in the meantime).
            TsnReg::Inst(w) => { if w.strong_count() > 0 { unsafe { (*::std::rc::Weak::as_ptr(w)).tsn_children(v) } } }
            TsnReg::Din(d) => d.children(v),
        }
    }
}

struct TsnCycles {
    nodes: Vec<TsnReg>,
    /// The start of each exported call in progress (nested: a call from console, a Promise.all task).
    marks: Vec<usize>,
    /// With more nodes than this limit, dead ones are removed from the list (after the last mark).
    limit: usize,
    /// The nodes after the last full collection: the next one happens when they double.
    after_full: usize,
    /// The bridge released an exported instance that is still alive: full collection at the start of the next call.
    pending: bool,
    /// The outermost call in progress (or a nested one) received or created an exported instance: what it creates may
    /// end up in the saved state, so at the end it is collected with counts; otherwise everything it created that is
    /// still alive is garbage (nothing created leaves a call).
    state: bool,
}
thread_local! {
    static TSN_CYCLES: ::std::cell::RefCell<TsnCycles> = ::std::cell::RefCell::new(TsnCycles { nodes: Vec::new(), marks: Vec::new(), limit: 64, after_full: 0, pending: false, state: false });
    static TSN_RELEASE: ::std::cell::RefCell<(bool, Vec<::std::rc::Rc<dyn ::std::any::Any>>)> = ::std::cell::RefCell::new((false, Vec::new()));
}

fn tsn_cycles_put(r: TsnReg) {
    TSN_CYCLES.with(|c| {
        let mut c = c.borrow_mut();
        c.nodes.push(r);
        if c.nodes.len() >= c.limit {
            let from = c.marks.last().copied().unwrap_or(0);
            let mut i = from;
            let mut j = from;
            while i < c.nodes.len() {
                if c.nodes[i].strongCount() > 0 { c.nodes.swap(i, j); j += 1; }
                i += 1;
            }
            c.nodes.truncate(j);
            c.limit = (2 * c.nodes.len()).max(64);
        }
    });
}

/// Registers a new instance of a hierarchy that can form cycles. Dead ones are removed when the list doubles in
/// size (amortized constant cost; the memory of each dead Rc is freed then).
pub fn tsn_cycles_register<T: TsnNode + 'static>(x: &::std::rc::Rc<T>) {
    tsn_cycles_put(TsnReg::Inst(::std::rc::Rc::downgrade(x) as ::std::rc::Weak<dyn TsnNode>));
}
/// Registers a function value that holds nodes (\`children\`: their addresses; 0, none).
pub fn tsn_cycles_fn<F: ?Sized + 'static>(f: &TsnFn<F>, children: &[usize]) {
    let n = children.iter().filter(|&&d| d != 0).count();
    if n == 0 { return; }
    let mut few = [0usize; 3];
    let many = if n <= 3 {
        let mut k = 0;
        for &d in children { if d != 0 { few[k] = d; k += 1; } }
        None
    } else {
        Some(children.iter().copied().filter(|&d| d != 0).collect::<Box<[usize]>>())
    };
    tsn_cycles_put(TsnReg::Din(Box::new(TsnNodeFn { w: ::std::rc::Rc::downgrade(&f.0), few, many, strong: ::std::cell::RefCell::new(None) })));
}
/// Registers a shared cell of a function; \`empty\` gives the function that replaces it when a cycle is broken.
pub fn tsn_cycles_cell<T: TsnChildren + 'static>(c: &::std::rc::Rc<::std::cell::RefCell<T>>, empty: fn() -> T) {
    tsn_cycles_put(TsnReg::Din(Box::new(TsnNodeCell { w: ::std::rc::Rc::downgrade(c), empty, strong: ::std::cell::RefCell::new(None) })));
}

/// Collection over \`nodes\` (see above); returns the ones still alive. With \`isolatedOnes\`, the nodes cannot have
/// outside references (they were created by a call that did not touch saved state): all the live ones are garbage.
fn tsn_collect(nodes: Vec<TsnReg>, isolatedOnes: bool) -> Vec<TsnReg> {
    let nodes: Vec<TsnReg> = nodes.into_iter().filter(|n| n.strongCount() > 0).collect();
    if nodes.is_empty() { return nodes; }
    if isolatedOnes { tsn_break_all(nodes); return Vec::new(); }
    let mut index: ::std::collections::HashMap<usize, u32, TsnSeeded> = Default::default();
    index.reserve(nodes.len());
    for (i, n) in nodes.iter().enumerate() { index.insert(n.dir(), i as u32); }
    // The outside references of each node: the strong ones minus those coming from other nodes in the list.
    let mut outside: Vec<isize> = nodes.iter().map(|n| n.strongCount() as isize).collect();
    for n in &nodes {
        n.children(&mut |d| { if let Some(&j) = index.get(&d) { outside[j as usize] -= 1; } });
    }
    let mut alive = vec![false; nodes.len()];
    let mut stack: Vec<u32> = Vec::new();
    for i in 0..nodes.len() { if outside[i] > 0 { alive[i] = true; stack.push(i as u32); } }
    while let Some(i) = stack.pop() {
        nodes[i as usize].children(&mut |d| {
            if let Some(&j) = index.get(&d) { if !alive[j as usize] { alive[j as usize] = true; stack.push(j); } }
        });
    }
    let mut remaining = Vec::with_capacity(nodes.len());
    let mut garbage = Vec::new();
    for (i, n) in nodes.into_iter().enumerate() { if alive[i] { remaining.push(n) } else { garbage.push(n) } }
    if !garbage.is_empty() { tsn_break_all(garbage); }
    remaining
}

/// Breaks the cycles of \`garbage\` (nodes nothing outside reaches) so that Rc frees them.
fn tsn_break_all(garbage: Vec<TsnReg>) {
    // All retained before clearing any: nothing is freed while the others are being broken (so, when they are
    // released, each one is already empty and its Drop does not walk long chains).
    let mut retained: Vec<::std::rc::Rc<dyn TsnNode>> = Vec::with_capacity(garbage.len());
    for n in &garbage {
        match n { TsnReg::Inst(w) => { if let Some(x) = w.upgrade() { retained.push(x); } } TsnReg::Din(d) => d.retain() }
    }
    for x in &retained { x.tsn_break(); }
    for n in &garbage { if let TsnReg::Din(d) = n { d.breakCycle(); } }
    for n in &garbage { if let TsnReg::Din(d) = n { d.release(); } }
    drop(retained);
    drop(garbage);
    tsn_release_stack();
}

/// Full collection (of all the nodes of this thread). Only with no calls in progress on the thread, or in tests.
pub fn tsn_cycles_collect() {
    let all = TSN_CYCLES.with(|c| { let mut c = c.borrow_mut(); c.pending = false; ::std::mem::take(&mut c.nodes) });
    let remaining = tsn_collect(all, false);
    TSN_CYCLES.with(|c| {
        let mut c = c.borrow_mut();
        let added = ::std::mem::replace(&mut c.nodes, remaining);
        c.nodes.extend(added);
        c.after_full = c.nodes.len();
        c.limit = (2 * c.nodes.len()).max(64);
    });
}

/// The bridge released an exported instance that something else still holds (free_handle): it may be in a cycle.
pub fn tsn_cycles_pending() { let _ = TSN_CYCLES.try_with(|c| c.borrow_mut().pending = true); }

/// The exported call in progress receives or creates an exported instance (ffi.rs: constructors, methods and exports
/// with an instance as a parameter).
pub fn tsn_cycles_state() { TSN_CYCLES.with(|c| c.borrow_mut().state = true); }

/// Marks the start of an exported call (ffi.rs) or of a Promise.all task; when the outermost one is released, the
/// nodes created since then are collected.
pub struct TsnCyclesMark(usize);
pub fn tsn_cycles_mark() -> TsnCyclesMark {
    let complete = TSN_CYCLES.with(|c| { let c = c.borrow(); c.marks.is_empty() && c.pending });
    if complete { tsn_cycles_collect(); }
    TSN_CYCLES.with(|c| {
        let mut c = c.borrow_mut();
        if c.marks.is_empty() { c.state = false; }
        let n = c.nodes.len();
        c.marks.push(n);
        TsnCyclesMark(n)
    })
}
impl Drop for TsnCyclesMark {
    fn drop(&mut self) {
        // A nested call leaves its nodes to the outer one, which collects them when it ends (meanwhile, the outer one
        // may have live borrows of fields that the collection would have to read).
        let young = TSN_CYCLES.with(|c| {
            let mut c = c.borrow_mut();
            c.marks.pop();
            if !c.marks.is_empty() { return None; }
            let from = self.0.min(c.nodes.len());
            Some((c.nodes.split_off(from), !c.state))
        });
        let Some((young, isolatedOnes)) = young else { return };
        let remaining = if young.is_empty() { young } else { tsn_collect(young, isolatedOnes) };
        let complete = TSN_CYCLES.with(|c| {
            let mut c = c.borrow_mut();
            c.nodes.extend(remaining);
            c.nodes.len() > 2 * c.after_full.max(512)
        });
        if complete { tsn_cycles_collect(); }
    }
}

/// The registered nodes that are still alive (for tests).
pub fn tsn_cycles_alive() -> usize { TSN_CYCLES.with(|c| c.borrow().nodes.iter().filter(|n| n.strongCount() > 0).count()) }

/// Releases a reference without recursion: long chains (a linked list of a million nodes) are freed with a stack
/// instead of one Drop inside another, which would overflow the native stack.
pub fn tsn_release<T: 'static>(x: ::std::rc::Rc<T>) {
    if ::std::rc::Rc::strong_count(&x) > 1 { return; }
    // When the thread shuts down (without this thread's stack) it is released directly.
    let _ = TSN_RELEASE.try_with(move |s| s.borrow_mut().1.push(x as ::std::rc::Rc<dyn ::std::any::Any>));
}
/// Releases without recursion the instances inside a collection (an Array/Map field of instances).
pub trait TsnReleaseIn { fn tsn_release_in(self); }
impl<T: 'static> TsnReleaseIn for ::std::rc::Rc<T> { fn tsn_release_in(self) { tsn_release(self) } }
impl<T: TsnReleaseIn> TsnReleaseIn for Vec<T> { fn tsn_release_in(self) { for x in self { x.tsn_release_in(); } } }
impl<T: TsnReleaseIn> TsnReleaseIn for Option<T> { fn tsn_release_in(self) { if let Some(x) = self { x.tsn_release_in(); } } }
impl<T: TsnReleaseIn> TsnReleaseIn for TsnNu<T> { fn tsn_release_in(self) { if let TsnNu::Val(x) = self { x.tsn_release_in(); } } }
impl<K: TsnKey, V: TsnReleaseIn> TsnReleaseIn for TsnMap<K, V> {
    fn tsn_release_in(mut self) { for e in ::std::mem::take(&mut self.slots).into_iter().flatten() { e.1.tsn_release_in(); } }
}
pub fn tsn_release_stack() {
    let busy = match TSN_RELEASE.try_with(|s| { let mut s = s.borrow_mut(); let busy = s.0; s.0 = true; busy }) { Ok(busy) => busy, Err(_) => return };
    if busy { return; }
    loop {
        let x = TSN_RELEASE.with(|s| s.borrow_mut().1.pop());
        match x { Some(x) => drop(x), None => break }
    }
    TSN_RELEASE.with(|s| s.borrow_mut().0 = false);
}

// ---- custom error classes ----
/// XtrError.code of an error of a custom class (XTR_CUSTOM_ERROR in cpp/xtr_abi.h): message16 carries its payload.
pub const TSN_CUSTOM_ERROR: i32 = 50;
/// A field or a constructor argument of a custom error class.
#[derive(Clone, Debug)]
pub enum TsnArg { U, N, F(f64), I(i32), B(bool), S(TsnStr) }
#[derive(Clone, Debug)]
pub struct TsnErrClass { pub cls: &'static str, pub chain: &'static [&'static str], pub args: Vec<TsnArg>, pub fields: Vec<(&'static str, TsnArg)> }
static TSN_ARG_U: TsnArg = TsnArg::U;

impl TsnErr {
    /// An instance of a custom error class (\`class E extends RangeError\`): kind is the JS class it descends from
    /// (so \`instanceof RangeError\` and \`name\` still hold) and \`chain\`, the class and its own ancestors.
    #[cold]
    #[inline(never)]
    pub fn custom(kind: TsnErrKind, message: Option<TsnStr>, cls: &'static str, chain: &'static [&'static str]) -> TsnErr {
        TsnErr(Box::new((kind, message, 0, Some(Box::new(TsnErrClass { cls, chain, args: Vec::new(), fields: Vec::new() })), Vec::new())))
    }
    pub fn cls(&self) -> Option<&TsnErrClass> { self.0 .3.as_deref() }
    /// \`e instanceof E\` with E a custom error class.
    pub fn is_class(&self, c: &str) -> bool { self.0 .3.as_ref().is_some_and(|k| k.chain.contains(&c)) }
    pub fn set_class(&mut self, cls: &'static str, chain: &'static [&'static str]) {
        if let Some(k) = self.0 .3.as_mut() { k.cls = cls; k.chain = chain; }
    }
    pub fn set_args(&mut self, args: Vec<TsnArg>) { if let Some(k) = self.0 .3.as_mut() { k.args = args; } }
    pub fn set_field(&mut self, c: &'static str, v: TsnArg) {
        if let Some(k) = self.0 .3.as_mut() {
            match k.fields.iter_mut().find(|x| x.0 == c) { Some(x) => x.1 = v, None => k.fields.push((c, v)) }
        }
    }
    /// A field (undefined if it has no value).
    pub fn field(&self, c: &str) -> &TsnArg {
        self.0 .3.as_ref().and_then(|k| k.fields.iter().find(|x| x.0 == c)).map(|x| &x.1).unwrap_or(&TSN_ARG_U)
    }
    /// \`name\` assigned by the class (\`this.name = "…"\` or a \`name\` field), if any.
    pub fn own_name(&self) -> Option<TsnStr> { match self.field("name") { TsnArg::S(s) => Some(s.clone()), _ => None } }
    /// For the bridge: \`{"c":"Class","a":[args]}\` in UTF-16, which the JS wrapper turns into
    /// \`new Class(...args)\` (the same class from the .xtr.ts, with the same constructor). An f64 goes as its bits.
    pub fn payload(&self) -> Option<Vec<u16>> {
        let k = self.0 .3.as_ref()?;
        let mut o: Vec<u16> = Vec::new();
        fn ascii(o: &mut Vec<u16>, s: &str) { o.extend(s.encode_utf16()); }
        fn text(o: &mut Vec<u16>, s: &[u16]) {
            o.push(34);
            for &u in s {
                match u {
                    34 | 92 => { o.push(92); o.push(u); }
                    0..=31 => ascii(o, &format!(r"\\u{:04x}", u)),
                    _ => o.push(u),
                }
            }
            o.push(34);
        }
        ascii(&mut o, r#"{"c":"#);
        text(&mut o, &k.cls.encode_utf16().collect::<Vec<u16>>());
        ascii(&mut o, r#","a":["#);
        for (i, a) in k.args.iter().enumerate() {
            if i > 0 { ascii(&mut o, ","); }
            match a {
                TsnArg::U => ascii(&mut o, r#"["u"]"#),
                TsnArg::N => ascii(&mut o, r#"["n"]"#),
                TsnArg::F(x) => ascii(&mut o, &format!(r#"["f","{:016x}"]"#, x.to_bits())),
                TsnArg::I(x) => ascii(&mut o, &format!(r#"["i",{}]"#, x)),
                TsnArg::B(x) => ascii(&mut o, &format!(r#"["b",{}]"#, x)),
                TsnArg::S(s) => { ascii(&mut o, r#"["s","#); text(&mut o, &s[..]); ascii(&mut o, "]"); }
            }
        }
        ascii(&mut o, "]}");
        Some(o)
    }
}
`;

// --------------------------------------------------------------------------------------------------- member resolution

/** The `key` field of an instance of `c` (own or inherited; #private ones, only those of `c`). */
export function fieldOf(c: Class, key: string): Field | undefined {
  if (key.startsWith('#')) return c.fields.find((f) => f.key === key);
  if (c.error) {
    for (let k: Class | undefined = c; k; k = k.parent) {
      const f = k.fields.find((x) => x.key === key);
      if (f) return f;
    }
    // `this.name = "…"` without declaring the field: in JS, an own property of the instance (the one `e.name` reads).
    if (key === 'name') return { key, rust: 'f_name', ty: 'str', decl: c.decl, cls: c.root };
    return undefined;
  }
  return c.root.store.get(key);
}

/**
 * The implementation of `key` (method `m`, `get` or `set`) that an instance of class `k` uses: that of the closest
 * class (itself or an ancestor) declaring a member with that name. For an accessor, that class defines the whole
 * property: if it only declares the `get`, the instance has no `set` (in JS, assigning would throw a TypeError).
 * `null`: the name exists but that half is missing.
 */
export function resolver(k: Class, typ: 'm' | 'get' | 'set', key: string): Method | null | undefined {
  for (let c: Class | undefined = k; c; c = c.parent) {
    const ms = c.methods.filter((m) => m.key === key && m.typ !== 'static');
    if (ms.length === 0) continue;
    const m = ms.find((x) => x.typ === typ);
    if (m && m.isAbstract) {
      // An abstract method: the implementation is that of a concrete subclass (if `k` is abstract, there are no instances).
      return k.isAbstract ? m : null;
    }
    return m ?? null;
  }
  return undefined;
}

/** A static method of `c` or of an ancestor (in JS, `D.m()` finds C's through the prototype chain). */
export function staticOf(c: Class, key: string): Method | undefined {
  for (let k: Class | undefined = c; k; k = k.parent) {
    const m = k.methods.find((x) => x.key === key && x.typ === 'static');
    if (m) return m;
  }
  return undefined;
}

export function constantOf(c: Class, key: string): Ex | undefined {
  for (let k: Class | undefined = c; k; k = k.parent) {
    const v = k.constants.get(key);
    if (v) return v;
  }
  return undefined;
}

/** Dispatchers: one per (hierarchy, type, name) that some method overrides. */
const DISPATCHES = new Map<string, { sig: Sig; rust: string; root: Class; typ: 'm' | 'get' | 'set'; key: string }>();

/**
 * The function called for `x.m(…)` with `x` of static class `c`: the implementation itself if all the possible
 * classes (c and its descendants) use the same one, or the hierarchy's dispatcher.
 */
export function target(c: Class, typ: 'm' | 'get' | 'set', key: string, at: ts.Node): { sig: Sig; rust: string } {
  const possible = subtree(c).filter((k) => !k.isAbstract || k === c);
  const impls = new Set<Method>();
  for (const k of possible) {
    const m = resolver(k, typ, key);
    if (m === undefined) continue;
    if (m === null || (m.isAbstract && !k.isAbstract)) {
      const what = typ === 'get' ? `reading "${key}"` : typ === 'set' ? `assigning "${key}"` : `calling "${key}"`;
      return fail(at, 'TSN061', `${what} on an instance of ${k.name} ${typ === 'get' ? 'gives undefined in JavaScript (its accessor has no getter)' : typ === 'set' ? 'throws a TypeError in JavaScript (its accessor has no setter)' : 'fails in JavaScript'}: declare the missing ${typ === 'm' ? 'method' : typ === 'get' ? 'getter' : 'setter'}`);
    }
    if (!m.isAbstract) impls.add(m);
  }
  if (impls.size === 0) {
    const m = resolver(c, typ, key);
    if (m) return { sig: m.sig, rust: m.rust };
    return fail(at, 'TSN061', `"${key}" is not a ${typ === 'm' ? 'method' : 'accessor'} of ${c.name}`);
  }
  if (impls.size === 1) {
    const m = [...impls][0];
    return { sig: m.sig, rust: m.rust };
  }
  const r = c.root;
  const k = `${r.name} ${typ} ${key}`;
  let d = DISPATCHES.get(k);
  if (!d) {
    const all = r.all.map((x) => resolver(x, typ, key)).filter((m): m is Method => !!m && !m.isAbstract);
    const base = [...impls][0].sig;
    const sig: Sig = { params: base.params, ret: base.ret };
    Object.defineProperty(sig, 'throws', { get: () => all.some((m) => m.sig.throws === true), set: () => {}, enumerable: true });
    Object.defineProperty(sig, 'limit', { get: () => all.some((m) => m.sig.limit === true), set: () => {}, enumerable: true });
    sig.targets = all.map((m) => m.sig);
    d = { sig, rust: `tsn_k_${r.name}__v${typ === 'm' ? 'm' : typ === 'get' ? 'g' : 's'}_${key}`, root: r, typ, key };
    DISPATCHES.set(k, d);
  }
  return d;
}

/** Clears the dispatchers (at the start of each program). */
export function resetDispatches() {
  DISPATCHES.clear();
}

/** The code of the dispatchers that were used. */
export function dispatchers(): string[] {
  const out: string[] = [];
  for (const d of DISPATCHES.values()) {
    const r = d.root;
    const throws = d.sig.throws === true;
    const ps = d.sig.params.map((p) => `tsn_p_${p.name}: ${rustParamTy(p.ty)}`);
    const names = d.sig.params.map((p) => `tsn_p_${p.name}`);
    const ret = throws ? ` -> Result<${rustTy(d.sig.ret)}, TsnErr>` : d.sig.ret === 'void' ? '' : ` -> ${rustTy(d.sig.ret)}`;
    const arms = new Map<Method, number[]>();
    for (const k of r.all) {
      const m = resolver(k, d.typ, d.key);
      if (!m || m.isAbstract) continue;
      if (!arms.has(m)) arms.set(m, []);
      arms.get(m)!.push(k.tag);
    }
    const invoke = (m: Method) => {
      const c = `${m.rust}(this${names.map((n) => `, ${n}`).join('')})`;
      return throws && !m.sig.throws ? `Ok(${c})` : c;
    };
    out.push(
      `fn ${d.rust}(this: &${rustTy({ cls: r.name })}${ps.map((p) => `, ${p}`).join('')})${ret} {`,
      `    match this.tsn_tag { ${[...arms].map(([m, tags]) => `${tags.join(' | ')} => ${invoke(m)},`).join(' ')} _ => unreachable!() }`,
      '}',
      '',
    );
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- expressions

/** The static class of an expression of class type (narrowed by TypeScript, see FnEmitter.ex). */
export function classOf(fe: FnEmitter, e: ts.Expression): Class | undefined {
  const x = unparen(e);
  if (x.kind === K.ThisKeyword) return fe.cls;
  const t = fe.recvType(x);
  return isCls(t) ? fe.classes.get(t.cls) : undefined;
}

/** `C` in `C.m()`, `C.K`: the name of a class of the file that is not a variable. */
export function namedClass(fe: FnEmitter, e: ts.Expression): Class | undefined {
  const x = unparen(e);
  return ts.isIdentifier(x) && !fe.lookup(x.text) ? fe.classes.get(x.text) : undefined;
}

/** `this` as a value (not as the receiver of a field): inside a constructor, only once the object is complete. */
export function exThis(fe: FnEmitter, n: ts.Node): Ex {
  if (!fe.cls) return fail(n, 'TSN005', '`this` is only allowed inside the instance members of a class');
  if (fe.cls.error) return fail(n, 'TSN062', 'in the constructor of a custom error class, `this` is only used to read and assign its fields (`this.code = code`): natively the error is not an object');
  exits(fe, n, '`this` is used as a value');
  return { code: 'this.clone()', ty: { cls: fe.cls.name } };
}

/**
 * In a constructor, `this` escapes (as a value, or to call a method or an accessor) only when all the fields of the
 * class have a value and no subclass declares fields of its own: otherwise the code receiving the object could
 * read a field that JS still holds as undefined (TSN060).
 */
function exits(fe: FnEmitter, at: ts.Node, what: string) {
  const s = fe.ctor;
  if (!s) return;
  const c = s.cls;
  const missingOnes = [...c.root.store.values()].filter((f) => descend(c, f.cls) && !isOpt(f.ty) && !s.assigned.has(f.key.startsWith('#') ? `${f.cls.name}${f.key}` : f.key));
  const sub = subtree(c).find((k) => k !== c && k.fields.length > 0);
  if (missingOnes.length || sub) {
    fail(at, 'TSN060', `${what} in the constructor of ${c.name} before ${missingOnes.length ? `the field "${missingOnes[0].key}" has a value` : `the fields of the subclass ${sub!.name} exist`}: the code it reaches could read a field that is still undefined in JavaScript; ${missingOnes.length ? 'assign every field first (directly in the body of the constructor, not inside an `if` or a loop)' : 'call it after construction'}`);
  }
}

function storeKey(f: Field): string {
  return f.key.startsWith('#') ? `${f.cls.name}${f.key}` : f.key;
}

/** A field of `this` read inside the constructor: only if it already has a value (otherwise, in JS it is undefined: TSN060). */
export function readInCtor(fe: FnEmitter, f: Field, at: ts.Node) {
  const s = fe.ctor;
  if (!s || isOpt(f.ty) || s.assigned.has(storeKey(f))) return;
  fail(at, 'TSN060', `"this.${f.key}" is read in the constructor before it has a value (undefined in JavaScript): assign it first, directly in the body of the constructor`);
}

/** The `&Rc<…>` receiver of a call: `this`, a variable, or a temporary (evaluated before the arguments, as in JS). */
function receiver(fe: FnEmitter, e: ts.Expression, pre: string[], args: readonly ts.Expression[]): string {
  const x = unparen(e);
  if (x.kind === K.ThisKeyword) return 'this';
  const allSimple = args.every((a) => !containsFunction(a));
  if (ts.isIdentifier(x) && allSimple && !fe.substitutes.has(x)) {
    const inf = fe.info(x.text);
    if (inf && isCls(inf.ty)) return inf.param ? ident(x.text) : `&${ident(x.text)}`;
  }
  const r = fe.ex(x);
  const t = `tsn_r${fe.uid++}`;
  pre.push(`let ${t}: ${rustTy(r.ty)} = ${r.code};`);
  return `&${t}`;
}

/** An instance to read one of its fields: a variable is used as is (without touching its reference count). */
function borrowed(fe: FnEmitter, e: ts.Expression): string {
  const x = unparen(e);
  if (ts.isIdentifier(x) && !fe.substitutes.has(x)) {
    const inf = fe.info(x.text);
    if (inf && isCls(inf.ty)) return ident(x.text);
  }
  return `(${fe.ex(e).code})`;
}

function containsFunction(n: ts.Node): boolean {
  return ts.isArrowFunction(n) || ts.isFunctionExpression(n) || !!ts.forEachChild(n, containsFunction);
}

/** `x.f`, `this.#f`, `x.g` (getter), `C.K` (static constant). undefined if `n` is not a class member. */
export function exMember(fe: FnEmitter, n: ts.PropertyAccessExpression): Ex | undefined {
  const key = ts.isPrivateIdentifier(n.name) ? n.name.text : n.name.text;
  if (n.expression.kind === K.SuperKeyword) return superRead(fe, n, key);
  const st = namedClass(fe, n.expression);
  if (st) {
    const k = constantOf(st, key);
    if (k) return k;
    if (staticOf(st, key)) return fail(n, 'TSN007', `the static method "${key}" can only be called (\`${n.getText()}(…)\`)`);
    return fail(n, 'TSN061', `${st.name}.${key} is not a static constant of ${st.name}`);
  }
  const c = classOf(fe, n.expression);
  if (!c) return undefined;
  const f = fieldOf(c, key);
  const isThis = unparen(n.expression).kind === K.ThisKeyword;
  if (f) {
    if (isThis) readInCtor(fe, f, n);
    if (isCollectionField(f.ty)) {
      // The whole collection as a value (a copy in a spread, in Array.from…): a temporary read borrow,
      // marked to check its statement if the code ends up being emitted (see FnEmitter.fieldMarks).
      const m = fe.markField(n);
      return { code: `(*${isThis ? 'this' : borrowed(fe, n.expression)}.tsn_ref_${f.rust}()/*${m}*/)`, ty: f.ty };
    }
    return { code: reads(fe, isThis ? 'this' : borrowed(fe, n.expression), f), ty: f.ty };
  }
  if (c.error) return fail(n, 'TSN062', `"this.${key}" is not a field of ${c.name}: in the constructor of a custom error class, \`this\` only reads its own fields`);
  if (resolver(c, 'm', key)) return fail(n, 'TSN007', `the method "${key}" can only be called (\`${n.getText()}(…)\`): a method is not a value`);
  const d = target(c, 'get', key, n);
  if (isThis) exits(fe, n, `the getter "${key}" is called`);
  const pre: string[] = [];
  const recv = receiver(fe, n.expression, pre, []);
  let code = `${d.rust}(${recv})`;
  addCall(fe.self, d.sig);
  code = fe.completedCall(n, d.sig, code, true);
  return { code: pre.length ? `{ ${pre.join(' ')} ${code} }` : code, ty: d.sig.ret };
}

/**
 * `super.g`: the getter seen by the parent class's prototype (no dispatch), with `this`. A field is TS2855 (in JS,
 * undefined: fields live on the instance, not on the prototype).
 */
function superRead(fe: FnEmitter, n: ts.PropertyAccessExpression, key: string): Ex {
  const p = fe.cls?.parent;
  if (!p) return fail(n, 'TSN006', '`super.x` needs a parent class');
  const m = resolver(p, 'get', key);
  if (m === undefined) {
    if (resolver(p, 'm', key)) return fail(n, 'TSN007', `the method "${key}" can only be called (\`super.${key}(…)\`): a method is not a value`);
    return fail(n, 'TSN061', `"super.${key}" is undefined in JavaScript: ${p.name} has no accessor "${key}" (fields are on the instance: read \`this.${key}\`)`);
  }
  if (!m || m.isAbstract) return fail(n, 'TSN061', `"super.${key}" reads undefined in JavaScript (the accessor of ${p.name} has no getter)`);
  exits(fe, n, `the getter "super.${key}" is called`);
  const code = `${m.rust}(this)`;
  addCall(fe.self, m.sig);
  return { code: fe.completedCall(n, m.sig, code, true), ty: m.sig.ret };
}

/** `x.m(…)`, `super.m(…)`, `C.m(…)` (static), `super(…)` in a constructor. undefined if it is not a class's. */
export function invokeMember(fe: FnEmitter, n: ts.CallExpression): Ex | undefined {
  const f = n.expression;
  if (f.kind === K.SuperKeyword) return superCtor(fe, n);
  if (!ts.isPropertyAccessExpression(f)) return undefined;
  const key = f.name.text;
  if (f.expression.kind === K.SuperKeyword) {
    const c = fe.cls;
    if (!c?.parent) return fail(f, 'TSN006', '`super.m(…)` needs a parent class');
    const m = resolver(c.parent, 'm', key);
    if (!m || m.isAbstract) return fail(f, 'TSN061', `${c.parent.name} has no method "${key}" with a body`);
    exits(fe, n, `"super.${key}(…)" is called`);
    fe.arity(n, key, m.sig);
    return { code: fe.callCode(n, m.rust, m.sig, true, 'this'), ty: m.sig.ret };
  }
  const st = namedClass(fe, f.expression);
  if (st) {
    const m = staticOf(st, key);
    if (!m) return fail(f, 'TSN061', `${st.name}.${key} is not a static method of ${st.name}`);
    fe.arity(n, key, m.sig);
    return { code: fe.callCode(n, m.rust, m.sig), ty: m.sig.ret };
  }
  if (f.questionDotToken && !fe.substitutes.has(unparen(f.expression))) {
    // `x?.m(…)` with x an optional instance: if x is undefined or null, nothing is evaluated (not even the arguments).
    const t = fe.recvType(f.expression);
    if (isOpt(t) && isCls(t.opt)) {
      const r = fe.ex(f.expression);
      const o = `tsn_o${fe.uid++}`;
      fe.substitutes.set(unparen(f.expression), { code: o, ty: t.opt });
      let e: Ex | undefined;
      try {
        e = invokeMember(fe, n);
      } finally {
        fe.substitutes.delete(unparen(f.expression));
      }
      if (!e) return undefined;
      const pat = optPattern(r.ty as never, o);
      if (e.ty === 'void') return { code: `{ if let ${pat} = (${r.code}).clone() { ${e.code}; } }`, ty: 'void' };
      const end = isOpt(e.ty) ? { opt: e.ty.opt, u: true, n: e.ty.n } : { opt: e.ty, u: true, n: false };
      const value = isOpt(e.ty) ? (e.ty.u && !e.ty.n ? e.code : fail(n, 'TSN099', '`?.` on a method that returns `T | null` is not supported yet')) : optSome(end, e.code);
      return { code: `(match (${r.code}).clone() { ${pat} => ${value}, _ => ${optNone(end, 'u')} })`, ty: end };
    }
  }
  const c = classOf(fe, f.expression);
  if (!c) return undefined;
  if (fieldOf(c, key)) {
    // A field holding a function (closures.ts): it is read and called.
    const r = fe.ex(f);
    if (isFn(r.ty)) return callValue(fe, n, r.ty, r.code, key);
    return fail(f, 'TSN033', `"${key}" is a field, not a method`);
  }
  const priv = key.startsWith('#');
  const d = priv ? (c.methods.find((m) => m.key === key) ?? fail(f, 'TSN061', `${c.name} has no method "${key}"`)) : target(c, 'm', key, f);
  if (unparen(f.expression).kind === K.ThisKeyword) exits(fe, n, `the method "${key}" is called`);
  fe.arity(n, key, d.sig);
  const pre: string[] = [];
  const recv = receiver(fe, f.expression, pre, n.arguments);
  const code = fe.callCode(n, d.rust, d.sig, true, recv);
  return { code: pre.length ? `{ ${pre.join(' ')} ${code} }` : code, ty: d.sig.ret };
}

/** `super(…)`: the parent's constructor on the same object and, after it, this class's field initializers. */
function superCtor(fe: FnEmitter, n: ts.CallExpression): Ex {
  const s = fe.ctor;
  const c = fe.cls;
  if (!s || !c) return fail(n, 'TSN006', '`super(…)` is only allowed in the constructor of a subclass');
  if (c.error) return superError(fe, n, c);
  // Store's constructor does nothing natively; the field initializers already ran at the start of the constructor
  // (`super()` is its first statement, TSN151), as they do in JavaScript right after it.
  if (c.isStore) return { code: '()', ty: 'void' };
  const p = c.parent!;
  fe.arity(n, 'super', p.init);
  const callCode = fe.callCode(n, p.rustInit, p.init, true, 'this');
  s.beforeSuper = false;
  for (let k: Class | undefined = p; k; k = k.parent) for (const f of k.fields) s.assigned.add(storeKey(f));
  return { code: `{ ${callCode}; ${initializers(fe, c)} }`, ty: 'void' };
}

/** The field initializers of `c`, in order (each one sees the previous ones, as in JS). */
export function initializers(fe: FnEmitter, c: Class): string {
  const s = fe.ctor!;
  const out: string[] = [];
  // A field without a value is undefined (its cell's initial value): only an optional one can be read like that (the
  // others get their value in the constructor body, and until then they do not count as assigned).
  for (const f of c.fields) {
    if (!f.init) continue;
    // A table starts empty: `new Table<Coin>('id')` only names its row type and key, which its type already has.
    if (isTable(f.ty) && isNewTable(unparen(f.init))) {
      useTable();
      out.push(`{ let tsn_v: ${rustTy(f.ty)} = TsnTable::new(); ${put(fe, 'this', f, 'tsn_v')} }`);
      s.assigned.add(storeKey(f));
      continue;
    }
    out.push(`{ let tsn_v: ${rustTy(f.ty)} = ${isCollectionField(f.ty) ? fe.value(f.init, f.ty) : fe.keep(f.init, f.ty)}; ${put(fe, 'this', f, 'tsn_v')} }`);
    s.assigned.add(storeKey(f));
  }
  return out.join(' ');
}

/** Writes field `f` of `recv` (in the constructor of an error class, the TsnErr being created). */
function put(fe: FnEmitter, recv: string, f: Field, v: string): string {
  if (fe.ctor?.error) return `tsn_e.set_field(${JSON.stringify(f.key)}, ${aArg(f.ty, v)});`;
  return `(${recv}).tsn_set_${f.rust}(${v});`;
}

/** Reads field `f` of `recv` (or of the TsnErr being created). */
function reads(fe: FnEmitter, recv: string, f: Field): string {
  if (fe.ctor?.error) return fromArg(f.ty, `tsn_e.field(${JSON.stringify(f.key)})`);
  return `${recv}.tsn_get_${f.rust}()`;
}

/** The Rust function that creates the TsnErr of a custom error class (its constructor). */
export function rustErr(c: Class): string {
  return `tsn_k_${c.name}__err`;
}

/** `&["C", "Parent", …]`: the class and its own ancestors (for `instanceof`). */
function stringOf(c: Class): string {
  const ns: string[] = [];
  for (let k: Class | undefined = c; k; k = k.parent) ns.push(JSON.stringify(k.name));
  return `&[${ns.join(', ')}]`;
}

/** A value of type t (number, boolean, string or an optional of one) as a TsnArg. */
export function aArg(t: Ty, code: string): string {
  const one = (u: Ty, x: string) => (u === 'f64' ? `TsnArg::F(${x})` : u === 'i32' ? `TsnArg::I(${x})` : u === 'bool' ? `TsnArg::B(${x})` : `TsnArg::S(${x})`);
  if (!isOpt(t)) return one(t, code);
  if (t.u && t.n) return `(match ${code} { TsnNu::Val(tsn_x) => ${one(t.opt, 'tsn_x')}, TsnNu::Undef => TsnArg::U, TsnNu::Null => TsnArg::N })`;
  return `(match ${code} { Some(tsn_x) => ${one(t.opt, 'tsn_x')}, None => TsnArg::${t.n ? 'N' : 'U'} })`;
}

/** A TsnArg (a reference) as a value of type t. */
export function fromArg(t: Ty, code: string): string {
  const pat = (u: Ty) => (u === 'f64' ? 'TsnArg::F(tsn_x)' : u === 'i32' ? 'TsnArg::I(tsn_x)' : u === 'bool' ? 'TsnArg::B(tsn_x)' : 'TsnArg::S(tsn_x)');
  const val = (u: Ty) => (u === 'str' ? 'tsn_x.clone()' : '*tsn_x');
  if (!isOpt(t)) return `(match ${code} { ${pat(t)} => ${val(t)}, _ => tsn_no_value() })`;
  const arms = [`${pat(t.opt)} => ${optSome(t, val(t.opt))}`];
  if (t.u) arms.push(`TsnArg::U => ${optNone(t, 'u')}`);
  if (t.n) arms.push(`TsnArg::N => ${optNone(t, 'n')}`);
  return `(match ${code} { ${arms.join(', ')}, _ => tsn_no_value() })`;
}

/**
 * `super(…)` in an error class: the JS one (`super(message)` creates the TsnErr with the JS class it descends from)
 * or that of another custom error class (its function, and the class becomes this one). Then, the initializers.
 */
function superError(fe: FnEmitter, n: ts.CallExpression, c: Class): Ex {
  const s = fe.ctor!;
  s.beforeSuper = false;
  let create: string;
  if (c.parent) {
    fe.arity(n, 'super', c.parent.init);
    create = `tsn_e = ${fe.callCode(n, rustErr(c.parent), c.parent.init)}; tsn_e.set_class(${JSON.stringify(c.name)}, ${stringOf(c)});`;
    for (let k: Class | undefined = c.parent; k; k = k.parent) for (const f of k.fields) s.assigned.add(storeKey(f));
  } else {
    const a = n.arguments;
    if (a.length > 1) fail(a[1], 'TSN049', 'the options argument of an error (`{ cause }`) is not supported yet');
    let m = 'None';
    if (a.length === 1) {
      const t = fe.recvType(a[0]);
      if (t === 'str') m = `Some(${fe.want(a[0], 'str')})`;
      else if (isOpt(t) && t.opt === 'str' && !t.n) m = fe.want(a[0], t);
      else fail(a[0], 'TSN013', `the message of an error is a string (or \`string | undefined\`), not ${t === undefined ? 'this' : tyName(t)}`);
    }
    create = `tsn_e = TsnErr::custom(TsnErrKind::${c.error!.base}, ${m}, ${JSON.stringify(c.name)}, ${stringOf(c)});`;
  }
  return { code: `{ ${create} ${initializers(fe, c)} }`, ty: 'void' };
}

/** `throw new E(…)` with E a custom error class: its function creates the TsnErr (the one that is thrown). */
export function ownError(fe: FnEmitter, x: ts.NewExpression | ts.CallExpression): string | undefined {
  const f = unparen(x.expression);
  if (!ts.isIdentifier(f) || fe.lookup(f.text)) return undefined;
  const c = fe.classes.get(f.text);
  if (!c?.error) return undefined;
  if (ts.isCallExpression(x)) return fail(x, 'TSN013', `a class is called with \`new\`: \`new ${c.name}(…)\``);
  if (c.isAbstract) return fail(x, 'TSN013', `${c.name} is abstract: it cannot be instantiated`);
  const call = (x.arguments ? x : Object.create(x, { arguments: { value: ts.factory.createNodeArray([]) } })) as unknown as ts.CallExpression;
  fe.arity(call, c.name, c.init);
  return fe.callCode(call, rustErr(c), c.init);
}

/** The custom error class of a narrowed `catch (e)` (`e instanceof E`, or `(e as E)`), if it is one. */
export function errorClass(fe: FnEmitter, e: ts.Expression): Class | undefined {
  let x = unparen(e);
  if (ts.isAsExpression(x) && ts.isTypeReferenceNode(x.type) && ts.isIdentifier(x.type.typeName)) {
    const c = fe.classes.get(x.type.typeName.text);
    if (c?.error) return c;
    x = unparen(x.expression);
  }
  const name = checker()?.getTypeAtLocation(x).getSymbol()?.getName();
  const c = name ? fe.classes.get(name) : undefined;
  return c?.error ? c : undefined;
}

/** `e.field` of an error of a custom class (already narrowed): the field of the class or of an ancestor. */
export function errorField(fe: FnEmitter, c: Class, n: ts.PropertyAccessExpression, e: string): Ex | undefined {
  for (let k: Class | undefined = c; k; k = k.parent) {
    const f = k.fields.find((x) => x.key === n.name.text);
    if (f && f.key !== 'name') return { code: fromArg(f.ty, `${e}.field(${JSON.stringify(f.key)})`), ty: f.ty };
  }
  return undefined;
}

/** `new C(…)`: the class's `new` function (creates the instance with its tag and calls its constructor). */
export function newInstance(fe: FnEmitter, n: ts.NewExpression): Ex | undefined {
  const x = n.expression;
  if (!ts.isIdentifier(x) || fe.lookup(x.text)) return undefined;
  const c = fe.classes.get(x.text);
  if (!c) return undefined;
  if (c.error) return fe.noErrorValue(n);
  if (c.isAbstract) return fail(n, 'TSN013', `${c.name} is abstract: it cannot be instantiated`);
  if (n.typeArguments) fail(n, 'TSN011', 'classes are not generic');
  const call = (n.arguments ? n : Object.create(n, { arguments: { value: ts.factory.createNodeArray([]) } })) as unknown as ts.CallExpression;
  fe.arity(call, c.name, c.updated);
  return { code: fe.callCode(call, c.rustNew, c.updated), ty: { cls: c.name } };
}

/** `x.f = v`, `x.f op= v`, `x.s = v` (setter) as a statement. undefined if `e.left` is not a class member. */
export function assignMember(fe: FnEmitter, e: ts.BinaryExpression): string | undefined {
  const l = e.left as ts.PropertyAccessExpression;
  const isSuper = l.expression.kind === K.SuperKeyword;
  if (isSuper && !fe.cls?.parent) return fail(l, 'TSN006', '`super.x` needs a parent class');
  const c = isSuper ? fe.cls!.parent! : classOf(fe, l.expression);
  if (!c) return undefined;
  const key = l.name.text;
  // `super.f = v` with f a field is rejected by TypeScript (TS2855): only the parent's accessors remain.
  const f = isSuper ? undefined : fieldOf(c, key);
  const isThis = unparen(l.expression).kind === K.ThisKeyword || isSuper;
  const simple = e.operatorToken.kind === K.EqualsToken;
  const pre: string[] = [];
  const recv = isThis ? 'this' : receiver(fe, l.expression, pre, [e.right]);
  if (f) {
    if (isThis && !simple) readInCtor(fe, f, l);
    // An object being stored must be new (or a local variable, which is moved): TSN017 (`value`).
    if (simple) return `{ ${pre.join(' ')} let tsn_v: ${rustTy(f.ty)} = ${isCollectionField(f.ty) ? fe.value(e.right, f.ty) : fe.keep(e.right, f.ty)}; ${put(fe, recv, f, 'tsn_v')} }`;
    return `{ ${pre.join(' ')} let mut tsn_c: ${rustTy(f.ty)} = ${reads(fe, `(${recv})`, f)}; ${fe.assigns(e, 'tsn_c', f.ty)} ${put(fe, recv, f, 'tsn_c')} }`;
  }
  if (c.error) return fail(l, 'TSN062', `"${key}" is not a field of ${c.name}${key === 'message' ? ': set the message with `super(message)`' : ''}`);
  if (isThis) exits(fe, l, `the setter "${key}" is called`);
  const { get, set } = accessors(fe, c, key, l, isSuper, !simple);
  const ty = set.sig.params[0].ty;
  addCall(fe.self, set.sig);
  if (!simple) addCall(fe.self, get.sig);
  const callsSet = (v: string) => `${fe.completedCall(l, set.sig, `${set.rust}(${recv}, ${v})`, true)};`;
  if (simple) return `{ ${pre.join(' ')} let tsn_v: ${rustTy(ty)} = ${fe.keep(e.right, ty)}; ${callsSet('tsn_v')} }`;
  const readCode = fe.completedCall(l, get.sig, `${get.rust}(${recv})`, true);
  return `{ ${pre.join(' ')} let mut tsn_c: ${rustTy(ty)} = ${readCode}; ${fe.assigns(e, 'tsn_c', ty)} ${callsSet('tsn_c')} }`;
}

/**
 * `x.f++`, `--x.f` on a numeric field (or accessor) of an instance: as a statement (`value` false) or as an
 * expression, worth the previous value (`x.f++`) or the new one (`++x.f`), as in JS. The receiver is evaluated once.
 */
export function incrementMember(fe: FnEmitter, e: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, value = false): Ex | undefined {
  const l = e.operand as ts.PropertyAccessExpression;
  const isSuper = l.expression.kind === K.SuperKeyword;
  const c = isSuper ? fe.cls?.parent : classOf(fe, l.expression);
  if (!c) return undefined;
  const key = l.name.text;
  const op = e.operator === K.PlusPlusToken ? '+' : '-';
  const f = isSuper ? undefined : fieldOf(c, key);
  const acc = f ? undefined : accessors(fe, c, key, l, isSuper, true);
  const t = f ? f.ty : acc!.get.sig.ret;
  if (t !== 'i32' && t !== 'f64') return fail(e, 'TSN013', `${op}${op} needs a number, not ${tyName(t)}`);
  // On an i32 it wraps like `++` on an i32 variable (documented difference beyond 2^31).
  const updated = t === 'i32' ? `tsn_c.${op === '+' ? 'wrapping_add' : 'wrapping_sub'}(1_i32)` : `(tsn_c ${op} 1_f64)`;
  const isThis = unparen(l.expression).kind === K.ThisKeyword || isSuper;
  const pre: string[] = [];
  const recv = isThis ? 'this' : receiver(fe, l.expression, pre, []);
  const end = !value ? '' : ts.isPrefixUnaryExpression(e) ? ' tsn_n' : ' tsn_c';
  let readCode: string;
  let putEntry: string;
  if (f) {
    if (isThis) readInCtor(fe, f, l);
    readCode = reads(fe, `(${recv})`, f);
    putEntry = put(fe, recv, f, 'tsn_n');
  } else {
    if (isThis) exits(fe, l, `the accessor "${key}" is used`);
    const { get, set } = acc!;
    addCall(fe.self, get.sig);
    addCall(fe.self, set.sig);
    readCode = fe.completedCall(l, get.sig, `${get.rust}(${recv})`, true);
    putEntry = `${fe.completedCall(l, set.sig, `${set.rust}(${recv}, tsn_n)`, true)};`;
  }
  return { code: `{ ${pre.join(' ')} let tsn_c: ${t} = ${readCode}; let tsn_n: ${t} = ${updated}; ${putEntry}${end} }`, ty: value ? t : 'void' };
}

/**
 * The getter and setter of `key` for `x.f op= v` or `x.f++`: those of the static class of `x` (dispatched), or with
 * `super.f` those of the parent class, without dispatch (the implementation the parent's prototype sees, as in JS).
 */
function accessors(fe: FnEmitter, c: Class, key: string, at: ts.Node, isSuper: boolean, withGet: boolean): { get: { sig: Sig; rust: string }; set: { sig: Sig; rust: string } } {
  if (!isSuper) return { set: target(c, 'set', key, at), get: withGet ? target(c, 'get', key, at) : (undefined as never) };
  const set = resolver(c, 'set', key);
  if (!set || set.isAbstract) return fail(at, 'TSN061', `"super.${key} = …" ${set === undefined ? `needs an accessor "${key}" in ${c.name}` : `throws a TypeError in JavaScript (the accessor of ${c.name} has no setter)`}`);
  if (!withGet) return { set, get: undefined as never };
  const get = resolver(c, 'get', key);
  if (!get || get.isAbstract) return fail(at, 'TSN061', `"super.${key}" reads undefined in JavaScript (the accessor of ${c.name} has no getter)`);
  return { get, set };
}

/** `x instanceof C` with `x` an instance (or an optional of one): the tag is among those of C and its descendants. */
export function instanceOfClass(fe: FnEmitter, n: ts.BinaryExpression): Ex | undefined {
  const r = unparen(n.right);
  const c = ts.isIdentifier(r) && !fe.lookup(r.text) ? fe.classes.get(r.text) : undefined;
  if (!c) return undefined;
  if (c.error) return undefined;
  const l = fe.ex(n.left);
  const t = isOpt(l.ty) ? l.ty.opt : l.ty;
  if (!isCls(t)) return fail(n.left, 'TSN013', `${tyName(l.ty)} is never an instance of ${c.name}`);
  const lc = fe.classes.get(t.cls);
  if (!lc || lc.root !== c.root) return { code: `{ let _ = &${l.code}; false }`, ty: 'bool' };
  const tags = subtree(c).map((k) => k.tag).join(' | ');
  if (!isOpt(l.ty)) return { code: `matches!(${l.code}.tsn_tag, ${tags})`, ty: 'bool' };
  const pat = l.ty.u && l.ty.n ? 'TsnNu::Val(tsn_x)' : 'Some(tsn_x)';
  return { code: `(match &${l.code} { ${pat} => matches!(tsn_x.tsn_tag, ${tags}), _ => false })`, ty: 'bool' };
}

/** `a === b` / `a !== b` between instances (or optionals of instances): identity, as in JS. */
export function identity(fe: FnEmitter, n: ts.BinaryExpression): Ex | undefined {
  const lit = (x: ts.Expression) => {
    const y = unparen(x);
    return y.kind === K.NullKeyword || (ts.isIdentifier(y) && y.text === 'undefined');
  };
  if (lit(n.left) || lit(n.right)) return undefined;
  const tl = fe.recvType(n.left) ?? fe.ex(n.left).ty;
  const tr = fe.recvType(n.right) ?? fe.ex(n.right).ty;
  const unwrapOpt = (t: Ty) => (isOpt(t) ? t.opt : t);
  if (!isCls(unwrapOpt(tl)) && !isCls(unwrapOpt(tr))) return undefined;
  const cl = isCls(unwrapOpt(tl)) ? fe.classes.get((unwrapOpt(tl) as ClsTy).cls) : undefined;
  const cr = isCls(unwrapOpt(tr)) ? fe.classes.get((unwrapOpt(tr) as ClsTy).cls) : undefined;
  if (!cl || !cr || cl.root !== cr.root) return fail(n, 'TSN013', `${tyName(tl)} and ${tyName(tr)} are never the same object`);
  const neg = n.operatorToken.kind === K.ExclamationEqualsEqualsToken;
  const base: ClsTy = { cls: cl.root.name };
  const u = (isOpt(tl) && tl.u) || (isOpt(tr) && tr.u);
  const nn = (isOpt(tl) && tl.n) || (isOpt(tr) && tr.n);
  const t: Ty = u || nn ? { opt: base, u, n: nn } : base;
  const code = `(${fe.want(n.left, t)}).tsn_ident(&${fe.want(n.right, t)})`;
  return { code: neg ? `(!${code})` : `(${code})`, ty: 'bool' };
}

/** `x.f` as a condition (`if (x.next)`): exact on an optional instance (an object is always truthy). */
export function isNull(t: Ty, code: string): string {
  return isOpt(t) ? optIs(t, code, 'maybeNull') : 'false';
}

// --------------------------------------------------------------------------------------------------- function bodies

/** A Rust function emitted by FnEmitter: the constructor (init) or a method, getter, setter or static method. */
export type Body = {
  sig: Sig;
  rust: string;
  cls: Class;
  /** Takes `this: &Rc<Root>` as its first parameter. */
  recv: boolean;
  /** Parameters are declared without applying their default values (the implicit constructor passes them as is). */
  noDefaults?: boolean;
  emit: (fe: FnEmitter) => void;
  /** The constructor of a custom error class: returns the TsnErr it creates. */
  error?: boolean;
  /** The last statement of the body (for the end of the function, as in emitRust). */
  latest?: ts.Statement;
  /** The statements of a method body (for `inlined`). */
  statements?: readonly ts.Statement[];
  at: ts.Node;
};

/** `this.f = …;` as a statement: the field that receives a value (for the constructor state). */
function thisAssignment(st: ts.Statement, c: Class): string | undefined {
  if (!ts.isExpressionStatement(st)) return undefined;
  const e = unparen(st.expression);
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== K.EqualsToken || !ts.isPropertyAccessExpression(e.left)) return undefined;
  if (unparen(e.left.expression).kind !== K.ThisKeyword) return undefined;
  const f = fieldOf(c, e.left.name.text);
  return f ? storeKey(f) : undefined;
}

export function bodies(classes: Classes): Body[] {
  const out: Body[] = [];
  for (const c of classes.values()) {
    if (c.error) {
      out.push(errorBody(c));
      continue;
    }
    const ctor = c.ctor;
    out.push({
      sig: c.init,
      rust: c.rustInit,
      cls: c,
      recv: true,
      noDefaults: !ctor && !!c.parent,
      at: ctor ?? c.decl.name ?? c.decl,
      latest: undefined,
      emit: (fe) => {
        fe.cls = c;
        fe.ctor = { cls: c, assigned: new Set(), beforeSuper: !!c.parent };
        if (!c.parent) {
          const ini = initializers(fe, c);
          if (ini) fe.line(ini);
        }
        if (!ctor) {
          if (c.parent) {
            const p = c.parent;
            let callCode = `${p.rustInit}(this${c.init.params.map((q) => `, ${ident(q.name)}`).join('')})`;
            addCall(fe.self, p.init);
            callCode = fe.completedCall(c.decl, p.init, callCode, true);
            for (let k: Class | undefined = p; k; k = k.parent) for (const f of k.fields) fe.ctor.assigned.add(storeKey(f));
            fe.line(`${callCode};`);
            const ini = initializers(fe, c);
            if (ini) fe.line(ini);
          }
          return;
        }
        for (const st of ctor.body!.statements) {
          fe.stmt(st);
          const k = thisAssignment(st, c);
          if (k) fe.ctor.assigned.add(k);
        }
      },
    });
    for (const m of c.methods) {
      if (m.isAbstract) continue;
      const body = (m.decl as ts.MethodDeclaration).body!;
      out.push({
        sig: m.sig,
        rust: m.rust,
        cls: c,
        recv: m.typ !== 'static',
        at: m.decl.name,
        latest: body.statements[body.statements.length - 1],
        statements: body.statements,
        emit: (fe) => {
          fe.cls = m.typ === 'static' ? undefined : c;
          body.statements.forEach((st) => fe.stmt(st));
        },
      });
    }
  }
  return out;
}

/**
 * The constructor of a custom error class as a function returning the TsnErr: the arguments (to recreate the
 * error in JS), `super(…)`, the initializers and the body, with the fields in the TsnErr itself.
 */
function errorBody(c: Class): Body {
  const ctor = c.ctor;
  return {
    sig: c.init,
    rust: rustErr(c),
    cls: c,
    recv: false,
    error: true,
    noDefaults: !ctor && !!c.parent,
    at: ctor ?? c.decl.name ?? c.decl,
    emit: (fe) => {
      fe.cls = c;
      fe.ctor = { cls: c, assigned: new Set(), beforeSuper: true, error: true };
      if (!ctor) {
        let create: string;
        if (c.parent) {
          let callCode = `${rustErr(c.parent)}(${c.init.params.map((q) => ident(q.name)).join(', ')})`;
          addCall(fe.self, c.parent.init);
          callCode = fe.completedCall(c.decl, c.parent.init, callCode, true);
          create = `tsn_e = ${callCode}; tsn_e.set_class(${JSON.stringify(c.name)}, ${stringOf(c)});`;
        } else {
          create = `tsn_e = TsnErr::custom(TsnErrKind::${c.error!.base}, message.clone(), ${JSON.stringify(c.name)}, ${stringOf(c)});`;
        }
        fe.line(create);
        const ini = initializers(fe, c);
        if (ini) fe.line(ini);
        return;
      }
      for (const st of ctor.body!.statements) {
        fe.stmt(st);
        const k = thisAssignment(st, c);
        if (k) fe.ctor.assigned.add(k);
      }
    },
  };
}

/** The arguments of a call to an error class constructor, as TsnArg (before default values). */
export function errorArgs(sig: Sig): string {
  return `let tsn_args: Vec<TsnArg> = vec![${sig.params.map((p) => aArg(p.ty, isCopy(p.ty) ? ident(p.name) : `${ident(p.name)}.clone()`)).join(', ')}];`;
}

/** `pub fn tsn_k_C__new(…) -> Rc<Root>`: creates the instance with C's tag and calls its constructor. */
export function newOf(c: Class): string[] {
  if (c.error || c.isAbstract) return [];
  const r = c.root;
  const throws = c.init.throws === true;
  const T = rustTy({ cls: c.name });
  const ps = c.init.params.map((p) => `${ident(p.name)}: ${rustParamTy(p.ty)}`).join(', ');
  const args = c.init.params.map((p) => `, ${ident(p.name)}`).join('');
  return [
    `pub fn ${c.rustNew}(${ps}) -> ${throws ? `Result<${T}, TsnErr>` : T} {`,
    `    let this: ${T} = ::std::rc::Rc::new(${r.name}::tsn_new(${c.tag}));`,
    ...(r.cyclic ? ['    tsn_cycles_register(&this);'] : []),
    `    ${c.rustInit}(&this${args})${throws ? '?' : ''};`,
    `    ${throws ? 'Ok(this)' : 'this'}`,
    '}',
    '',
  ];
}
