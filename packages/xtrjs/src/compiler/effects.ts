// Stores (store.ts): which fields each public member of a store reads and writes, so that the runtime core
// (store/index.cjs) notifies only the subscribers whose selectors read something that changed; and which parameters of
// an exported function are stores (the call is one action on them).
//
// Each field is a bit (the field `i`, in declaration order, is `1 << min(i, 30)`: from the field 31 on they share the
// last one). The analysis is syntactic, on the body of each member with its inner functions, and follows `this.#m()`,
// `this.m()` and accessors until nothing changes (members may call each other).
//
// The direction of its errors matters: a write reported that does not happen only costs a selector run, but a read or
// a write missed leaves a screen stale. So whatever it does not recognise reads and writes the field (a doubt), and
// whatever lets `this` escape reads and writes every field. A name that stands for the field or a part of it (a local
// `const`, a `for…of` variable, a callback parameter of `map`, `find`, `reduce`…) is followed: its uses count as uses of
// that part, so a getter that sums the prices of a list of records only reads it. "Sure" (a selector that calls the
// member is an error) is about the kind of write, not the path: a sure write inside an `if`, a loop or a callback still
// makes the member sure.
// But a write inside a closure that may run later (after the member, from another place) is not sure: only one passed
// inline to a synchronous library method (`forEach`, `map`, `sort`…) or a local function only called in the member runs
// during it.
//
// Instances are shared: two fields (or a field and a parameter) may hold the same instance of another class, and a
// change through one is seen through the other. So any use of a field that may hold an instance (other than assigning
// it), and any member with a parameter that may hold one, reads and writes all those fields, not sure. If one of the
// classes it may reach (subclasses included) may keep a function, that function may be a closure over `this`, and it
// reads and writes every field.
import ts from 'typescript';
import type { StoreMeta } from '../../store/index.d.cts';
import type { Class, Classes } from './classes.ts';
import { checker, type ExportedFn } from './emit.ts';
import { isArr, isCls, isFn, isList, isMap, isOpt, isRec, isScalar, isSet, isTable, isTup, isUni, type Ty } from './types.ts';

const K = ts.SyntaxKind;

/** Every field (bits 0 to 30). */
export const ALL = 0x7fffffff;

/** Methods that change their receiver, by kind of receiver; `Date` also changes with each `set…`. */
const MUTATES_LIST = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
const MUTATES_TYPED = new Set([...MUTATES_LIST, 'set']);
const MUTATES_COLLECTION = new Set(['set', 'add', 'delete', 'clear']);

/** Methods that only read their receiver. */
const QUERIES_LIST = new Set([
  'at', 'concat', 'entries', 'every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flat', 'flatMap', 'forEach', 'includes', 'indexOf',
  'join', 'keys', 'lastIndexOf', 'map', 'reduce', 'reduceRight', 'slice', 'some', 'toReversed', 'toSorted', 'toSpliced', 'toString', 'values', 'with',
]);
const QUERIES_COLLECTION = new Set(['get', 'has', 'forEach', 'keys', 'values', 'entries']);
/** Queries whose result is a number, a boolean or a string, and that call nothing: nothing of the receiver comes out. */
const SCALAR_RESULT = new Set(['includes', 'indexOf', 'lastIndexOf', 'has', 'join', 'toString']);

/** Methods that call their callback before they return (on an array, a typed array, a Map or a Set). */
const RUNS_CALLBACK = new Set(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'some', 'sort', 'toSorted']);
const COLLECTIONS = new Set(['Array', 'ReadonlyArray', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'Float64Array', 'Float32Array', 'Int32Array', 'Int16Array', 'Int8Array', 'Uint32Array', 'Uint16Array', 'Uint8Array', 'Uint8ClampedArray']);

/** What a piece of code does with the fields: masks read and written, and whether some write is sure. */
type Effect = { reads: number; writes: number; sure: boolean };
/**
 * A member's own effect and the members it calls (`m:name`, `get:name`, `set:name`, also of #private members), each
 * with whether some call runs during the member (only then can the callee's sure write make this one sure).
 */
type Own = Effect & { calls: Map<string, boolean> };
/** What the analysis of a member needs from its class. */
type Context = { c: Class; bits: Map<string, number>; held: Set<string>; shared: number };

/** The bit of the field `i` (in declaration order) in the masks; from the 31st field on, they share the last one. */
export const bit = (i: number) => 1 << Math.min(i, 30);

/** A value that cannot hold a part of the field: a number, a boolean, a string or an enum (also optional). */
function scalar(t: Ty | undefined): boolean {
  if (isOpt(t)) return scalar(t.opt);
  return isScalar(t) || t === 'str';
}

/** Everything the collection holds is a scalar (so a copy, an element or a callback argument cannot reach the field). */
function contentsScalar(t: Ty | undefined): boolean {
  if (isList(t)) return scalar(t.list);
  if (isArr(t)) return true;
  if (isSet(t)) return scalar(t.set);
  if (isMap(t)) return scalar(t.map) && scalar(t.val);
  return t === 'date';
}

/** Each type inside `t`: itself, its elements, keys and values, record fields, tuple items, variants (not functions' parameters). */
function parts(t: Ty, out: Ty[] = [], seen: Set<Ty> = new Set()): Ty[] {
  if (seen.has(t)) return out;
  seen.add(t);
  out.push(t);
  const inner: Ty[] = isOpt(t) ? [t.opt] : isList(t) ? [t.list] : isSet(t) ? [t.set] : isMap(t) ? [t.map, t.val] : isRec(t) ? t.fields.map((f) => f.ty) : isTup(t) ? t.tup : isUni(t) ? t.vars : [];
  for (const x of inner) parts(x, out, seen);
  return out;
}

const holdsFunction = (t: Ty) => parts(t).some(isFn);
/** The classes whose instances `t` may hold. */
const classesIn = (t: Ty) => parts(t).flatMap((x) => (isCls(x) ? [x.cls] : []));

/** `t` without its optional: a part read with `?.`, after `!` or after narrowing (the checker allows nothing else). */
const bare = (t: Ty | undefined): Ty | undefined => (isOpt(t) ? t.opt : t);

/** The type of each element of a list or a typed array; undefined for anything else. */
function itemOf(t: Ty | undefined): Ty | undefined {
  if (isList(t)) return t.list;
  if (isArr(t)) return t.arr === 'f64' || t.arr === 'f32' || t.arr === 'u32' ? 'f64' : 'i32';
  return undefined;
}

/** The type of `x[i]` on a `t`; undefined if unknown. */
function elementOf(t: Ty | undefined, index: ts.Expression): Ty | undefined {
  if (isList(t) || isArr(t)) return itemOf(t);
  if (t === 'str') return 'str';
  if (isTup(t) && ts.isNumericLiteral(index)) return t.tup[Number(index.text)];
  if (isRec(t) && ts.isStringLiteral(index)) return t.fields.find((f) => f.name === index.text)?.ty;
  return undefined;
}

/** The type of `x.name` on a `t` (not a method call); undefined if unknown. */
function propertyOf(t: Ty | undefined, name: string): Ty | undefined {
  if (name === 'length' && (isList(t) || isArr(t) || isTup(t) || t === 'str')) return 'i32';
  if (name === 'size' && (isMap(t) || isSet(t) || isTable(t))) return 'i32';
  if (isRec(t)) return t.fields.find((f) => f.name === name)?.ty;
  if (isUni(t) && name === t.tag) return 'str';
  return undefined;
}

/** The element a `for…of` gives for a `t`. */
function iteratedOf(t: Ty | undefined): Ty | undefined {
  if (isList(t) || isArr(t)) return itemOf(t);
  if (isSet(t)) return t.set;
  if (isMap(t)) return { tup: [t.map, t.val] };
  if (t === 'str') return 'str';
  return undefined;
}

/** What `values()`, `keys()` and `entries()` give on a `t`, as a list of what each turn of a `for…of` gives. */
function viewOf(t: Ty | undefined, name: string): Ty | undefined {
  const key: Ty | undefined = isList(t) || isArr(t) ? 'i32' : isMap(t) ? t.map : isSet(t) ? t.set : undefined;
  const val: Ty | undefined = isMap(t) ? t.val : isSet(t) ? t.set : itemOf(t);
  if (key === undefined || val === undefined) return undefined;
  return { list: name === 'keys' ? key : name === 'values' ? val : { tup: [key, val] } };
}

function mutates(t: Ty | undefined, name: string): boolean {
  if (isList(t)) return MUTATES_LIST.has(name);
  if (isArr(t)) return MUTATES_TYPED.has(name);
  if (isMap(t) || isSet(t)) return MUTATES_COLLECTION.has(name);
  return t === 'date' && name.startsWith('set');
}

function queries(t: Ty | undefined, name: string): boolean {
  if (isList(t) || isArr(t)) return QUERIES_LIST.has(name);
  if (isMap(t) || isSet(t)) return QUERIES_COLLECTION.has(name);
  return t === 'date' && (name.startsWith('get') || name.startsWith('to') || name === 'valueOf');
}

/** The receiver itself, as a callback's parameter (`(x, i, xs) => …`). */
const SELF = 'self';
/**
 * What each parameter of the callback of `recv.name(cb, init?)` receives: a part of the receiver (its type), the receiver
 * itself, or undefined for something else (an index, or the accumulator when there is an initial value).
 */
function callbackParams(recv: Ty | undefined, name: string, withInit: boolean): (Ty | typeof SELF | undefined)[] | undefined {
  if (!RUNS_CALLBACK.has(name)) return undefined;
  const item = itemOf(recv);
  if (item !== undefined) {
    if (name === 'sort' || name === 'toSorted') return [item, item];
    if (name === 'reduce' || name === 'reduceRight') return [withInit ? undefined : item, item, undefined, SELF];
    return [item, undefined, SELF];
  }
  if (isMap(recv) && name === 'forEach') return [recv.val, recv.map, SELF];
  if (isSet(recv) && name === 'forEach') return [recv.set, recv.set, SELF];
  return undefined;
}

/** The operations and the queries of a table. */
const TABLE_WRITES = new Set(['set', 'patch', 'remove', 'clear', 'replaceAll']);
const TABLE_READS = new Set(['get', 'has', 'rows', 'pick']);

/** Queries whose result holds nothing of the receiver: a scalar, nothing, or what the callback returns (followed there). */
const FRESH_RESULT = new Set([...SCALAR_RESULT, 'some', 'every', 'findIndex', 'findLastIndex', 'forEach', 'map', 'flatMap']);
/** Queries that give a new collection with the receiver's elements (a copy: changing it does not change the field). */
const COPY_RESULT = new Set(['filter', 'slice', 'concat', 'toSorted', 'toReversed', 'toSpliced', 'with']);
/** Mutating methods that return their receiver. */
const RETURNS_RECEIVER = new Set(['sort', 'reverse', 'fill', 'copyWithin']);

const isAssignment = (k: ts.SyntaxKind) => k >= K.FirstAssignment && k <= K.LastAssignment;
const isStep = (n: ts.Node, x: ts.Node) =>
  (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && n.operand === x && (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken);
const isEquality = (k: ts.SyntaxKind) => k === K.EqualsEqualsEqualsToken || k === K.ExclamationEqualsEqualsToken || k === K.EqualsEqualsToken || k === K.ExclamationEqualsToken;
const isClosure = (n: ts.Node) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n);

/** `x` is inside a destructuring target (`[this.#a, b] = …`, `({ k: this.#a } = …)`, `for (this.#a of …)`). */
function inPattern(x: ts.Node): boolean {
  let n = x;
  for (;;) {
    const p = n.parent;
    if (ts.isParenthesizedExpression(p) || ts.isArrayLiteralExpression(p) || ts.isObjectLiteralExpression(p) || ts.isSpreadElement(p) || ts.isSpreadAssignment(p)) n = p;
    else if (ts.isPropertyAssignment(p) && p.initializer === n) n = p;
    else if (ts.isShorthandPropertyAssignment(p)) n = p;
    else break;
  }
  const p = n.parent;
  if (n !== x && ts.isBinaryExpression(p) && p.left === n && isAssignment(p.operatorToken.kind)) return true;
  return (ts.isForOfStatement(p) || ts.isForInStatement(p)) && p.initializer === n;
}

/** `x` (a mention of a name) is written: assigned, stepped or a destructuring target. */
function written(x: ts.Node): boolean {
  let n = x;
  while (ts.isParenthesizedExpression(n.parent)) n = n.parent;
  const p = n.parent;
  return (ts.isBinaryExpression(p) && p.left === n && isAssignment(p.operatorToken.kind)) || isStep(p, n) || inPattern(n);
}

/** `x`, an identifier, is the name a declaration gives (not a mention of one). */
function declares(x: ts.Identifier): boolean {
  const p = x.parent;
  return (
    ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) && p.name === x) ||
    ((ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) && p.name === x)
  );
}

/** `x`, an identifier, names something other than a variable: a property, a member, a label or a type. */
function notAName(x: ts.Identifier): boolean {
  const p = x.parent;
  if ((ts.isPropertyAccessExpression(p) && p.name === x) || (ts.isQualifiedName(p) && p.right === x)) return true;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) || ts.isPropertySignature(p)) && p.name === x) return true;
  if (ts.isBindingElement(p) && p.propertyName === x) return true;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return true;
  return ts.findAncestor(p, ts.isTypeNode) !== undefined;
}

/**
 * The mentions of the variable `name` inside `scope`, or undefined if another declaration there has the same name (the
 * analysis would not know which one a mention means) or the variable is written after its declaration.
 */
function mentions(name: ts.Identifier, scope: ts.Node): ts.Identifier[] | undefined {
  const out: ts.Identifier[] = [];
  let clear = true;
  const visit = (n: ts.Node) => {
    if (!clear) return;
    if (ts.isIdentifier(n) && n !== name && n.text === name.text && !notAName(n)) {
      if (declares(n) || written(n)) clear = false;
      else out.push(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(scope);
  return clear ? out : undefined;
}

/** Where the variable a declaration list gives is visible: its block or its `for`; undefined for `var`. */
function scopeOf(list: ts.VariableDeclarationList): ts.Node | undefined {
  if (!(list.flags & ts.NodeFlags.BlockScoped)) return undefined;
  const p = list.parent;
  return ts.isVariableStatement(p) ? p.parent : p;
}

const DOUBT: Effect = { reads: 1, writes: 1, sure: false };
const READ: Effect = { reads: 1, writes: 0, sure: false };
const EVERYTHING: Effect = { reads: ALL, writes: ALL, sure: false };

/** Receives what one use of a field does with it (for its own bit, 1 here; `ALL` for every field), and where it happens. */
type Emit = (e: Effect, at: ts.Node) => void;

/**
 * What a mention of a field (`this.#f`, of type `t`) does with it. It climbs through indices, properties, `!` and method
 * calls on the field's contents up to what uses the value, and follows the names that then stand for the field or a part
 * of it (a local `const`, a `for…of` variable, a callback's parameter): their uses count as uses of that part.
 */
function fieldUse(pa: ts.PropertyAccessExpression, t: Ty, emit: Emit): void {
  // A function in the field (also inside a record or a collection) may run any member's code: calling it, or letting it
  // out, reads and writes everything. Its parts are not followed.
  climb(pa, t, { copy: false, deep: false, escapes: holdsFunction(t), depth: 0 }, emit);
}

/**
 * `copy`: the value is a new collection with the field's elements (`filter`, `slice`, `values()`…): changing it does not
 * change the field, but changing one of its elements does. `deep`: it is a part of the field, not the field itself.
 */
type Where = { copy: boolean; deep: boolean; escapes: boolean; depth: number };

function climb(start: ts.Expression, t: Ty | undefined, at: Where, emit: Emit): void {
  let top: ts.Expression = start;
  let ty = t;
  let { copy, deep } = at;
  const { escapes } = at;
  // `top` is a slot (an element or a property) of a copy: assigning it does not change the field.
  let slot = false;
  const follow = (ty2: Ty | undefined, copy2: boolean) => {
    ty = ty2;
    copy = copy2;
    slot = false;
    deep = true;
  };
  for (;;) {
    const p = top.parent;
    if (ts.isParenthesizedExpression(p)) {
      top = p;
      continue;
    }
    if (ts.isNonNullExpression(p)) {
      top = p;
      ty = bare(ty);
      continue;
    }
    if (ts.isElementAccessExpression(p) && p.expression === top) {
      const from = copy;
      follow(elementOf(bare(ty), p.argumentExpression), false);
      slot = from;
      top = p;
      continue;
    }
    if (ts.isPropertyAccessExpression(p) && p.expression === top) {
      const recv = bare(ty);
      const name = p.name.text;
      const call = p.parent;
      if (!(ts.isCallExpression(call) && call.expression === p)) {
        const from = copy;
        follow(propertyOf(recv, name), false);
        slot = from;
        top = p;
        continue;
      }
      // A table (xtrjs/store): its operations surely write it, even when they change nothing; its queries only read it,
      // and what they give (rows, frozen and never written: TSN154) cannot reach it.
      if (isTable(recv)) return emit(TABLE_WRITES.has(name) ? { reads: 1, writes: 1, sure: true } : TABLE_READS.has(name) ? READ : DOUBT, call);
      const mut = mutates(recv, name);
      // It surely writes the field; if what it takes out may be a function, that may run any member's code.
      if (escapes) return emit(mut ? { reads: ALL, writes: ALL, sure: true } : EVERYTHING, call);
      // The callback's parameters stand for the receiver's elements (or the receiver).
      const params = callbackParams(recv, name, call.arguments.length > 1);
      const cb = call.arguments[0];
      if (params && cb) {
        if (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) {
          cb.parameters.forEach((q, i) => {
            const r = params[i];
            if (r === undefined) return;
            if (q.dotDotDotToken) return emit(DOUBT, q);
            bind(q.name, r === SELF ? recv : r, r === SELF && copy, cb, at, emit);
          });
        } else {
          emit(DOUBT, call); // the elements go to a function the analysis does not follow
        }
      }
      if (mut) {
        // Changing a copy does not change the field.
        emit(copy ? READ : { reads: 1, writes: 1, sure: true }, call);
        if (RETURNS_RECEIVER.has(name) || (isMap(recv) && name === 'set') || (isSet(recv) && name === 'add')) follow(recv, copy);
        else if (name === 'pop' || name === 'shift') follow({ opt: itemOf(recv)!, u: true, n: false }, false);
        else if (name === 'splice') follow(recv, true);
        else return;
      } else if (queries(recv, name)) {
        if (recv === 'date' || FRESH_RESULT.has(name) || ((name === 'reduce' || name === 'reduceRight') && call.arguments.length > 1)) return emit(READ, call);
        if (name === 'reduce' || name === 'reduceRight' || name === 'find' || name === 'findLast' || name === 'at') follow(itemOf(recv), false);
        else if (name === 'get' && isMap(recv)) follow(recv.val, false);
        else if (COPY_RESULT.has(name)) follow(recv, true);
        else if (name === 'values' || name === 'keys' || name === 'entries') follow(viewOf(recv, name), true);
        else return emit(DOUBT, call);
      } else {
        // A scalar (a string) has no methods that change it.
        return emit(scalar(recv) ? READ : DOUBT, call);
      }
      top = call;
      // A scalar result, or a copy of scalars, cannot reach the field.
      if (scalar(ty) || (copy && contentsScalar(bare(ty)))) return emit(READ, call);
      continue;
    }
    break;
  }
  const p = top.parent;
  if ((ts.isBinaryExpression(p) && p.left === top && isAssignment(p.operatorToken.kind)) || isStep(p, top)) {
    if (slot) return emit(READ, top);
    // `this.#f = v` replaces the value without reading it; on a part of it (`this.#f[i] = v`), `+=` or `++`, it reads it too.
    const replaces = ts.isBinaryExpression(p) && p.operatorToken.kind === K.EqualsToken && !deep;
    return emit({ reads: replaces ? 0 : 1, writes: 1, sure: true }, top);
  }
  if (inPattern(top) || ts.isDeleteExpression(p)) return emit(escapes ? EVERYTHING : DOUBT, top);
  if (escapes) return emit(EVERYTHING, top);
  if (ts.isCallExpression(p) && p.expression === top) return emit(EVERYTHING, top);
  if (scalar(ty)) return emit(READ, top);
  if (ts.isForOfStatement(p) && p.expression === top) {
    const it = iteratedOf(bare(ty));
    if (scalar(it)) return emit(READ, top);
    const list = p.initializer;
    const scope = ts.isVariableDeclarationList(list) && list.declarations.length === 1 ? scopeOf(list) : undefined;
    if (!scope || !ts.isVariableDeclarationList(list)) return emit(DOUBT, top);
    emit(READ, top);
    return bind(list.declarations[0].name, it, false, p, at, emit);
  }
  if (ts.isVariableDeclaration(p) && p.initializer === top && ts.isVariableDeclarationList(p.parent)) {
    const scope = scopeOf(p.parent);
    if (!scope) return emit(DOUBT, top);
    emit(READ, top);
    return bind(p.name, ty, copy, scope, at, emit);
  }
  // Compared, tested or dropped: nothing of it comes out.
  if (ts.isBinaryExpression(p) && isEquality(p.operatorToken.kind)) return emit(READ, top);
  if (ts.isPrefixUnaryExpression(p) && p.operator === K.ExclamationToken) return emit(READ, top);
  if (ts.isTypeOfExpression(p) || ts.isVoidExpression(p) || ts.isExpressionStatement(p)) return emit(READ, top);
  if ((ts.isIfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) && p.expression === top) return emit(READ, top);
  if (ts.isConditionalExpression(p) && p.condition === top) return emit(READ, top);
  // A copy of scalars (`[...this.#xs]`, `{ ...this.#point }`).
  if ((ts.isSpreadElement(p) || ts.isSpreadAssignment(p)) && (contentsScalar(bare(ty)) || flatRecord(bare(ty)))) return emit(READ, top);
  return emit(DOUBT, top);
}

/** A record whose fields are all scalars. */
const flatRecord = (t: Ty | undefined) => isRec(t) && t.fields.every((f) => scalar(f.ty));

/**
 * The name (or the names of a destructuring) a declaration or a callback's parameter gives to the field or a part of it,
 * of type `t`, visible in `scope`: each of its mentions is a use of that part. A scalar is a copy: reading it is all.
 */
function bind(name: ts.BindingName, t: Ty | undefined, copy: boolean, scope: ts.Node, at: Where, emit: Emit): void {
  if (scalar(t)) return emit(READ, name);
  if (at.depth > 16) return emit(DOUBT, name);
  const inner: Where = { ...at, depth: at.depth + 1 };
  if (ts.isIdentifier(name)) {
    const ms = mentions(name, scope);
    if (!ms) return emit(DOUBT, name);
    emit(READ, name);
    for (const m of ms) climb(m, t, { ...inner, copy, deep: true }, emit);
    return;
  }
  const u = bare(t);
  name.elements.forEach((el, i) => {
    if (ts.isOmittedExpression(el)) return;
    if (el.dotDotDotToken) return emit(DOUBT, el);
    if (ts.isObjectBindingPattern(name)) {
      const key = el.propertyName ?? el.name;
      if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return emit(DOUBT, el);
      return bind(el.name, propertyOf(u, key.text), false, scope, inner, emit);
    }
    bind(el.name, isTup(u) ? u.tup[i] : itemOf(u), false, scope, inner, emit);
  });
}

/**
 * A closure in a member's body runs during the member: inline to a synchronous library method, or a local function only
 * called. `ch`: the checker of the program the nodes belong to.
 */
function runsNow(fn: ts.Node, body: ts.Node, ch: ts.TypeChecker | undefined): boolean {
  const p = fn.parent;
  if (ts.isCallExpression(p) && p.arguments.some((a) => a === fn) && ts.isPropertyAccessExpression(p.expression) && RUNS_CALLBACK.has(p.expression.name.text)) {
    const t = ch?.getNonNullableType(ch.getTypeAtLocation(p.expression.expression));
    return !!t && (ch!.isArrayType(t) || COLLECTIONS.has(t.getSymbol()?.name ?? ''));
  }
  const name = ts.isFunctionDeclaration(fn) ? fn.name : ts.isVariableDeclaration(p) && p.initializer === fn && ts.isIdentifier(p.name) ? p.name : undefined;
  if (!name) return false;
  let calls = 0;
  let other = false;
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && n !== name && n.text === name.text) {
      // Called from the member's own code (not from another closure inside it, which may run later).
      const inner = ts.findAncestor(n.parent, (y) => y === body || isClosure(y));
      if (ts.isCallExpression(n.parent) && n.parent.expression === n && inner === body) calls++;
      else other = true;
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return calls > 0 && !other;
}

/** Whether `n`, inside `body`, is in a closure that may run after the member (its writes are then not sure). */
function laterIn(body: ts.Node, ch: ts.TypeChecker | undefined = checker()): (n: ts.Node) => boolean {
  const now = new Map<ts.Node, boolean>();
  return (n) => {
    for (let y = n.parent; y && y !== body; y = y.parent) {
      if (!isClosure(y)) continue;
      if (!now.has(y)) now.set(y, runsNow(y, body, ch));
      if (!now.get(y)) return true;
    }
    return false;
  };
}

/** The direct effect of one member's body (with its inner functions) and the members it calls. */
function ownEffect(x: Context, body: ts.Node): Own {
  const { c, bits } = x;
  const out: Own = { reads: 0, writes: 0, sure: false, calls: new Map() };
  const later = laterIn(body);
  const add = (e: Effect, b: number, at: ts.Node) => {
    out.reads |= e.reads === ALL ? ALL : e.reads ? b : 0;
    out.writes |= e.writes === ALL ? ALL : e.writes ? b : 0;
    out.sure ||= e.sure && !later(at);
  };
  const call = (k: string, at: ts.Node) => out.calls.set(k, (out.calls.get(k) ?? false) || !later(at));
  const all = (at: ts.Node) => add(EVERYTHING, ALL, at);
  const methods = new Map(c.methods.filter((m) => m.typ !== 'static').map((m) => [`${m.typ}:${m.key}`, m]));
  const visit = (n: ts.Node) => {
    if (n.kind === K.ThisKeyword) {
      const p = n.parent;
      if (!ts.isPropertyAccessExpression(p) || p.expression !== n) return all(n);
      const key = p.name.text;
      let top: ts.Node = p;
      while (ts.isParenthesizedExpression(top.parent)) top = top.parent;
      const up = top.parent;
      const f = c.fields.find((y) => y.key === key);
      if (f) {
        const b = bits.get(key)!;
        fieldUse(p, f.ty, (e, at) => add(e, b, at));
        // The instance it holds may be held by another field too: anything but replacing it may change what they read.
        const replaced = ts.isBinaryExpression(up) && up.left === top && up.operatorToken.kind === K.EqualsToken;
        if (x.held.has(key) && !replaced) add(DOUBT, x.shared, p);
        return;
      }
      if (methods.has(`m:${key}`)) {
        if (ts.isCallExpression(up) && up.expression === top) call(`m:${key}`, p);
        else all(p); // the method taken as a value: it runs later, with `this`
        return;
      }
      if (methods.has(`get:${key}`) || methods.has(`set:${key}`)) {
        if (inPattern(top) || ts.isDeleteExpression(up)) return all(p);
        const op = ts.isBinaryExpression(up) && up.left === top && isAssignment(up.operatorToken.kind) ? up.operatorToken.kind : undefined;
        // `this.x = v` only sets; `this.x += v` and `this.x++` get and set; anything else gets.
        if (op !== K.EqualsToken) call(`get:${key}`, p);
        if (op !== undefined || isStep(up, top)) call(`set:${key}`, p);
        if (ts.isCallExpression(up) && up.expression === top) all(p); // calls the value a getter returns
        return;
      }
      return all(p); // a member the analysis does not know
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return out;
}


/**
 * What each public member of the store `c` reads and writes (its own code and the members it calls). `classes`: those
 * of every file, to see whether the instances its fields and parameters may hold may keep a function (without them,
 * any instance counts as one that may).
 */
export function storeEffects(c: Class, classes?: Classes): StoreMeta {
  const bits = new Map(c.fields.map((f, i) => [f.key, bit(i)]));
  const methods = c.methods.filter((m) => m.typ !== 'static');
  // The fields that may hold an instance, and whether any class reachable from them or from a parameter may keep a function.
  const instances = (t: Ty) => classesIn(t).some((n) => !classes?.get(n)?.isStore);
  const heldFields = c.fields.filter((f) => instances(f.ty));
  let fn = false;
  const seen = new Set<string>();
  const queue = [...heldFields.map((f) => f.ty), ...methods.flatMap((m) => m.sig.params.map((p) => p.ty))].flatMap(classesIn);
  while (queue.length && !fn) {
    const n = queue.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    const k = classes?.get(n);
    if (!k) {
      fn = true;
      break;
    }
    if (k.isStore) continue;
    for (const h of k.root.all) {
      for (const f of h.fields) {
        if (holdsFunction(f.ty)) fn = true;
        queue.push(...classesIn(f.ty));
      }
    }
  }
  const held = heldFields.reduce((m, f) => m | bits.get(f.key)!, 0);
  const x: Context = { c, bits, held: new Set(heldFields.map((f) => f.key)), shared: fn ? ALL : held };
  const own = new Map<string, Own>();
  for (const m of methods) {
    const e: Own = m.decl.body ? ownEffect(x, m.decl.body) : { reads: ALL, writes: ALL, sure: false, calls: new Map() };
    // A parameter that may hold an instance: it may be the one a field holds.
    if (m.sig.params.some((p) => instances(p.ty))) {
      e.reads |= x.shared;
      e.writes |= x.shared;
    }
    own.set(`${m.typ}:${m.key}`, e);
  }
  // Until nothing changes: each member adds what the members it calls do.
  const total = new Map([...own].map(([k, e]) => [k, { reads: e.reads, writes: e.writes, sure: e.sure }]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const [k, e] of own) {
      const t = total.get(k)!;
      for (const [callee, now] of e.calls) {
        const y = total.get(callee);
        if (!y) continue;
        const reads = t.reads | y.reads;
        const writes = t.writes | y.writes;
        const sure = t.sure || (now && y.sure);
        if (reads !== t.reads || writes !== t.writes || sure !== t.sure) {
          Object.assign(t, { reads, writes, sure });
          changed = true;
        }
      }
    }
  }
  const out: StoreMeta = {};
  for (const m of c.methods) {
    if (m.typ === 'static' || m.key.startsWith('#')) continue;
    const k = `${m.typ}:${m.key}`;
    const t = total.get(k)!;
    out[k] = [t.reads, t.writes, t.sure ? 1 : 0];
  }
  return out;
}

/** The positions of the parameters of `f` that are stores (also optional ones); [] if none. For functions, not members. */
export function storeParams(f: ExportedFn, classes: Classes): number[] {
  const out: number[] = [];
  for (const [i, t] of f.params.entries()) {
    const u = isOpt(t) ? t.opt : t;
    if (isCls(u) && classes.get(u.cls)?.isStore) out.push(i);
  }
  return out;
}

/** The function a callee names (a function declaration with a body, or a `const` holding an arrow or a function expression). */
function functionOf(sym: ts.Symbol | undefined, ch: ts.TypeChecker): ts.FunctionLikeDeclaration | undefined {
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = ch.getAliasedSymbol(sym);
  for (const d of sym?.declarations ?? []) {
    if (ts.isFunctionDeclaration(d) && d.body) return d;
    if (ts.isVariableDeclaration(d) && d.initializer && ts.isVariableDeclarationList(d.parent) && d.parent.flags & ts.NodeFlags.Const) {
      const f = d.initializer;
      if (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) return f;
    }
  }
  return undefined;
}

/**
 * For each store parameter (positions `params`) of the exported function `name` of `sf`, 1 if the function surely changes
 * that store: during the call it calls on it a member or a setter that surely writes (its meta says so), or passes it to
 * a function of the program that does (recursion included). Anything else, also a write the analysis cannot be sure of,
 * gives 0: a selector may call the function, and it notifies nobody. `classes`: those of every file; `ch`: the checker of
 * the program `sf` belongs to.
 */
export function storeWrites(sf: ts.SourceFile, name: string, params: number[], classes: Classes, ch: ts.TypeChecker): (0 | 1)[] {
  const metas = new Map<string, StoreMeta>();
  const metaOf = (n: ts.Node): StoreMeta | undefined => {
    const t = ch.getNonNullableType(ch.getTypeAtLocation(n));
    const c = classes.get(t.getSymbol()?.name ?? '');
    if (!c?.isStore) return undefined;
    if (!metas.has(c.name)) metas.set(c.name, storeEffects(c, classes));
    return metas.get(c.name);
  };
  // Each (function, parameter): whether its own code surely writes, and the (function, parameter) it passes the store to.
  type Node = { sure: boolean; to: [ts.FunctionLikeDeclaration, number][] };
  const graph = new Map<ts.FunctionLikeDeclaration, Map<number, Node>>();
  const visit = (fn: ts.FunctionLikeDeclaration, i: number): Node => {
    let byParam = graph.get(fn);
    if (!byParam) graph.set(fn, (byParam = new Map()));
    const known = byParam.get(i);
    if (known) return known;
    const node: Node = { sure: false, to: [] };
    byParam.set(i, node);
    const prm = fn.parameters[i];
    const ms = prm && fn.body && ts.isIdentifier(prm.name) && !prm.dotDotDotToken ? mentions(prm.name, fn.body) : undefined;
    const meta = prm ? metaOf(prm) : undefined;
    const later = fn.body ? laterIn(fn.body, ch) : () => true;
    for (const m of ms ?? []) {
      if (later(m)) continue;
      let top: ts.Node = m;
      while (ts.isParenthesizedExpression(top.parent) || ts.isNonNullExpression(top.parent)) top = top.parent;
      const p = top.parent;
      if (ts.isPropertyAccessExpression(p) && p.expression === top && meta) {
        let up: ts.Node = p;
        while (ts.isParenthesizedExpression(up.parent)) up = up.parent;
        const q = up.parent;
        const key = p.name.text;
        if (ts.isCallExpression(q) && q.expression === up) node.sure ||= meta[`m:${key}`]?.[2] === 1;
        else if ((ts.isBinaryExpression(q) && q.left === up && isAssignment(q.operatorToken.kind)) || isStep(q, up)) node.sure ||= meta[`set:${key}`]?.[2] === 1;
      } else if (ts.isCallExpression(p) && p.expression !== top) {
        const j = p.arguments.indexOf(top as ts.Expression);
        const callee = functionOf(ch.getSymbolAtLocation(p.expression), ch);
        if (callee && j >= 0 && !p.arguments.slice(0, j).some(ts.isSpreadElement)) node.to.push([callee, j]);
      }
    }
    for (const [f, j] of node.to) visit(f, j);
    return node;
  };
  const fn = functionOf(ch.getExportsOfModule(ch.getSymbolAtLocation(sf)!).find((e) => e.name === name), ch);
  if (!fn) return params.map(() => 0);
  const roots = params.map((i) => visit(fn, i));
  // Until nothing changes: a parameter passed to one that surely writes surely writes too.
  const all = [...graph.values()].flatMap((m) => [...m.values()]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of all) {
      if (n.sure) continue;
      if (n.to.some(([f, j]) => graph.get(f)!.get(j)!.sure)) {
        n.sure = true;
        changed = true;
      }
    }
  }
  return roots.map((n) => (n.sure ? 1 : 0));
}
