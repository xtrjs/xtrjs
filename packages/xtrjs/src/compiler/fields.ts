// Class fields that are collections (Array, Map, Set or record): borrows without panics. See docs/language.md,
// «Collection fields».
//
// Design (with its cost if it turned out wrong, in the documentation):
// - The field lives in a `RefCell<Option<T>>` on the instance (Option: the value before the constructor, which is never
//   read, TSN060). An operation on it (`this.items.push(x)`, `this.items[i] = v`, `for (const x of this.items)`)
//   takes a borrow (`Ref` or `RefMut`) into a variable of a Rust block that contains only that operation.
// - A RefCell borrow fails (panics) if another incompatible one is taken while it lives: a write borrow with any
//   other. So that this never happens, the compiler looks at the code that runs while the borrow lives (the operation, its
//   arguments and callbacks, and the functions and methods they call, transitively) and rejects (TSN065) programs in
//   which that code can touch the same field in an incompatible way: writing it if the borrow is a read, or
//   touching it if it is a write. It is conservative: any instance of the hierarchy counts (it could be the same one).
// - A read that yields a value (`this.items[i]`, `this.items.length`, `this.pos.x`) takes and releases the borrow within the
//   expression itself: whatever comes after (another call in the same argument, the body of a loop) no longer sees it.
import ts from 'typescript';
import { type Field, type Class, type Classes, classOf, fieldOf, readInCtor } from './classes.ts';
import { checker, type FnEmitter, ident } from './emit.ts';
import { shares, fail, isArr, isCls, isList, isMap, isOpt, isRec, isSet, isTable, type Ty, tyName } from './types.ts';

const K = ts.SyntaxKind;

const unparen = (e: ts.Expression): ts.Expression => {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
};

/** A type that is stored in a field as a collection (borrows): Array, Map, Set, record or table. */
export function isCollection(t: Ty | undefined): boolean {
  return isList(t) || isMap(t) || isSet(t) || isRec(t) || isArr(t) || isTable(t);
}

/** Methods that mutate their receiver (Array, Map, Set, Table). */
const MUTATES = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'reverse', 'fill', 'sort', 'copyWithin', 'set', 'add', 'delete', 'clear', 'patch', 'remove', 'replaceAll']);

// ---------------------------------------------------------------------------------------------- the field and its key

/** The key of a field in its hierarchy: `Root.f` (or `Root.C#f` if it is private). */
function keyOf(f: Field): string {
  return `${f.cls.root.name}.${f.key.startsWith('#') ? `${f.cls.name}${f.key}` : f.key}`;
}

/** Analysis state for a program: the collection fields by their declaration, and the classes. */
let STATE: { byDecl: Map<ts.Node, Field>; classes: Classes; summaries: Map<ts.Node, Direct>; values?: ts.Node[] } | undefined;

/** At the start of each file: the collection fields of its classes. */
export function prepareFields(classes: Classes) {
  const byDecl = new Map<ts.Node, Field>();
  for (const c of classes.values()) {
    for (const f of c.fields) {
      if (!isCollection(f.ty)) continue;
      // A public field redeclared in a subclass is the same one (the one in the hierarchy's storage).
      byDecl.set(f.decl, fieldOf(c, f.key) ?? f);
    }
  }
  STATE = { byDecl, classes, summaries: new Map() };
}

/** `x.f` where `f` is a collection field of the class of `x` (or of `this`). */
export function collectionField(fe: FnEmitter, e: ts.Expression): { field: Field; recv: ts.Expression; cls: Class } | undefined {
  const x = unparen(e);
  if (!ts.isPropertyAccessExpression(x) || x.expression.kind === K.SuperKeyword) return undefined;
  if (fe.substitutes.has(x)) return undefined;
  const c = classOf(fe, x.expression);
  if (!c || c.error) return undefined;
  const f = fieldOf(c, x.name.text);
  if (!f || !isCollection(f.ty)) return undefined;
  return { field: f, recv: x.expression, cls: c };
}

/**
 * The root of a place inside a collection field: in `this.items[i]`, `this.pos.x`, `this.rows[i].pts[j]`, the
 * access `this.items` (`this.pos`, `this.rows`). undefined if the place does not come from one.
 */
export function fieldRoot(fe: FnEmitter, e: ts.Expression): ts.PropertyAccessExpression | undefined {
  let x = unparen(e);
  for (;;) {
    if (collectionField(fe, x)) return x as ts.PropertyAccessExpression;
    if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x)) x = unparen(x.expression);
    else return undefined;
  }
}

// ---------------------------------------------------------------------------------------------- effects

/** What a piece of code does directly: the collection fields it touches and what it calls. */
type Direct = { accesses: { key: string; writes: boolean; replaces: boolean; node: ts.Node }[]; addCall: ts.Node[] };

function classOfType(t: ts.Type): Class | undefined {
  const ch = checker();
  if (!ch || !STATE) return undefined;
  const s = ch.getNonNullableType(t).getSymbol();
  const d = s?.declarations?.[0];
  if (!d || !ts.isClassDeclaration(d) || !d.name) return undefined;
  const c = STATE.classes.get(d.name.text);
  return c && c.decl === d ? c : undefined;
}

/** The declarations (bodies) that an expression of the hierarchy of `c` named `name` runs (all the overrides). */
function membersOf(c: Class, name: string): ts.Node[] {
  const out: ts.Node[] = [];
  for (const k of c.root.all) for (const m of k.methods) if (m.key === name) out.push(m.decl);
  return out;
}

/** What `new C(…)` runs: the constructors and the field initializers of C and of its ancestors. */
function construction(c: Class): ts.Node[] {
  const out: ts.Node[] = [];
  for (let k: Class | undefined = c; k; k = k.parent) {
    if (k.ctor) out.push(k.ctor);
    for (const f of k.fields) if (f.init) out.push(f.init);
  }
  return out;
}

/**
 * Can the access `pa` (a collection field) write the field? It is read-only if it climbs through indices, record
 * fields, `.length`/`.size` and methods that do not mutate their receiver up to a value that is read; it writes if it ends in an
 * assignment, a `++`, a method that mutates the collection or an argument to a function (conservative).
 */
function writes(pa: ts.PropertyAccessExpression): boolean {
  const ch = checker();
  let top: ts.Node = pa;
  for (;;) {
    const p: ts.Node = top.parent;
    if (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p)) {
      top = p;
      continue;
    }
    if (ts.isElementAccessExpression(p) && p.expression === top) {
      top = p;
      continue;
    }
    if (ts.isPropertyAccessExpression(p) && p.expression === top) {
      // A member of an instance (an element that is an instance): that is already another object.
      if (top !== pa && ch && classOfType(ch.getTypeAtLocation(top))) return false;
      if (ts.isCallExpression(p.parent) && p.parent.expression === p) {
        if (MUTATES.has(p.name.text)) return true;
        top = p.parent;
        continue;
      }
      top = p;
      continue;
    }
    break;
  }
  const p = top.parent;
  // What comes out is a number, a boolean or a string (`.length`, an element): it is read.
  if (ch && ch.getTypeAtLocation(top).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.StringLike) && !(ts.isBinaryExpression(p) && p.left === top) && !ts.isPrefixUnaryExpression(p) && !ts.isPostfixUnaryExpression(p)) return false;
  if (ts.isBinaryExpression(p) && p.left === top && p.operatorToken.kind >= K.FirstAssignment && p.operatorToken.kind <= K.LastAssignment) return true;
  if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && (p.operator === K.PlusPlusToken || p.operator === K.MinusMinusToken)) return true;
  if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.arguments?.some((a) => a === top)) {
    // An argument to a function of the file (or to a method): it may change it. For collection methods
    // (`xs.push(this.items[i])`, `new Set(this.items)`), it is read.
    const f = ts.isCallExpression(p) ? unparen(p.expression) : undefined;
    if (ts.isNewExpression(p)) return false;
    if (f && ts.isPropertyAccessExpression(f) && ch && !classOfType(ch.getTypeAtLocation(f.expression))) return false;
    return true;
  }
  return false;
}

function stripParensUp(x: ts.Node): ts.Node {
  while (ts.isParenthesizedExpression(x.parent)) x = x.parent;
  return x;
}

/** The direct accesses and the calls of a piece of code (without entering the nodes in `outside`). */
function direct(n: ts.Node, outside: ReadonlySet<ts.Node> = new Set()): Direct {
  const ch = checker();
  const out: Direct = { accesses: [], addCall: [] };
  if (!ch || !STATE) return out;
  const st = STATE;
  const visit = (x: ts.Node) => {
    if (outside.has(x)) return;
    if (ts.isPropertyAccessExpression(x)) {
      const s = ch.getSymbolAtLocation(x.name);
      const d = s?.valueDeclaration;
      const f = d ? st.byDecl.get(d) : undefined;
      if (f) {
        const p = stripParensUp(x);
        const replaces = ts.isBinaryExpression(p.parent) && p.parent.left === p && p.parent.operatorToken.kind >= K.FirstAssignment && p.parent.operatorToken.kind <= K.LastAssignment;
        out.accesses.push({ key: keyOf(f), writes: writes(x), replaces, node: x });
      }
      // An accessor (get/set) is a call.
      if (d && (ts.isGetAccessorDeclaration(d) || ts.isSetAccessorDeclaration(d)) && ts.isClassDeclaration(d.parent)) {
        const c = d.parent.name ? st.classes.get(d.parent.name.text) : undefined;
        if (c) out.addCall.push(...membersOf(c, x.name.text));
      }
    }
    if (ts.isCallExpression(x)) {
      const f = unparen(x.expression);
      if (f.kind === K.SuperKeyword) {
        const cls = ts.findAncestor(x, ts.isClassDeclaration);
        const c = cls?.name ? st.classes.get(cls.name.text)?.parent : undefined;
        if (c) out.addCall.push(...construction(c));
      } else {
        const d = ch.getResolvedSignature(x)?.declaration;
        if (d && ts.isFunctionDeclaration(d)) out.addCall.push(d);
        // A call to a function value (a parameter, a field, a variable): it may be any function of the file
        // used as a value. Without this, a callback that calls a value that changes the field being iterated got
        // through and failed at run time (the RefCell borrow, a panic).
        else if (d && !d.getSourceFile().isDeclarationFile && (ts.isFunctionTypeNode(d) || ts.isArrowFunction(d) || ts.isFunctionExpression(d))) {
          out.addCall.push(...functionValues(x.getSourceFile()));
        }
        else if (d && ts.isMethodDeclaration(d) && ts.isClassDeclaration(d.parent) && d.parent.name) {
          const c = st.classes.get(d.parent.name.text);
          const name = ts.isIdentifier(d.name) || ts.isPrivateIdentifier(d.name) ? d.name.text : '';
          if (c) out.addCall.push(...membersOf(c, name));
        }
      }
    }
    if (ts.isNewExpression(x) && ts.isIdentifier(x.expression)) {
      const c = st.classes.get(x.expression.text);
      if (c && !c.error) out.addCall.push(...construction(c));
    }
    // A function of the file passed as a value (a named callback: `xs.map(f)`).
    if (ts.isIdentifier(x) && !(ts.isCallExpression(x.parent) && x.parent.expression === x)) {
      const d = ch.getSymbolAtLocation(x)?.valueDeclaration;
      if (d && ts.isFunctionDeclaration(d)) out.addCall.push(d);
    }
    ts.forEachChild(x, visit);
  };
  visit(n);
  return out;
}

/** The functions of the file that can be a value: arrows, function expressions and named declarations used without calling them. */
function functionValues(sf: ts.SourceFile): ts.Node[] {
  const st = STATE!;
  if (st.values) return st.values;
  const ch = checker();
  const out: ts.Node[] = [];
  const visit = (x: ts.Node) => {
    if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) out.push(x);
    if (ch && ts.isIdentifier(x) && !(ts.isCallExpression(x.parent) && x.parent.expression === x) && !(ts.isFunctionDeclaration(x.parent) && x.parent.name === x)) {
      const d = ch.getSymbolAtLocation(x)?.valueDeclaration;
      if (d && ts.isFunctionDeclaration(d) && d.body) out.push(d);
    }
    ts.forEachChild(x, visit);
  };
  visit(sf);
  st.values = out;
  return out;
}

/** All the accesses to collection fields of the code `n` (without the nodes in `outside`) and of what it calls, transitively. */
function accesses(n: ts.Node, outside: ReadonlySet<ts.Node>): Direct['accesses'] {
  const st = STATE!;
  const d0 = direct(n, outside);
  const out = [...d0.accesses];
  const seen = new Set<ts.Node>();
  const stack = [...d0.addCall];
  while (stack.length) {
    const d = stack.pop()!;
    if (seen.has(d)) continue;
    seen.add(d);
    let r = st.summaries.get(d);
    if (!r) {
      r = direct(d);
      st.summaries.set(d, r);
    }
    out.push(...r.accesses);
    stack.push(...r.addCall);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- borrows

/**
 * The code that runs while the borrow of `x` lives when the operation does not say: the statement that contains it
 * (in a `for … of` over the field, the whole loop); the value of `this.f = <value>` is evaluated before storing.
 */
export function regionOf(x: ts.Node): ts.Node {
  let n: ts.Node = x;
  for (;;) {
    const p = n.parent;
    if (!p || ts.isSourceFile(p) || ts.isBlock(p) || ts.isCaseClause(p) || ts.isDefaultClause(p) || ts.isModuleBlock(p)) return n;
    if (ts.isClassElement(p) || ts.isParameter(p)) return n;
    if (ts.isBinaryExpression(p) && p.right === n && p.operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(p.left) && ts.isExpressionStatement(p.parent)) return n;
    if (ts.isStatement(p)) return p;
    n = p;
  }
}

/**
 * Takes the borrow of the collection field `x` in `pre` (a variable of the operation's block) and returns the place
 * (`(*tsn_gN)`). `region`: the code that runs while it lives (by default, `regionOf(x)`); if it can touch the same
 * field in an incompatible way, TSN065. Two variants, to read the field while it is being changed:
 * - `fe.preEvaluated`: arguments already evaluated before the borrow (`this.m.set(k, (this.m.get(k) ?? 0) + 1)`): they do not
 *   run while it lives, but they cannot replace the field (JS already holds the old object).
 * - `fe.deferred`: the borrow is taken right at the write (`this.xs[i] = this.xs[j]`): the line goes there instead of into
 *   `pre`; what is evaluated before (indices, the value) cannot replace the field.
 */
export function borrowExpr(fe: FnEmitter, x: ts.Expression, pre: string[], mut: boolean, region?: ts.Node): string {
  const cc = collectionField(fe, x)!;
  // Inside a chain that uses a borrowed element of the field (`this.m.get(k)?.length`): it lives for the whole chain.
  const chain = fe.deferred ? undefined : fe.strings.get(unparen(x));
  // No region given: the receiver of a method (`this.items.push(…)`) borrows during the call; otherwise, the statement.
  const px = unparen(x).parent;
  const r = chain ?? region ?? (ts.isPropertyAccessExpression(px) && ts.isCallExpression(px.parent) && px.parent.expression === px ? px.parent : regionOf(x));
  if (unparen(cc.recv).kind === K.ThisKeyword) readInCtor(fe, cc.field, x);
  const outside = new Set<ts.Node>([unparen(x), ...fe.preEvaluated]);
  if (fe.deferred) {
    // `this.xs[i] = v`, `this.p.x = v`: what comes before cannot replace the field. Deeper (`this.rows[0][1] = v`,
    // `this.pts[i].x = v`), JS already holds the inner object: what comes before cannot change the field at all.
    let levels = 0;
    for (let n: ts.Node = unparen(x); (ts.isPropertyAccessExpression(n.parent) || ts.isElementAccessExpression(n.parent)) && n.parent.expression === n; n = n.parent) levels++;
    noReplace(x, cc.field, r, outside, levels > 1);
  }
  else {
    verifyRegion(x, cc.field, mut, r, outside);
    for (const a of fe.preEvaluated) noReplace(x, cc.field, a, new Set());
  }
  if (chain) {
    // The borrow is taken by `withChain` (emit.ts) before the chain; one per node (the `ex` cache may repeat it).
    const previous = fe.stringBorrows.get(unparen(x));
    if (previous) {
      previous.mut ||= mut;
      return `(*${previous.g})`;
    }
    const p: StringBorrow = { lines: [], rc: '', g: `tsn_g${fe.uid++}`, field: cc.field.rust, mut };
    p.rc = receiver(fe, cc.recv, p.lines);
    fe.stringBorrows.set(unparen(x), p);
    return `(*${p.g})`;
  }
  const rc = receiver(fe, cc.recv, pre);
  const g = `tsn_g${fe.uid++}`;
  (fe.deferred ?? pre).push(`let ${mut ? 'mut ' : ''}${g} = ${rc}.tsn_${mut ? 'mut' : 'ref'}_${cc.field.rust}();`);
  return `(*${g})`;
}

/** The receiver of a collection field (`this`, a variable, or a temporary in `pre`). */
function receiver(fe: FnEmitter, recvE: ts.Expression, pre: string[]): string {
  const recv = unparen(recvE);
  if (recv.kind === K.ThisKeyword) return 'this';
  if (ts.isIdentifier(recv) && !fe.substitutes.has(recv) && isCls(fe.info(recv.text)?.ty)) return ident(recv.text);
  const rc = `tsn_r${fe.uid++}`;
  // (Evaluated before the write: what it borrows ends inside it, not with the deferred borrow of the field.)
  pre.push(`let ${rc} = ${fe.undeferred(() => fe.ex(recv)).code};`);
  return rc;
}

/** The borrow of a collection field that lives during a chain (emit.ts, `withChain`). */
export type StringBorrow = { lines: string[]; rc: string; g: string; field: string; mut: boolean };

/** The lines that take the borrow of a chain: the receiver and the borrow. */
export function stringLines(p: StringBorrow): string {
  return [...p.lines, `let ${p.mut ? 'mut ' : ''}${p.g} = ${p.rc}.tsn_${p.mut ? 'mut' : 'ref'}_${p.field}();`].join(' ');
}

/**
 * `x` (a call) yields a borrowed element of a collection field: `this.m.get(k)`, `this.xs.at(i)`,
 * `this.xs.find(cb)` with an element that is neither Copy nor shared (a reference into the field). The field (its
 * node, as `borrowExpr` borrows it), or undefined.
 */
function borrowedElement(fe: FnEmitter, x: ts.Expression): ts.Node | undefined {
  if (!ts.isCallExpression(x) || !ts.isPropertyAccessExpression(x.expression) || !['get', 'at', 'find', 'findLast'].includes(x.expression.name.text)) return undefined;
  const root = fieldRoot(fe, x.expression.expression);
  if (!root || !fe.isOptionalMethod(x)) return undefined;
  const t = fe.recvType(x.expression.expression);
  const v = isMap(t) ? t.val : isList(t) ? t.list : undefined;
  return v !== undefined && !shares(v) ? root : undefined;
}

/**
 * The collection field (its node) whose borrow must live while `n` runs (emit.ts, `withChain`), because `n`
 * uses a borrowed element of it (`borrowedElement`): the end of a chain that follows the element
 * (`this.m.get(k)?.length`, `this.m.get(k)!.push(x)`, `this.xs.at(i)?.forEach(cb)`), a call, a `new` or an array
 * that receives it whole (`f(this.m.get(k)!)`, `[...this.m.get(k)!]`), or the iterable of a for … of. The borrow is taken
 * before `n` (the field is the first thing the chain evaluates) and TSN065 checks the whole of `n` (arguments and callbacks).
 */
export function borrowedString(fe: FnEmitter, n: ts.Expression): ts.Node | undefined {
  const p = n.parent;
  if (p && (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p) || ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p) || ts.isCallExpression(p)) && p.expression === n))) return undefined;
  for (let x: ts.Expression = n; ; ) {
    const root = borrowedElement(fe, x);
    if (root) return root;
    const parts = ts.isCallExpression(x) || ts.isNewExpression(x) ? (x.arguments ?? []) : ts.isArrayLiteralExpression(x) ? x.elements : [];
    for (const a of parts) {
      let y: ts.Expression = a;
      while (ts.isSpreadElement(y) || ts.isParenthesizedExpression(y) || ts.isNonNullExpression(y)) y = y.expression;
      const r = borrowedElement(fe, y);
      if (r) return r;
    }
    if (ts.isCallExpression(x) || ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x) || ts.isParenthesizedExpression(x)) x = x.expression;
    else return undefined;
  }
}

/**
 * `for (const x of this.items)` with elements that are values: the borrow is taken on each step (the expression that
 * takes it, for `let tsn_g = …;`); the receiver is evaluated once, in `pre`. The body may change the field (as in JS,
 * the iterator sees the changes), but not replace it: JS would keep iterating the old array (TSN032).
 */
export function walkField(fe: FnEmitter, x: ts.Expression, pre: string[], forLoop: ts.ForOfStatement): string {
  const cc = collectionField(fe, x)!;
  if (unparen(cc.recv).kind === K.ThisKeyword) readInCtor(fe, cc.field, x);
  const key = keyOf(cc.field);
  const clash = accesses(forLoop.statement, new Set()).find((a) => a.key === key && a.replaces);
  if (clash) fail(clash.node, 'TSN032', `"${x.getText()}" may be reassigned inside the for … of that iterates over it (${placeOf(clash.node, forLoop)}): the JavaScript iterator would keep the old array; iterate by index, or assign it after the loop`);
  const recv = unparen(cc.recv);
  let rc: string;
  if (recv.kind === K.ThisKeyword) rc = 'this';
  else {
    rc = `tsn_r${fe.uid++}`;
    pre.push(`let ${rc} = ${fe.ex(recv).code};`);
  }
  return `${rc}.tsn_ref_${cc.field.rust}()`;
}

/**
 * Can the code `region` (with what it calls) write the collection field `x` (`this.#coins`)? For a walk over the field
 * that would hold its borrow while `region` runs (table-emit.ts): if it can, the walk takes a snapshot instead.
 */
export function writesField(fe: FnEmitter, x: ts.Expression, region: ts.Node): boolean {
  const cc = collectionField(fe, x);
  if (!cc) return true;
  const key = keyOf(cc.field);
  return accesses(region, new Set([unparen(x)])).some((a) => a.key === key && a.writes);
}

function placeOf(n: ts.Node, region: ts.Node): string {
  const inside = n.getSourceFile() === region.getSourceFile() && n.pos >= region.pos && n.end <= region.end;
  return inside ? `"${n.getText().slice(0, 60)}"` : `"${n.getText().slice(0, 60)}" (line ${n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1}, reached from here)`;
}

function verifyRegion(x: ts.Expression, f: Field, mut: boolean, region: ts.Node, outside: ReadonlySet<ts.Node>) {
  const key = keyOf(f);
  const clash = accesses(region, outside).find((a) => a.key === key && (mut || a.writes));
  if (!clash) return;
  const name = (unparen(x) as ts.PropertyAccessExpression).getText();
  fail(x, 'TSN065', `"${name}" is ${mut ? 'changed' : 'read'} here while ${placeOf(clash.node, region)} may ${clash.writes ? 'change' : 'read'} the same field (of this object or of another instance of ${f.cls.root.name}): natively the field is borrowed during the whole operation. Read what you need into a local first, iterate by index (\`for (let i = 0; i < ${name}.length; i++)\`), or make the change after the operation`);
}

/** What is evaluated before taking a deferred borrow cannot replace the field (JS would keep the old object). */
function noReplace(x: ts.Expression, f: Field, region: ts.Node, outside: ReadonlySet<ts.Node>, deep = false) {
  const key = keyOf(f);
  const clash = accesses(region, outside).find((a) => a.key === key && (deep ? a.writes : a.replaces));
  if (!clash) return;
  const name = (unparen(x) as ts.PropertyAccessExpression).getText();
  fail(x, 'TSN065', `"${name}" is changed here after ${placeOf(clash.node, region)} may ${deep ? 'change' : 'assign a new object to'} the same field: JavaScript would change the object it read first, native code the one that is there when it writes; compute the value into a local in its own statement first`);
}

/**
 * A temporary borrow (a collection field as a value, `[...this.items]`): it lives until the end of its statement (or
 * of `region`: the for … of that iterates over one of its elements, emit.ts).
 */
export function verifyTemporal(n: ts.PropertyAccessExpression, region: ts.Node = regionOf(n)) {
  const f = STATE?.byDecl.get(checker()?.getSymbolAtLocation(n.name)?.valueDeclaration as ts.Node);
  if (f) verifyRegion(n, f, false, region, new Set([n]));
}

/**
 * A local borrow of part of a collection field (`const f = this.rows[i]`, emit.ts `localBorrow`): the field's borrow
 * lives during the statements `nodes` (up to the last one that uses the variable); nothing that runs in them may
 * change the field (nor read it, if it is changed through the variable): TSN065.
 */
export function verifyAlive(fe: FnEmitter, x: ts.Expression, mut: boolean, nodes: readonly ts.Node[]) {
  const rc = fieldRoot(fe, x);
  const cc = rc ? collectionField(fe, rc) : undefined;
  if (!rc || !cc) return;
  for (const n of nodes) verifyRegion(rc, cc.field, mut, n, new Set());
}

/** A collection field (or part of one) that would be used as a standalone value: stored, returned, compared. */
export function notAsValue(at: ts.Node, f: Field): never {
  return fail(at, 'TSN017', `"${at.getText().slice(0, 60)}" is ${tyName(f.ty).startsWith('Map') || tyName(f.ty).startsWith('Set') ? 'a collection' : 'an object'} kept in a field of an instance: used here as a value it would be the same object in JavaScript and a copy in native code; read or change it through its elements, fields and methods, pass it to a function, or copy it explicitly (\`[...xs]\`, \`xs.slice()\`, \`new Map(m)\`, a new record)`);
}

/** For the messages: the collection field is optional (not supported yet). */
export function optionalCollection(t: Ty): boolean {
  return isOpt(t) && isCollection(t.opt);
}
