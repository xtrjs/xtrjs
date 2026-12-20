// `a[i]` in or out of range. In JS, reading out of range (or with a negative, non-integer or NaN index) gives `undefined`;
// native code can only give that exact result where the index is seen to be in range, or where the `undefined` is
// used in a way native code reproduces (see `readUsage`). This file does both checks:
//
// - `inRange(n)`: the compiler proves that `arr[idx]` is an element. From facts about the index and the length: the
//   condition of a `for`/`while`, an `if`, a `&&` or a `?:` around the read (`i < a.length`, `i >= 0`,
//   `a.length > 0`, `Number.isInteger(i)`), an earlier `if (…) return/throw/break/continue` in a block that
//   contains it (its negation), and what is known about the variable (a counter that only goes up from an integer ≥ 0,
//   one that only goes down from `a.length - 1`, an `i32`). A fact holds as long as nothing between the check and the
//   read changes the index or shortens the array (see `breaks`).
// - `readUsage(n)`: what the code does with the value read, to pick an exact substitute for `undefined`.
//
// Everything is conservative: if something cannot be followed (a nested function writes the index, a call could
// shorten a field…), there is no proof, and the read takes the checked path.
import ts from 'typescript';
import { isRowsType } from './store.ts';

const K = ts.SyntaxKind;

/** What this analysis needs from the emitter. */
export interface IndexContext {
  checker: ts.TypeChecker;
}

type Class = 'arr' | 'list' | 'str';

const TYPED = new Set(['Float64Array', 'Float32Array', 'Int32Array', 'Int16Array', 'Int8Array', 'Uint32Array', 'Uint16Array', 'Uint8Array', 'Uint8ClampedArray']);

const unparen = (e: ts.Expression): ts.Expression => {
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return e;
};

const isFunction = (n: ts.Node) => ts.isFunctionLike(n) || ts.isClassStaticBlockDeclaration(n);
const isAssignment = (k: ts.SyntaxKind) => k >= K.FirstAssignment && k <= K.LastAssignment;

/** The outermost function containing `n` (local functions and arrow functions live inside it). */
function exterior(n: ts.Node): ts.Node | undefined {
  let f: ts.Node | undefined;
  for (let p: ts.Node | undefined = n; p; p = p.parent) {
    if (isFunction(p)) f = p;
    if (ts.isSourceFile(p)) break;
  }
  return f;
}

/** The function directly containing `n`. */
function own(n: ts.Node): ts.Node | undefined {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (isFunction(p)) return p;
  return undefined;
}

/** A piece of the text: a node or the rest of a block. */
type Region = { pos: number; end: number };
const inside = (n: ts.Node, within: Region) => n.pos >= within.pos && n.end <= within.end;

const isLoop = (n: ts.Node) => ts.isForStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n);

function integerLiteral(e: ts.Expression): number | undefined {
  let x = unparen(e);
  let s = 1;
  if (ts.isPrefixUnaryExpression(x) && (x.operator === K.MinusToken || x.operator === K.PlusToken)) {
    if (x.operator === K.MinusToken) s = -1;
    x = unparen(x.operand);
  }
  if (!ts.isNumericLiteral(x)) return undefined;
  const v = Number(x.text) * s;
  return Number.isInteger(v) && Math.abs(v) <= 2 ** 53 ? v + 0 : undefined;
}

/** An array by its path: a variable or `this` followed by fields (`xs`, `this.rows`, `r.pts`). */
interface Route {
  root: ts.Symbol | 'this';
  props: string[];
  key: string;
  /** An expression that names it (for its type). */
  expr?: ts.Expression;
}

/** A linear form: `v + c` (a variable), `len(X) + c` (the length of X) or a constant `c`. */
type Lin = { k: 'var'; s: ts.Symbol; c: number } | { k: 'len'; X: string; c: number } | { k: 'const'; c: number };

/** The facts known about an index `v` and the length of an array `X` at a point. */
interface Facts {
  /** v ≤ len − 1 − U: `X[v + c]` can be read with c ≤ U. */
  U?: number;
  /** v ≥ lo. */
  lo?: number;
  integer?: boolean;
  /** len ≥ minLen. */
  minLen?: number;
  /** v ≠ notEqual (`i !== -1`). */
  notEqual?: number;
  /** v = len(X) + iniLen (a constant): with len ≥ minLen, v ≥ minLen + iniLen. */
  iniLen?: number;
}

/** `w ≤ len(X) + c` (`<` if `strict`): an upper bound of a variable by the length of an array. */
interface Bound {
  X: string;
  c: number;
  strict: boolean;
}

/** Calls that cannot change any array of the program (their arguments are numbers or strings). */
const PURE_GLOBALS = new Set(['Math', 'Number', 'String', 'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'f64', 'i32', 'console']);

export class Indices {
  private ctx: IndexContext;
  private cache = new Map<ts.Node, boolean>();
  private boundedCache = new Map<ts.Node, { y: ts.Expression; b: number } | undefined>();
  /** The last `index ≤ len(bound) + b` that `test` proved with a bound. */
  private boundB: number | undefined;

  private testBound(n: ts.ElementAccessExpression, y: ts.Expression): number | undefined {
    this.boundB = undefined;
    return this.test(n, y) ? this.boundB : undefined;
  }
  private ids = new Map<ts.Symbol, number>();
  /** The paths seen, by their key (to go back from `len(X)` to X). */
  private paths = new Map<string, Route>();
  /** Equal lengths (`a.length === b.length`) in the current proof: key → representative. */
  private equalLins = new Map<string, string>();
  /** Bounds of variables (an earlier `if (b.length < m) return`) in the current proof. */
  private bounds = new Map<string, Bound[]>();
  constructor(ctx: IndexContext) {
    this.ctx = ctx;
  }

  /** The value is always an integer (an `i32`): syntactically, without emitting anything. */
  private isI32(e: ts.Expression, prof = 0): boolean {
    if (prof > 8) return false;
    const x = unparen(e);
    if (ts.isIdentifier(x)) {
      const d = this.ctx.checker.getSymbolAtLocation(x)?.valueDeclaration;
      if (!d || !(ts.isParameter(d) || ts.isVariableDeclaration(d))) return false;
      if (d.type) return ts.isTypeReferenceNode(d.type) && ts.isIdentifier(d.type.typeName) && d.type.typeName.text === 'i32';
      // No annotation: a `const` with an integer value.
      return ts.isVariableDeclaration(d) && !!d.initializer && !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) && this.isI32(d.initializer, prof + 1);
    }
    const lit = integerLiteral(x);
    if (lit !== undefined) return Math.abs(lit) < 2 ** 31;
    if (ts.isPropertyAccessExpression(x) && x.name.text === 'length') return true;
    if (ts.isBinaryExpression(x) && [K.BarToken, K.AmpersandToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken].includes(x.operatorToken.kind)) return true;
    if (ts.isPrefixUnaryExpression(x) && x.operator === K.TildeToken) return true;
    if (ts.isCallExpression(x)) {
      const f = unparen(x.expression);
      if (ts.isIdentifier(f) && f.text === 'i32') return true;
      if (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Math' && (f.name.text === 'imul' || f.name.text === 'clz32')) return true;
    }
    return false;
  }

  /** 'arr' (typed array), 'list' (Array) or 'str', according to the TypeScript type; otherwise undefined. */
  private cls(e: ts.Expression): Class | undefined {
    const c = this.ctx.checker;
    const t = c.getTypeAtLocation(e);
    if (t.flags & ts.TypeFlags.StringLike) return 'str';
    if (c.isArrayType(t)) return 'list';
    // A Rows of xtrjs/store (`RowsMethods<T> & ReadonlyArray<Row<T>>`): a list that never changes.
    if (isRowsType(t)) return 'list';
    const n = t.getSymbol()?.getName();
    return n && TYPED.has(n) ? 'arr' : undefined;
  }

  private sym(e: ts.Expression): ts.Symbol | undefined {
    const x = unparen(e);
    if (!ts.isIdentifier(x)) return undefined;
    return this.ctx.checker.getSymbolAtLocation(x);
  }

  private id(s: ts.Symbol): number {
    let n = this.ids.get(s);
    if (n === undefined) this.ids.set(s, (n = this.ids.size));
    return n;
  }

  private path(e: ts.Expression): Route | undefined {
    const x = unparen(e);
    if (ts.isIdentifier(x)) {
      const s = this.sym(x);
      if (!s) return undefined;
      const r: Route = { root: s, props: [], key: `${this.id(s)}`, expr: x };
      this.paths.set(r.key, r);
      return r;
    }
    if (x.kind === K.ThisKeyword) return { root: 'this', props: [], key: 'this' };
    if (ts.isPropertyAccessExpression(x) && !x.questionDotToken && (ts.isIdentifier(x.name) || ts.isPrivateIdentifier(x.name))) {
      const b = this.path(x.expression);
      if (!b) return undefined;
      const r: Route = { root: b.root, props: [...b.props, x.name.text], key: `${b.key}.${x.name.text}`, expr: x };
      this.paths.set(r.key, r);
      return r;
    }
    return undefined;
  }

  /** `n` is a use of the variable `s`. */
  private es(n: ts.Node, s: ts.Symbol): boolean {
    return ts.isIdentifier(n) && this.ctx.checker.getSymbolAtLocation(n) === s;
  }

  /** `e` (a write target) contains a place satisfying `touches`: itself or inside a pattern. */
  private target(e: ts.Node, touches: (x: ts.Expression) => boolean): boolean {
    let x = e;
    while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    if (ts.isArrayLiteralExpression(x)) return x.elements.some((el) => this.target(ts.isSpreadElement(el) ? el.expression : el, touches));
    if (ts.isObjectLiteralExpression(x)) {
      return x.properties.some((p) => (ts.isShorthandPropertyAssignment(p) ? touches(p.name) : ts.isPropertyAssignment(p) ? this.target(p.initializer, touches) : ts.isSpreadAssignment(p) ? this.target(p.expression, touches) : false));
    }
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.EqualsToken) return this.target(x.left, touches);
    return touches(x as ts.Expression);
  }

  /** The writes inside `n` to a place satisfying `touches` (nodes: the `++`, the assignment, the for … of). */
  private writesOf(n: ts.Node, touches: (x: ts.Expression) => boolean, out: ts.Node[] = []): ts.Node[] {
    const visit = (e: ts.Node) => {
      if ((ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) && (e.operator === K.PlusPlusToken || e.operator === K.MinusMinusToken) && this.target(e.operand, touches)) out.push(e);
      else if (ts.isBinaryExpression(e) && isAssignment(e.operatorToken.kind) && this.target(e.left, touches)) out.push(e);
      else if ((ts.isForOfStatement(e) || ts.isForInStatement(e)) && !ts.isVariableDeclarationList(e.initializer) && this.target(e.initializer, touches)) out.push(e);
      ts.forEachChild(e, visit);
    };
    visit(n);
    return out;
  }

  /** The writes to the variable `s` inside `n`. */
  private writesList(n: ts.Node, s: ts.Symbol): ts.Node[] {
    return this.writesOf(n, (x) => this.es(x, s));
  }

  /** `x` is the array `X` or a prefix of its path (`this.f` for `this.f.g`). */
  private prefix(x: ts.Expression, X: Route): boolean {
    const r = this.path(x);
    return !!r && (X.key === r.key || X.key.startsWith(`${r.key}.`));
  }

  /**
   * What inside `n` can shorten the array `X` (or replace it with another): assigning `X` or a prefix of its path; for
   * an Array also `pop`, `shift`, `splice`, `length = …`, passing it whole to a call or any use other than reading or
   * writing an element, reading `length` or calling a method that does not shorten it; for a field (`this.f`), any
   * call that is not to `Math`, `Number`… or to a method of a number or a string (it could reach the object).
   */
  private shorteners(n: ts.Node, X: Route, cls: Class): ts.Node[] {
    const out = this.writesOf(n, (x) => this.prefix(x, X));
    // A field of a local object nobody else sees: calls do not reach it (unless they receive the array itself).
    const field = X.props.length > 0 && !this.isolated(X);
    if (cls !== 'list' && !field) return out;
    const visit = (e: ts.Node) => {
      if (cls === 'list' && (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) && this.path(e as ts.Expression)?.key === X.key) {
        let h: ts.Node = e;
        while (ts.isParenthesizedExpression(h.parent) || ts.isNonNullExpression(h.parent)) h = h.parent;
        const p = h.parent;
        const safe =
          (ts.isElementAccessExpression(p) && p.expression === h) ||
          (ts.isPropertyAccessExpression(p) && p.expression === h && !['pop', 'shift', 'splice'].includes(p.name.text) &&
            !(p.name.text === 'length' && ts.isBinaryExpression(p.parent) && p.parent.left === p && isAssignment(p.parent.operatorToken.kind))) ||
          (ts.isForOfStatement(p) && p.expression === h) ||
          ts.isSpreadElement(p) ||
          (ts.isBinaryExpression(p) && p.left === h && isAssignment(p.operatorToken.kind)) || // already counted as a write
          ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p)) && p.name === h);
        if (!safe) out.push(e);
        return;
      }
      if (field && ts.isCallExpression(e) && !this.pureCall(e) && !this.harmless(e, X)) out.push(e);
      if (field && ts.isNewExpression(e)) out.push(e);
      ts.forEachChild(e, visit);
    };
    visit(n);
    return out;
  }

  /**
   * A method of a collection (Map, Set, typed array, or an Array of a different type than X) without callbacks: it
   * only changes its receiver, which cannot be X (nor contain it as an object that gets reassigned); or a method of X that does not shorten it.
   */
  private harmless(c: ts.CallExpression, X: Route): boolean {
    const f = unparen(c.expression);
    if (!ts.isPropertyAccessExpression(f)) return false;
    if (!c.arguments.every((a) => !this.ctx.checker.getTypeAtLocation(a).getCallSignatures().length && !containsFunction(a))) return false;
    const recv = unparen(f.expression);
    const R = this.path(recv);
    if (R && R.key === X.key) return !['pop', 'shift', 'splice'].includes(f.name.text);
    // A prefix of X (`this.m()`): it could reassign X.
    if (R && X.key.startsWith(`${R.key}.`)) return false;
    const ch = this.ctx.checker;
    const t = ch.getNonNullableType(ch.getTypeAtLocation(recv));
    const name = t.getSymbol()?.getName();
    if (name === 'Map' || name === 'Set' || name === 'ReadonlyMap' || name === 'ReadonlySet' || (name && TYPED.has(name))) return true;
    if (ch.isArrayType(t)) {
      const xs = this.xType(X);
      return !!xs && !ch.isTypeAssignableTo(t, xs) && !ch.isTypeAssignableTo(xs, t);
    }
    return false;
  }

  /** The type of array X. */
  private xType(X: Route): ts.Type | undefined {
    return X.expr ? this.ctx.checker.getTypeAtLocation(X.expr) : undefined;
  }

  /** A call that cannot change any array: to `Math`, `Number`…, or a method of a number or a string. */
  private pureCall(c: ts.CallExpression): boolean {
    const f = unparen(c.expression);
    // (`f64`/`i32` are declared in the types of the XTR runtime: they are still its own.)
    const global = (x: ts.Identifier) => {
      const d = this.sym(x)?.valueDeclaration;
      return PURE_GLOBALS.has(x.text) && (!d || d.getSourceFile().isDeclarationFile || /[\\/]types[\\/]runtime\.ts$/.test(d.getSourceFile().fileName));
    };
    if (ts.isIdentifier(f)) return global(f);
    if (!ts.isPropertyAccessExpression(f)) return false;
    const b = unparen(f.expression);
    if (ts.isIdentifier(b) && global(b)) return true;
    const t = this.ctx.checker.getTypeAtLocation(b);
    if (t.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) return true;
    // A method of a collection newly created in this function (`const out: number[] = []; out.push(x)`): it is not
    // that of any other path (nobody else sees it) and without callbacks it does not run program code.
    if (!ts.isIdentifier(b) || !this.cls(b)) return false;
    const s = this.sym(b);
    const d = s?.valueDeclaration;
    if (!s || !d || !ts.isVariableDeclaration(d) || !d.initializer) return false;
    const ini = unparen(d.initializer);
    const fresh = ts.isArrayLiteralExpression(ini) || (ts.isNewExpression(ini) && ts.isIdentifier(ini.expression) && (TYPED.has(ini.expression.text) || ini.expression.text === 'Array'));
    const fn = exterior(d);
    if (!fresh || !fn || this.writesList(fn, s).length > 0) return false;
    return c.arguments.every((a) => !this.ctx.checker.getTypeAtLocation(a).getCallSignatures().length && !containsFunction(a));
  }

  /**
   * A change `w` (inside the region `g`, where a fact holds) breaks that fact for the read `r` if it can happen
   * between the check and the read: it comes earlier in the text, or a loop inside the region contains both.
   */
  private breaks(ws: ts.Node[], g: Region, r: ts.Node): boolean {
    for (const w of ws) {
      if (!inside(w, g)) continue;
      if (w.getStart() < r.getStart()) return true;
      // `a[i] = RHS` (also `a[i] += RHS`, `a[i].x = RHS`): JavaScript evaluates the right-hand side before writing, so
      // a change inside it (`a.pop()`, `shrink(a)`) happens between the check and the write.
      for (let p: ts.Node | undefined = r.parent; p && inside(p, g); p = p.parent) {
        if (ts.isBinaryExpression(p) && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment && inside(r, p.left) && inside(w, p.right)) return true;
      }
      for (let p: ts.Node | undefined = r.parent; p && inside(p, g) && !(p.pos === g.pos && p.end === g.end); p = p.parent) {
        if (isLoop(p) && inside(w, p)) return true;
      }
    }
    return false;
  }

  /** The linear form of `e`, if it has one (`n` with `const n = X.length` counts as `len(X)`). */
  private lin(e: ts.Expression, r: ts.Node, prof = 0): Lin | undefined {
    if (prof > 8) return undefined;
    const x = unparen(e);
    const c = integerLiteral(x);
    if (c !== undefined) return { k: 'const', c };
    if (ts.isPropertyAccessExpression(x) && x.name.text === 'length') {
      const R = this.path(x.expression);
      if (R && this.cls(x.expression)) return { k: 'len', X: R.key, c: 0 };
      return undefined;
    }
    if (ts.isIdentifier(x)) {
      const s = this.sym(x);
      if (!s) return undefined;
      const alias = this.aliasLength(s, r, prof);
      if (alias) return alias;
      return { k: 'var', s, c: 0 };
    }
    // `x | 0` of an integer in i32 range (an index, a length ± a small constant) is the same number.
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.BarToken && integerLiteral(x.right) === 0) {
      const l = this.lin(x.left, r, prof + 1);
      if (l && Math.abs(l.c) < 2 ** 30 && (l.k === 'len' || l.k === 'const' || this.intVar(l.s, r))) return l;
      return undefined;
    }
    if (ts.isBinaryExpression(x) && (x.operatorToken.kind === K.PlusToken || x.operatorToken.kind === K.MinusToken)) {
      const sign = x.operatorToken.kind === K.PlusToken ? 1 : -1;
      const l = this.lin(x.left, r, prof + 1);
      const d = this.lin(x.right, r, prof + 1);
      if (!l || !d) return undefined;
      if (d.k === 'const') return { ...l, c: l.c + sign * d.c };
      if (l.k === 'const' && sign === 1) return { ...d, c: d.c + l.c };
    }
    return undefined;
  }

  /**
   * `const n = X.length`, `const m = (X.length - 1) | 0`, `const m = n - 2` (X does not change length anywhere in the
   * function): `len(X) + c`. (`| 0` of `len + c` with a small c is the same number: see `lin`.)
   */
  private aliasLength(s: ts.Symbol, r: ts.Node, prof: number): Lin | undefined {
    const d = s.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || !d.initializer || !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const)) return undefined;
    const l = this.lin(d.initializer, d, prof + 1);
    if (l?.k !== 'len') return undefined;
    const X = this.paths.get(l.X);
    const cls = X?.expr ? this.cls(X.expr) : undefined;
    const f = exterior(r);
    if (!X || !cls || !f || exterior(d) !== f) return undefined;
    if (this.shorteners(f, X, cls).length > 0 || (cls === 'list' && this.grows(f, X))) return undefined;
    return l;
  }

  /** What the analysis cannot follow about the variable holding an array of `X` (its root): see `test`. */
  private unsafeRoot(X: Route, cls: Class, f: ts.Node): boolean {
    if (X.root === 'this') return false;
    const root = X.root;
    if (this.writesList(f, root).some((w) => own(w) !== ownerOf(root))) return true;
    return cls === 'list' && X.props.length === 0 && this.usedInside(f, root);
  }

  /** The value of `w` is never NaN (an integer: an `i32`, `x | 0`, an integer counter). */
  private noNaN(w: ts.Symbol, r: ts.Node): boolean {
    return this.intVar(w, r);
  }

  /** The key of a bounded quantity (a variable or the length of an array, without its constant). */
  private boundKey(q: Lin): string | undefined {
    return q.k === 'var' ? `v${this.id(q.s)}` : q.k === 'len' ? `l${q.X}` : undefined;
  }

  /**
   * The upper bounds of `q` (a variable or a length, already canonical) at `r`: `q − q.c ≤ len(X) + c`, or `<` if
   * `strict`. From the conditions around the read (an earlier `if (b.length < m) throw …`, collected in `test`),
   * and, for a variable, from its declaration (`const m = X.length - k`, `(X.length - k) | 0`, with `k ≥ 0`). With a
   * variable that can be NaN, a bound that comes from negating a comparison does not hold: see `term`.
   */
  private boundsOf(q: Lin, r: ts.Node): Bound[] {
    const key = this.boundKey(q);
    const out = key ? [...(this.bounds.get(key) ?? [])] : [];
    if (q.k !== 'var') return out;
    const w = q.s;
    const d = w.valueDeclaration;
    const f = exterior(r);
    if (!d || !f || !ts.isVariableDeclaration(d) || !d.initializer || exterior(d) !== f || this.writesList(f, w).length > 0) return out;
    let ini = unparen(d.initializer);
    let slash = false;
    if (ts.isBinaryExpression(ini) && ini.operatorToken.kind === K.BarToken && integerLiteral(ini.right) === 0) {
      ini = unparen(ini.left);
      slash = true;
    }
    if (!ts.isBinaryExpression(ini) || ini.operatorToken.kind !== K.MinusToken) return out;
    const A = this.lin(ini.left, d);
    if (A?.k !== 'len') return out;
    // `k` (what is subtracted): ≥ 0. With `| 0`, also an i32 and no constant in A (len − k does not go below −2^31: no wrapping).
    const k = ini.right;
    const lo = integerLiteral(k) ?? this.loOf(k, r, 0);
    if (lo === undefined || lo < 0) return out;
    if (slash && !(this.isI32(k) && A.c === 0)) return out;
    const X = this.paths.get(A.X);
    const cls = X?.expr ? this.cls(X.expr) : undefined;
    if (!X || !cls || this.unsafeRoot(X, cls, f)) return out;
    // X is not shortened between the declaration and the read (growing does not break the bound).
    if (this.breaks(this.shorteners(f, X, cls), { pos: d.end, end: f.end }, r)) return out;
    out.push({ X: A.X, c: A.c, strict: false });
    return out;
  }

  /**
   * The bounds given by a term of a condition (`b.length >= m`, `n === c.length`, `m < b.length`, `b.length >=
   * a.length - 1`), valid in region `g` for read `r`: neither the bounded value nor the length bounding it changes
   * between the check and the read (a bounded length, in addition, does not grow).
   */
  private termBound(t0: ts.Expression, c: ts.Expression, g: Region, r: ts.Node) {
    const t = unparen(t0);
    if (!ts.isBinaryExpression(t)) return;
    const ops: Partial<Record<ts.SyntaxKind, string>> = { [K.LessThanToken]: '<', [K.LessThanEqualsToken]: '<=', [K.GreaterThanToken]: '>', [K.GreaterThanEqualsToken]: '>=', [K.EqualsEqualsEqualsToken]: '===' };
    const op = ops[t.operatorToken.kind];
    const f = exterior(r);
    if (!op || !f) return;
    const l = this.lin(t.left, r);
    const d = this.lin(t.right, r);
    if (!l || !d) return;
    // What cannot change in the region: a variable (is not written) or an array (is not shortened or reassigned; if it
    // is the bounded value, it does not grow either).
    const stable = (q: Lin, bounded: boolean): boolean => {
      if (q.k === 'var') return !this.writesList(c, q.s).length && !this.breaks(this.writesList(f, q.s), g, r);
      if (q.k !== 'len') return false;
      const R = this.paths.get(q.X);
      const cl = R?.expr ? this.cls(R.expr) : undefined;
      if (!R || !cl || this.unsafeRoot(R, cl, f) || this.shorteners(c, R, cl).length || this.breaks(this.shorteners(f, R, cl), g, r)) return false;
      return !(bounded && cl === 'list' && this.breaks(this.growths(f, R), g, r));
    };
    // `p + cp OP len(Y) + cy` (OP <, <= or ===): p ≤ len(Y) + cy − cp.
    const annotate = (p: Lin, y: Lin, o: string) => {
      if (y.k !== 'len' || !(o === '<' || o === '<=' || o === '===')) return;
      const pc = this.canon(p, r);
      const yc = this.canon(y, r);
      const key = this.boundKey(pc);
      if (!key || yc.k !== 'len' || (pc.k === 'len' && pc.X === yc.X) || !stable(p, true) || !stable(y, false)) return;
      const list = this.bounds.get(key) ?? [];
      list.push({ X: yc.X, c: yc.c - pc.c, strict: o === '<' });
      this.bounds.set(key, list);
    };
    const flip: Record<string, string> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '===': '===' };
    annotate(l, d, op);
    annotate(d, l, flip[op]);
  }

  /**
   * The length of an array in its canonical form: that of a typed array created with `new T(E)` (a variable that is
   * not reassigned) is E (`n`, `a.length`, a constant), and equal lengths (`a.length === b.length`) are replaced by
   * their representative. So `out[i]` with `const out = new Float64Array(a.length)` is proven with `i < a.length`.
   */
  private canon(l: Lin, r: ts.Node, prof = 0): Lin {
    if (l.k !== 'len' || prof > 6) return l;
    let X = l.X;
    while (this.equalLins.has(X) && this.equalLins.get(X) !== X) X = this.equalLins.get(X)!;
    const R = this.paths.get(X);
    if (R && R.root !== 'this' && R.props.length === 0) {
      const d = R.root.valueDeclaration;
      const f = exterior(r);
      if (d && ts.isVariableDeclaration(d) && d.initializer && f && exterior(d) === f && (this.writesList(f, R.root).length === 0 || this.isSwap(R.root, f, r))) {
        const ini = unparen(d.initializer);
        if (ts.isNewExpression(ini) && ts.isIdentifier(ini.expression) && TYPED.has(ini.expression.text) && ini.arguments?.length === 1) {
          const e = this.lin(ini.arguments[0], r);
          // A variable that does not change anywhere in the function (its value when the array was created is its current one).
          const fixed = e && (e.k !== 'var' || this.writesList(f, e.s).length === 0);
          if (e && fixed && e.k !== 'len') return { ...e, c: e.c + l.c };
          if (e && fixed && e.k === 'len') return this.canon({ ...e, c: e.c + l.c }, r, prof + 1);
        }
      }
    }
    return { k: 'len', X, c: l.c };
  }

  /**
   * Double buffer: `s` only changes in swaps `[a, b] = [b, a]` with other variables created as `new T(E)` with the
   * same length (which in turn only change that way): whichever one it holds, its length is that of E.
   */
  private isSwap(s: ts.Symbol, f: ts.Node, r: ts.Node): boolean {
    const length = (v: ts.Symbol): Lin | undefined => {
      const d = v.valueDeclaration;
      if (!d || !ts.isVariableDeclaration(d) || !d.initializer || exterior(d) !== f) return undefined;
      const ini = unparen(d.initializer);
      if (!ts.isNewExpression(ini) || !ts.isIdentifier(ini.expression) || !TYPED.has(ini.expression.text) || ini.arguments?.length !== 1) return undefined;
      const e = this.lin(ini.arguments[0], r);
      if (!e || (e.k === 'var' && this.writesList(f, e.s).length > 0)) return undefined;
      return e;
    };
    const L = length(s);
    if (!L) return false;
    const seen = new Set<ts.Symbol>([s]);
    const queue = [s];
    while (queue.length) {
      const v = queue.pop()!;
      for (const w of this.writesList(f, v)) {
        if (!ts.isBinaryExpression(w) || w.operatorToken.kind !== K.EqualsToken) return false;
        const [left, right] = [unparen(w.left), unparen(w.right)];
        if (!ts.isArrayLiteralExpression(left) || !ts.isArrayLiteralExpression(right) || left.elements.length !== right.elements.length) return false;
        for (const el of [...left.elements, ...right.elements]) {
          const o = ts.isIdentifier(el) ? this.sym(el) : undefined;
          if (!o) return false;
          if (!seen.has(o)) {
            const l2 = length(o);
            if (!l2 || !this.same(l2, L) || l2.c !== L.c || (l2.k === 'len' && l2.X !== (L as { X: string }).X)) return false;
            seen.add(o);
            queue.push(o);
          }
        }
      }
    }
    return true;
  }

  /** `a` and `b` are the same quantity except for their constant (the same variable, the same length or two constants). */
  private same(a: Lin, b: Lin): boolean {
    if (a.k !== b.k) return false;
    if (a.k === 'len') return a.X === (b as { X: string }).X;
    if (a.k === 'var') return a.s === (b as { s: ts.Symbol }).s;
    return true;
  }

  /**
   * What a term (that holds) says about `v` (the index) and the canonical length `T` of the array. `g`: the region
   * where it holds (to use the bounds of another variable, `v < m` with `m ≤ len`).
   */
  private term(t: ts.Expression, v: ts.Symbol | undefined, T: Lin, r: ts.Node, h: Facts, g?: Region) {
    t = unparen(t);
    if (ts.isCallExpression(t) && ts.isPropertyAccessExpression(t.expression) && ts.isIdentifier(t.expression.expression) && t.expression.expression.text === 'Number' && t.expression.name.text === 'isInteger' && t.arguments.length === 1) {
      if (v && this.es(unparen(t.arguments[0]), v)) h.integer = true;
      return;
    }
    if (!ts.isBinaryExpression(t)) {
      // `X.length` as a condition: it is not 0.
      const l0 = this.lin(t, r);
      if (l0?.k === 'len') {
        const c = this.canon(l0, r);
        if (T.k !== 'const' && this.same(c, T)) h.minLen = Math.max(h.minLen ?? 0, 1 - (c.c - T.c));
      }
      return;
    }
    const ops: Partial<Record<ts.SyntaxKind, string>> = { [K.LessThanToken]: '<', [K.LessThanEqualsToken]: '<=', [K.GreaterThanToken]: '>', [K.GreaterThanEqualsToken]: '>=', [K.EqualsEqualsEqualsToken]: '===', [K.ExclamationEqualsEqualsToken]: '!==' };
    let op = ops[t.operatorToken.kind];
    if (!op) return;
    const l = this.lin(t.left, r);
    const d = this.lin(t.right, r);
    if (!l || !d) return;
    let a = this.canon(l, r);
    let b = this.canon(d, r);
    // Normalize: the index (or, if absent, the length) on the left.
    const flip: Record<string, string> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '===': '===', '!==': '!==' };
    const isV = (q: Lin) => q.k === 'var' && !!v && q.s === v && !(T.k === 'var' && T.s === v);
    const isL = (q: Lin) => T.k !== 'const' && this.same(q, T);
    let bRaw = d;
    if (isV(b) || (isL(b) && !isV(a))) [a, b, op, bRaw] = [b, a, flip[op], l];
    if (isV(a)) {
      if (b.k === 'const' && op === '!==') h.notEqual = b.c - a.c;
      if (b.k === 'const' && (op === '>=' || op === '>' || op === '===')) {
        // v + c1 >= m  ⇒  v ≥ m − c1.
        h.lo = Math.max(h.lo ?? -Infinity, b.c - a.c + (op === '>' ? 1 : 0));
        if (op === '===') h.integer = true;
      }
      // v + c1 < L + c2 (L the length, or a constant if the array has fixed length T.c)  ⇒  U = c1 − (c2 − T.c);
      // with `<=`, one less (v + c1 ≤ L + c2 is v + c1 < L + c2 + 1).
      if ((op === '<' || op === '<=') && (isL(b) || (T.k === 'const' && b.k === 'const'))) {
        const U = a.c - (b.c - T.c) - (op === '<=' ? 1 : 0);
        h.U = Math.max(h.U ?? -Infinity, U);
      }
      // v + c1 < w + c2 with w ≤ len + cw (a bound of w: another variable or the length of another array, `boundsOf`):
      // v + c1 < len + cw + c2. If the comparison is the negation of another one (`if (j >= m) break`), it does not hold
      // with w NaN: w must be an integer. And w does not change between this check and the read (the bound is on its value then).
      if ((op === '<' || op === '<=') && g && T.k !== 'const' && ((b.k === 'var' && b.s !== v) || (b.k === 'len' && !isL(b)))) {
        const negated = (t.flags & ts.NodeFlags.Synthesized) !== 0;
        const f = exterior(r);
        let stable = !!f;
        if (f && b.k === 'var') stable = (!negated || this.noNaN(b.s, r)) && !this.breaks(this.writesList(f, b.s), g, r);
        if (f && b.k === 'len') {
          const B = bRaw.k === 'len' ? this.paths.get(bRaw.X) : undefined;
          const cb = B?.expr ? this.cls(B.expr) : undefined;
          stable = !!B && !!cb && !this.breaks(this.shorteners(f, B, cb), g, r);
        }
        if (stable) {
          for (const k of this.boundsOf(b, r)) {
            const L = this.canon({ k: 'len', X: k.X, c: k.c + b.c }, r);
            if (!this.same(L, T)) continue;
            const strict = op === '<' || k.strict;
            h.U = Math.max(h.U ?? -Infinity, a.c - (L.c - T.c) - (strict ? 0 : 1));
          }
        }
      }
    } else if (isL(a) && b.k === 'var' && (op === '>' || op === '>=')) {
      // len + c > w (w ≥ lo, a variable): len ≥ lo + 1 − c.
      const hb: Facts = {};
      this.fromVariable(b.s, undefined, undefined, r, hb);
      if (hb.lo !== undefined) h.minLen = Math.max(h.minLen ?? 0, hb.lo + b.c - (a.c - T.c) + (op === '>' ? 1 : 0));
    } else if (isL(a) && b.k === 'const') {
      // len + c op m
      const c = a.c - T.c;
      let m: number | undefined;
      if (op === '>') m = b.c - c + 1;
      else if (op === '>=' || op === '===') m = b.c - c;
      else if (op === '!==' && b.c - c === 0) m = 1;
      if (m !== undefined) h.minLen = Math.max(h.minLen ?? 0, m);
    }
  }

  /** `a.length === b.length` (with both lengths stable in the region): recorded as equal. */
  private equality(t: ts.Expression, X: Route, cls: Class, g: Region, r: ts.Node) {
    t = unparen(t);
    if (!ts.isBinaryExpression(t) || t.operatorToken.kind !== K.EqualsEqualsEqualsToken) return;
    // Two lengths (`a.length`, or `n` with `const n = a.length`) with the same constant.
    const [l, d] = [this.lin(t.left, r), this.lin(t.right, r)];
    if (l?.k !== 'len' || d?.k !== 'len' || l.c !== d.c) return;
    const A = this.paths.get(l.X);
    const B = this.paths.get(d.X);
    const ca = A?.expr ? this.cls(A.expr) : undefined;
    const cb = B?.expr ? this.cls(B.expr) : undefined;
    const f = exterior(r);
    if (!A || !B || !ca || !cb || !f) return;
    if (this.breaks(this.shorteners(f, A, ca), g, r) || this.breaks(this.shorteners(f, B, cb), g, r)) return;
    // One of them growing also breaks the equality (`b.push(x)` afterwards: `i < b.length` no longer bounds `a`).
    if ((ca === 'list' && this.breaks(this.growths(f, A), g, r)) || (cb === 'list' && this.breaks(this.growths(f, B), g, r))) return;
    void X;
    void cls;
    const root = (k: string) => {
      while (this.equalLins.has(k) && this.equalLins.get(k) !== k) k = this.equalLins.get(k)!;
      return k;
    };
    const [ra, rb] = [root(A.key), root(B.key)];
    if (ra !== rb) this.equalLins.set(rb, ra);
  }

  /** The terms of a condition that hold if it is true (`neg`: if it is false). */
  private terms(c: ts.Expression, neg: boolean, out: ts.Expression[] = []): ts.Expression[] {
    c = unparen(c);
    if (ts.isBinaryExpression(c) && c.operatorToken.kind === (neg ? K.BarBarToken : K.AmpersandAmpersandToken)) {
      this.terms(c.left, neg, out);
      this.terms(c.right, neg, out);
      return out;
    }
    if (ts.isPrefixUnaryExpression(c) && c.operator === K.ExclamationToken) return this.terms(c.operand, !neg, out);
    if (!neg) {
      out.push(c);
      return out;
    }
    // The negation of a comparison: the opposite one. With NaN no comparison is true (`!(i < n)` does not mean
    // `i >= n`), but facts about the index are only used if it is an integer, and a length is never NaN.
    if (ts.isBinaryExpression(c)) {
      const inv: Partial<Record<ts.SyntaxKind, ts.SyntaxKind>> = {
        [K.LessThanToken]: K.GreaterThanEqualsToken, [K.LessThanEqualsToken]: K.GreaterThanToken, [K.GreaterThanToken]: K.LessThanEqualsToken,
        [K.GreaterThanEqualsToken]: K.LessThanToken, [K.EqualsEqualsEqualsToken]: K.ExclamationEqualsEqualsToken, [K.ExclamationEqualsEqualsToken]: K.EqualsEqualsEqualsToken,
      };
      const k = inv[c.operatorToken.kind];
      // A synthetic node with the real children (which are the ones looked at).
      if (k !== undefined) out.push(ts.factory.createBinaryExpression(c.left, k as ts.BinaryOperator, c.right) as ts.Expression);
    }
    return out;
  }

  /** The facts of a condition about (v, X), valid in region `g` for read `r`. */
  private fromCondition(c: ts.Expression, neg: boolean, v: ts.Symbol | undefined, X: Route, cls: Class, g: Region, r: ts.Node, h: Facts) {
    const f = exterior(r)!;
    // Writing the index or shortening the array inside the condition itself: not followed.
    if ((v && this.writesList(c, v).length) || this.shorteners(c, X, cls).length) return;
    const h2: Facts = {};
    const T = this.canon({ k: 'len', X: X.key, c: 0 }, r);
    for (const t of this.terms(c, neg)) this.term(t, v, T, r, h2, g);
    const rv = v ? this.breaks(this.writesList(f, v), g, r) : false;
    const rx = this.breaks(this.shorteners(f, X, cls), g, r);
    if (!rv && h2.lo !== undefined) h.lo = Math.max(h.lo ?? -Infinity, h2.lo);
    if (!rv && h2.integer) h.integer = true;
    if (!rv && h2.notEqual !== undefined) h.notEqual = h2.notEqual;
    if (!rv && !rx && h2.U !== undefined) h.U = Math.max(h.U ?? -Infinity, h2.U);
    if (!rx && h2.minLen !== undefined) h.minLen = Math.max(h.minLen ?? 0, h2.minLen);
  }

  /** `s` always leaves its block (return, throw, break, continue, or a block that ends that way). */
  private exits(s: ts.Statement): boolean {
    if (ts.isReturnStatement(s) || ts.isThrowStatement(s) || ts.isBreakStatement(s) || ts.isContinueStatement(s)) return true;
    if (ts.isBlock(s)) return s.statements.length > 0 && this.exits(s.statements[s.statements.length - 1]);
    if (ts.isIfStatement(s)) return !!s.elseStatement && this.exits(s.thenStatement) && this.exits(s.elseStatement);
    return false;
  }

  /**
   * What is known about the variable `v` itself: integer (an `i32`, or a number that starts as an integer and only
   * changes by integer steps), its lower bound if it only goes up, and its upper bound if it only goes down from `X.length - k`.
   */
  private fromVariable(v: ts.Symbol, X: Route | undefined, cls: Class | undefined, r: ts.Node, h: Facts, prof = 0) {
    if (prof > 6) return;
    const d = v.valueDeclaration;
    const f = exterior(r);
    if (!d || !f) return;
    const ws = this.writesList(f, v);
    if (ts.isParameter(d)) {
      if (ts.isIdentifier(d.name) && this.isI32(d.name) && !ws.some((w) => own(w) !== d.parent)) h.integer = true;
      return;
    }
    if (!ts.isVariableDeclaration(d) || !d.initializer || exterior(d) !== f) return;
    // A nested function that writes it: not followed (a call could change it at any point).
    if (ws.some((w) => own(w) !== own(d))) return;
    // `const i = X.indexOf(x)` (findIndex, lastIndexOf, findLastIndex): an integer in [-1, len - 1], if X is not
    // shortened anywhere in the function.
    {
      const ini = unparen(d.initializer);
      if (ws.length === 0 && ts.isCallExpression(ini) && ts.isPropertyAccessExpression(ini.expression) && ['indexOf', 'findIndex', 'lastIndexOf', 'findLastIndex'].includes(ini.expression.name.text)) {
        h.integer = true;
        h.lo = Math.max(h.lo ?? -Infinity, -1);
        const R = this.path(ini.expression.expression);
        const cl = this.cls(ini.expression.expression);
        if (X && cls && R && cl && R.key === X.key && this.shorteners(f, X, cls).length === 0) h.U = Math.max(h.U ?? -Infinity, 0);
        return;
      }
    }
    let raise = false;
    let goesDown = false;
    let allIntegers = true;
    const assigned: number[] = [];
    const step = (e: ts.Expression): number | undefined => {
      let x = unparen(e);
      if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.BarToken && integerLiteral(x.right) === 0) x = unparen(x.left);
      if (!ts.isBinaryExpression(x) || !(x.operatorToken.kind === K.PlusToken || x.operatorToken.kind === K.MinusToken) || !this.es(unparen(x.left), v)) return undefined;
      const c = integerLiteral(x.right);
      return c === undefined ? undefined : x.operatorToken.kind === K.PlusToken ? c : -c;
    };
    for (const w of ws) {
      if (ts.isPrefixUnaryExpression(w) || ts.isPostfixUnaryExpression(w)) {
        if (w.operator === K.PlusPlusToken) raise = true;
        else goesDown = true;
      } else if (ts.isBinaryExpression(w) && ts.isIdentifier(unparen(w.left))) {
        const k = w.operatorToken.kind;
        const c = integerLiteral(w.right);
        if ((k === K.PlusEqualsToken || k === K.MinusEqualsToken) && c !== undefined) {
          if ((k === K.PlusEqualsToken) === c >= 0) raise = true;
          else goesDown = true;
        } else if (k === K.EqualsToken && c !== undefined) assigned.push(c);
        else if (k === K.EqualsToken && step(w.right) !== undefined) {
          // `k = (k + 2) | 0`, `k = k - 1`: an integer step. (With `| 0` it would wrap past 2^31 - 1, but for that the
          // array would need more than 2^31 elements.)
          if (step(w.right)! >= 0) raise = true;
          else goesDown = true;
        }
        else if (k === K.EqualsToken && this.linInteger(w.right, r, prof)) assigned.push(this.loOf(w.right, r, prof) ?? -Infinity);
        else if (k === K.EqualsToken && this.isI32(w.right)) assigned.push(-Infinity);
        else allIntegers = false;
      } else allIntegers = false;
    }
    const ini = this.lin(d.initializer, d);
    const integerInit = this.isI32(d.initializer) || this.linInteger(d.initializer, r, prof);
    if (allIntegers && integerInit) h.integer = true;
    if (!allIntegers) return;
    if (!goesDown) {
      const lo0 = this.loOf(d.initializer, r, prof);
      if (lo0 !== undefined) {
        const lo = Math.min(lo0, ...assigned);
        if (Number.isFinite(lo)) h.lo = Math.max(h.lo ?? -Infinity, lo);
      }
    }
    // Only goes down from `X.length + c` (c < 0): v ≤ len + c, and X does not change length anywhere in the function.
    // (If v never changes, X growing does not matter: v stays ≤ len − 1.)
    if (X && cls && ini && !raise && assigned.length === 0 && this.shorteners(f, X, cls).length === 0 && !(cls === 'list' && ws.length > 0 && this.grows(f, X))) {
      const T = this.canon({ k: 'len', X: X.key, c: 0 }, r);
      const c = this.canon(ini, r);
      if (this.same(c, T) && (c.k !== 'var' || this.writesList(f, c.s).length === 0)) h.U = Math.max(h.U ?? -Infinity, -(c.c - T.c) - 1);
      if (ws.length === 0 && this.same(c, T) && T.k === 'len') h.iniLen = c.c - T.c;
    }
  }

  /** `e` is an integer: a linear form of integers. */
  private linInteger(e: ts.Expression, r: ts.Node, prof: number): boolean {
    const l = this.lin(e, r);
    if (!l) return false;
    if (l.k !== 'var') return true;
    const h: Facts = {};
    this.fromVariable(l.s, undefined, undefined, r, h, prof + 1);
    return !!h.integer;
  }

  /** A lower bound of `e` (a linear integer), if known. */
  private loOf(e: ts.Expression, r: ts.Node, prof: number): number | undefined {
    const l = this.lin(e, r);
    if (!l) return undefined;
    if (l.k === 'const') return l.c;
    if (l.k === 'len') return l.c;
    const h: Facts = {};
    this.fromVariable(l.s, undefined, undefined, r, h, prof + 1);
    // A variable that never changes (a parameter): whatever the conditions around `r` say holds for it throughout
    // the function (`if (period <= 0) return;` before `for (let i = period + 1; …)`).
    const f = exterior(r);
    if (f && this.writesList(f, l.s).length === 0) {
      for (const q of this.guards(r)) for (const t of this.terms(q.c, q.neg)) this.term(t, l.s, { k: 'const', c: 0 }, r, h);
    }
    return h.lo === undefined ? undefined : h.lo + l.c;
  }

  private intVar(s: ts.Symbol, r: ts.Node): boolean {
    const h: Facts = {};
    this.fromVariable(s, undefined, undefined, r, h);
    return !!h.integer;
  }

  /** An Array that can grow (push, unshift, writing an element): with a decreasing counter, the bound does not hold. */
  private grows(f: ts.Node, X: Route): boolean {
    return this.growths(f, X).length > 0;
  }

  /** What inside `n` can lengthen the Array `X` (`push`, `unshift`, writing an element). */
  private growths(n: ts.Node, X: Route): ts.Node[] {
    const out: ts.Node[] = [];
    const visit = (e: ts.Node) => {
      if (ts.isPropertyAccessExpression(e) && this.path(e.expression)?.key === X.key && ['push', 'unshift'].includes(e.name.text)) out.push(e);
      if (ts.isBinaryExpression(e) && isAssignment(e.operatorToken.kind) && ts.isElementAccessExpression(unparen(e.left)) && this.path((unparen(e.left) as ts.ElementAccessExpression).expression)?.key === X.key) out.push(e);
      ts.forEachChild(e, visit);
    };
    visit(n);
    return out;
  }

  /** The variable of `d` is written somewhere (besides its declaration). */
  written(d: ts.VariableDeclaration): boolean {
    const s = ts.isIdentifier(d.name) ? this.ctx.checker.getSymbolAtLocation(d.name) : undefined;
    const f = exterior(d);
    return !s || !f || this.writesList(f, s).length > 0;
  }

  /**
   * `arr[idx]` is an element (an integer in [0, length)) at this point. With `arr` a variable or a field (`this.f`,
   * `r.pts`) of a typed array, an Array or a string, and `idx` of the form `v`, `v ± c`, `X.length - c` or a constant.
   */
  inRange(n: ts.ElementAccessExpression): boolean {
    const hit = this.cache.get(n);
    if (hit !== undefined) return hit;
    let ok = false;
    try {
      ok = this.test(n);
    } catch {
      ok = false;
    }
    this.cache.set(n, ok);
    return ok;
  }

  /** The conditions around `n`, from the inside out, up to the function containing it (with their region). */
  private guards(n: ts.Node): { c: ts.Expression; neg: boolean; g: Region }[] {
    const guards: { c: ts.Expression; neg: boolean; g: Region }[] = [];
    let child: ts.Node = n;
    for (let p: ts.Node | undefined = n.parent; p && !isFunction(p); child = p, p = p.parent) {
      if ((ts.isForStatement(p) || ts.isWhileStatement(p)) && child === p.statement) {
        const c = ts.isForStatement(p) ? p.condition : p.expression;
        if (c) guards.push({ c, neg: false, g: p.statement });
      } else if (ts.isIfStatement(p) && child === p.thenStatement) guards.push({ c: p.expression, neg: false, g: p.thenStatement });
      else if (ts.isIfStatement(p) && child === p.elseStatement) guards.push({ c: p.expression, neg: true, g: p.elseStatement! });
      else if (ts.isConditionalExpression(p) && child === p.whenTrue) guards.push({ c: p.condition, neg: false, g: p.whenTrue });
      else if (ts.isConditionalExpression(p) && child === p.whenFalse) guards.push({ c: p.condition, neg: true, g: p.whenFalse });
      else if (ts.isBinaryExpression(p) && child === p.right && p.operatorToken.kind === K.AmpersandAmpersandToken) guards.push({ c: p.left, neg: false, g: p.right });
      else if (ts.isBinaryExpression(p) && child === p.right && p.operatorToken.kind === K.BarBarToken) guards.push({ c: p.left, neg: true, g: p.right });
      else if (ts.isBlock(p) || ts.isCaseClause(p) || ts.isDefaultClause(p)) {
        // An earlier `if (…) return;` in the same block: afterwards its negation holds, until the end of the block.
        const sts = p.statements;
        const k = sts.indexOf(child as ts.Statement);
        for (let j = 0; j < k; j++) {
          const s = sts[j];
          if (ts.isIfStatement(s) && !s.elseStatement && this.exits(s.thenStatement)) guards.push({ c: s.expression, neg: true, g: { pos: s.end, end: p.end } });
        }
      }
    }
    return guards;
  }

  /**
   * `v` (a local holding an unproven read) is not undefined at `n` because a condition checks it:
   * `v !== undefined`, `v != null`, `typeof v === 'number'`, `v` as a condition, `v === 3`… (also with an earlier
   * `return`), and nothing writes `v` in the region before `n`. TypeScript also narrows by the assignment (`const v:
   * number | undefined = a[i]` is `number` to it); this tells apart the narrowing that is valid.
   */
  defined(n: ts.Identifier): boolean {
    const v = this.ctx.checker.getSymbolAtLocation(n);
    const f = exterior(n);
    if (!v || !f) return false;
    for (const q of this.guards(n)) {
      if (this.breaks(this.writesList(f, v), q.g, n)) continue;
      for (const t0 of this.terms(q.c, q.neg)) {
        const t = unparen(t0);
        if (this.es(t, v)) return true;
        if (!ts.isBinaryExpression(t)) continue;
        const k = t.operatorToken.kind;
        const [a, b] = this.es(unparen(t.left), v) ? [t.left, unparen(t.right)] : this.es(unparen(t.right), v) ? [t.right, unparen(t.left)] : [undefined, undefined];
        if (a && b) {
          const nothing = b.kind === K.NullKeyword || (ts.isIdentifier(b) && b.text === 'undefined');
          if (k === K.ExclamationEqualsEqualsToken && ts.isIdentifier(b) && b.text === 'undefined') return true;
          if (k === K.ExclamationEqualsToken && nothing) return true;
          if (k === K.EqualsEqualsEqualsToken && (ts.isNumericLiteral(b) || ts.isStringLiteral(b) || b.kind === K.TrueKeyword || b.kind === K.FalseKeyword)) return true;
          // `v < x` true: undefined (NaN when compared) never makes it true. (Not the negation of another: `!(v < x)` holds with NaN.)
          const negated = (t.flags & ts.NodeFlags.Synthesized) !== 0;
          if (!negated && (k === K.LessThanToken || k === K.LessThanEqualsToken || k === K.GreaterThanToken || k === K.GreaterThanEqualsToken)) return true;
        }
        // typeof v === 'number'
        const [x, y] = [unparen(t.left), unparen(t.right)];
        const ty = ts.isTypeOfExpression(x) ? [x, y] : ts.isTypeOfExpression(y) ? [y, x] : undefined;
        if (ty && k === K.EqualsEqualsEqualsToken && this.es(unparen((ty[0] as ts.TypeOfExpression).expression), v) && ts.isStringLiteral(ty[1]) && ty[1].text !== 'undefined') return true;
      }
    }
    return false;
  }

  /**
   * To write `arr[idx]`: `idx` is a non-negative integer bounded by the length of some array (`i < a.length`
   * in `out[i] = …`), so less than 2^31 + c. Outside `arr` there is nothing to throw: it is not written (typed array).
   * Gives that length (`y`, an `a.length` from the conditions) and `b`: idx ≤ y + b.
   */
  bounded(n: ts.ElementAccessExpression): { y: ts.Expression; b: number } | undefined {
    if (this.boundedCache.has(n)) return this.boundedCache.get(n);
    let ok: { y: ts.Expression; b: number } | undefined;
    try {
      const idx = this.lin(n.argumentExpression, n);
      if (idx?.k === 'var') {
        const seen = new Set<string>();
        const ys: ts.PropertyAccessExpression[] = [];
        const visit = (e: ts.Node) => {
          if (ts.isPropertyAccessExpression(e) && e.name.text === 'length' && this.cls(e.expression)) {
            const R = this.path(e.expression);
            if (R && !seen.has(R.key)) {
              seen.add(R.key);
              ys.push(e);
            }
          }
          ts.forEachChild(e, visit);
        };
        for (const q of this.guards(n)) visit(q.c);
        for (const y of ys) {
          const b = this.testBound(n, y.expression);
          if (b !== undefined) {
            ok = { y, b };
            break;
          }
        }
      }
    } catch {
      ok = undefined;
    }
    this.boundedCache.set(n, ok);
    return ok;
  }

  /** `test(n)`: `n` is an element. With `bound`, only that its index is an integer in [0, len(bound) + c). */
  private test(n: ts.ElementAccessExpression, bound?: ts.Expression): boolean {
    const X = this.path(bound ?? n.expression);
    const cls = this.cls(bound ?? n.expression);
    const f = exterior(n);
    if (!X || !cls || !f) return false;
    // A local Array used by a nested function (a call could shorten it), or a variable that a nested function
    // reassigns: not followed.
    if (X.root !== 'this') {
      const root = X.root;
      if (this.writesList(f, root).some((w) => own(w) !== ownerOf(root))) return false;
      if (cls === 'list' && X.props.length === 0 && this.usedInside(f, root)) return false;
    }
    const idx = this.lin(n.argumentExpression, n);
    if (!idx) return false;
    const v = idx.k === 'var' ? idx.s : undefined;
    const guards = this.guards(n);
    this.equalLins.clear();
    this.bounds.clear();
    try {
      // Equal lengths first, since they hold for all the other facts.
      for (const q of guards) for (const t of this.terms(q.c, q.neg)) this.equality(t, X, cls, q.g, n);
      // Then, the bounds of other variables (`if (b.length < m) throw` before `for (…; j < m; …) b[j]`).
      for (const q of guards) for (const t of this.terms(q.c, q.neg)) this.termBound(t, q.c, q.g, n);
      const h: Facts = {};
      if (v) this.fromVariable(v, X, cls, n, h);
      for (const q of guards) this.fromCondition(q.c, q.neg, v, X, cls, q.g, n, h);
      // A typed array of fixed length (`new Float64Array(3)`).
      const T = this.canon({ k: 'len', X: X.key, c: 0 }, n);
      if (T.k === 'const') h.minLen = Math.max(h.minLen ?? 0, T.c);
      // An earlier `X.push(a, b)`, in a block containing the read (it always runs), with nothing shortening X afterwards.
      {
        const f2 = exterior(n)!;
        const shortenings = this.shorteners(f2, X, cls);
        let child: ts.Node = n;
        let sum = 0;
        for (let p: ts.Node | undefined = n.parent; p && !isFunction(p); child = p, p = p.parent) {
          if (!(ts.isBlock(p) || ts.isSourceFile(p))) continue;
          const sts = p.statements;
          const k = sts.indexOf(child as ts.Statement);
          for (let j = 0; j < k; j++) {
            const s = sts[j];
            const c = ts.isExpressionStatement(s) ? unparen(s.expression) : undefined;
            if (!c || !ts.isCallExpression(c) || !ts.isPropertyAccessExpression(c.expression) || !['push', 'unshift'].includes(c.expression.name.text)) continue;
            if (this.path(c.expression.expression)?.key !== X.key || c.arguments.some(ts.isSpreadElement)) continue;
            // Nothing shortens X between the push and the read (not even inside a loop containing both).
            if (shortenings.some((w) => w.getStart() >= s.getEnd() && w.getStart() < n.getStart())) continue;
            if (shortenings.some((w) => { for (let q: ts.Node | undefined = n.parent; q && q !== p; q = q.parent) if (isLoop(q) && inside(w, q)) return true; return false; })) continue;
            sum += c.arguments.length;
          }
        }
        if (sum > 0) h.minLen = Math.max(h.minLen ?? 0, sum);
      }
      // A local Array created with a literal (`const xs = [a, b, c]`) that nothing shortens in the function: at least those.
      if (X.root !== 'this' && X.props.length === 0 && cls === 'list') {
        const d = X.root.valueDeclaration;
        const ini = d && ts.isVariableDeclaration(d) && d.initializer ? unparen(d.initializer) : undefined;
        if (ini && ts.isArrayLiteralExpression(ini) && !ini.elements.some(ts.isSpreadElement) && exterior(d!) === f && this.writesList(f, X.root).length === 0 && !this.breaks(this.shorteners(f, X, cls), { pos: f.pos, end: f.end }, n)) {
          h.minLen = Math.max(h.minLen ?? 0, ini.elements.length);
        }
      }
      if (bound) {
        if (h.iniLen !== undefined && h.minLen !== undefined) h.lo = Math.max(h.lo ?? -Infinity, h.minLen + h.iniLen);
        // idx = v + c ≤ len − 1 − U + c.
        const ok = idx.k === 'var' && !!h.integer && h.lo !== undefined && h.U !== undefined && h.lo + idx.c >= 0 && idx.c - h.U < 2 ** 20;
        if (ok) this.boundB = idx.c - 1 - h.U!;
        return ok;
      }
      if (idx.k === 'const') return idx.c >= 0 && h.minLen !== undefined && idx.c < h.minLen;
      // `X.length - k`: an element if len ≥ k.
      if (idx.k === 'len') {
        const c = this.canon(idx, n);
        return this.same(c, T) && c.c - T.c < 0 && h.minLen !== undefined && h.minLen >= -(c.c - T.c);
      }
      if (h.iniLen !== undefined && h.minLen !== undefined) h.lo = Math.max(h.lo ?? -Infinity, h.minLen + h.iniLen);
      if (!h.integer || h.lo === undefined || h.U === undefined) return false;
      const lo = h.notEqual === h.lo ? h.lo + 1 : h.lo;
      return lo + idx.c >= 0 && idx.c <= h.U;
    } finally {
      this.equalLins.clear();
      this.bounds.clear();
    }
  }

  /** The variable `X` appears inside a nested function other than the one declaring it. */
  /**
   * `X` (`v.legs`) hangs off a local created here with a literal (`const v = { … }`) that only appears as the base of
   * a path to X or of other scalar fields, and not in nested functions: no call has a reference to it.
   */
  private isolated(X: Route): boolean {
    if (X.root === 'this') return false;
    const root = X.root;
    const d = root.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || !d.initializer || !ts.isObjectLiteralExpression(unparen(d.initializer))) return false;
    const f = exterior(d);
    if (!f || this.writesList(f, root).length > 0 || this.usedInside(f, root)) return false;
    let ok = true;
    const visit = (e: ts.Node) => {
      if (!ok) return;
      if (ts.isIdentifier(e) && this.es(e, root) && e !== d.name) {
        // Walk up the path: it must reach X (or leave it through a field that is not an object).
        let h: ts.Expression = e;
        let props = 0;
        while (ts.isPropertyAccessExpression(h.parent) && h.parent.expression === h && props < X.props.length && h.parent.name.text === X.props[props]) {
          h = h.parent;
          props++;
        }
        if (props === X.props.length) return;
        const p = h.parent;
        const scalarField = ts.isPropertyAccessExpression(p) && p.expression === h && !(this.ctx.checker.getTypeAtLocation(p).flags & ts.TypeFlags.Object);
        if (!scalarField) ok = false;
        return;
      }
      ts.forEachChild(e, visit);
    };
    visit(f);
    return ok;
  }

  private usedInside(f: ts.Node, X: ts.Symbol): boolean {
    const owner = ownerOf(X);
    let si = false;
    const visit = (e: ts.Node) => {
      if (si) return;
      if (this.es(e, X) && own(e) !== owner) si = true;
      ts.forEachChild(e, visit);
    };
    visit(f);
    return si;
  }
}

/** The function that declares the variable `s`. */
function ownerOf(s: ts.Symbol): ts.Node | undefined {
  const d = s.valueDeclaration;
  if (!d) return undefined;
  if (ts.isParameter(d)) return d.parent;
  return own(d);
}

// ---- what is done with the value read ----

/**
 * What the code does with the value of `a[i]` (when the index is not proven), and which substitute for `undefined`
 * gives exactly the JS result:
 * - 'num': a number in an operation that converts it with ToNumber (arithmetic, comparisons `<`…, bits, `Math.*`,
 *   `isNaN`): `undefined` behaves like `NaN`.
 * - 'num-store': storing it in an element (as a statement): in a typed array, like `NaN`.
 * - 'cond': as a condition (`if`, `!`, the left side of `||`…): `undefined` is falsy, like `NaN`, `false` or `''`.
 * - 'cmp': `===`/`!==`: the optionals are compared (`undefined === undefined`).
 * - 'text': in a concatenation or a template: the text `"undefined"`.
 * - 'obj': used right away as an object (`a[i].x`, `a[i].m()`, `a[i][j]`): the JS TypeError.
 * - 'other': anything else (storing it in a variable, passing it, returning it): there is no substitute.
 */
export type Usage = 'num' | 'num-store' | 'cond' | 'cmp' | 'text' | 'obj' | 'other';

/** The node and its parent, skipping parentheses (and `f64(x)`, which is the identity in JS). */
/** `n` contains a function (a callback that could do anything). */
function containsFunction(n: ts.Node): boolean {
  if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return true;
  return !!ts.forEachChild(n, (h) => (containsFunction(h) ? true : undefined));
}

export function climb(n: ts.Node): [ts.Node, ts.Node | undefined] {
  let h = n;
  let p = n.parent;
  for (;;) {
    // (`x!` does not change the value in JS: with noUncheckedIndexedAccess, `a[i]!` is `a[i]`.)
    if (p && (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p))) {
      [h, p] = [p, p.parent];
      continue;
    }
    if (p && ts.isCallExpression(p) && p.arguments.length === 1 && p.arguments[0] === h && ts.isIdentifier(p.expression) && p.expression.text === 'f64') {
      [h, p] = [p, p.parent];
      continue;
    }
    return [h, p];
  }
}

/** `n` is in a condition position (its value only counts as truthy or falsy). */
export function inCondition(n: ts.Node): boolean {
  const [h, p] = climb(n);
  if (!p) return false;
  if ((ts.isIfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) && p.expression === h) return true;
  if (ts.isForStatement(p) && p.condition === h) return true;
  if (ts.isConditionalExpression(p) && p.condition === h) return true;
  if (ts.isPrefixUnaryExpression(p) && p.operator === K.ExclamationToken) return true;
  if (ts.isBinaryExpression(p) && (p.operatorToken.kind === K.AmpersandAmpersandToken || p.operatorToken.kind === K.BarBarToken)) {
    // The left side of `||`: if it is falsy, the result is the right side (the value of the left is not used).
    if (p.left === h && p.operatorToken.kind === K.BarBarToken) return true;
    return inCondition(p);
  }
  return false;
}

const NUM_BIN = new Set([
  K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.AsteriskAsteriskToken,
  K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken,
  K.AmpersandToken, K.BarToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken,
]);
const NUM_COMPOUND = new Set([
  K.MinusEqualsToken, K.AsteriskEqualsToken, K.SlashEqualsToken, K.PercentEqualsToken, K.AsteriskAsteriskEqualsToken,
  K.AmpersandEqualsToken, K.BarEqualsToken, K.CaretEqualsToken, K.LessThanLessThanEqualsToken, K.GreaterThanGreaterThanEqualsToken, K.GreaterThanGreaterThanGreaterThanEqualsToken,
]);

/**
 * The use of the value of `n` (not counting `??` or `=== undefined`, which are handled earlier). `numeric`: it is a number.
 * `isString(e)`: `e` is a string (the other operand of a `+`).
 */
export function readUsage(n: ts.Expression, numeric: boolean, isString: (e: ts.Expression) => boolean): Usage {
  const [h, p] = climb(n);
  if (!p) return 'other';
  if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === h && !p.questionDotToken) return 'obj';
  if (inCondition(n)) return 'cond';
  if (ts.isTemplateSpan(p) && p.expression === h) return 'text';
  if (ts.isCallExpression(p) && p.arguments.length === 1 && p.arguments[0] === h && ts.isIdentifier(p.expression) && p.expression.text === 'String') return 'text';
  if (ts.isBinaryExpression(p)) {
    const k = p.operatorToken.kind;
    const other = p.left === h ? p.right : p.left;
    if (k === K.EqualsEqualsEqualsToken || k === K.ExclamationEqualsEqualsToken) return 'cmp';
    if (k === K.PlusToken && isString(other)) return 'text';
    if (p.right === h && k === K.PlusEqualsToken && isString(p.left)) return 'text';
    if (!numeric) return 'other';
    if (NUM_BIN.has(k) || k === K.PlusToken) return 'num';
    if (p.right === h && (NUM_COMPOUND.has(k) || k === K.PlusEqualsToken)) return 'num';
    // Storing into an element of a typed array (as a statement: the value of the assignment is not used).
    if (p.right === h && k === K.EqualsToken && ts.isElementAccessExpression(unparen(p.left)) && ts.isExpressionStatement(p.parent)) return 'num-store';
    return 'other';
  }
  if (!numeric) return 'other';
  if (ts.isPrefixUnaryExpression(p) && (p.operator === K.MinusToken || p.operator === K.PlusToken || p.operator === K.TildeToken)) return 'num';
  if (ts.isCallExpression(p) && p.arguments.includes(h as ts.Expression)) {
    const f = unparen(p.expression);
    if (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Math') return 'num';
    if (ts.isIdentifier(f) && (f.text === 'isNaN' || f.text === 'isFinite')) return 'num';
    if (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Number' && ['isFinite', 'isInteger', 'isSafeInteger'].includes(f.name.text)) return 'num';
  }
  return 'other';
}
