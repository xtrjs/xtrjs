// Generics: generic functions, classes, methods and records (one copy per type). Each exported function runs in
// Node and in Rust with the same inputs (tests/generics.test.ts).

// ---- generic functions: explicit and inferred arguments, recursion, constraints ----

function id<T>(x: T): T {
  return x;
}

function last<T>(xs: T[]): T | undefined {
  return xs.length > 0 ? xs[(xs.length - 1) | 0] : undefined;
}

function swap<T>(xs: T[], i: i32, j: i32): void {
  if (i < 0 || i >= xs.length || j < 0 || j >= xs.length) return;
  const t = xs[i];
  xs[i] = xs[j];
  xs[j] = t;
}

function reverse<T>(xs: T[]): void {
  let i: i32 = 0;
  let j: i32 = (xs.length - 1) | 0;
  while (i < j) {
    swap(xs, i, j);
    i = (i + 1) | 0;
    j = (j - 1) | 0;
  }
}

/** Recursion: counts the elements satisfying `x === v` from `i`. */
function count<T>(xs: T[], v: T, i: i32): i32 {
  if (i >= xs.length) return 0;
  return ((xs[i] === v ? 1 : 0) + count(xs, v, (i + 1) | 0)) | 0;
}

function repeats<T>(v: T, n: i32): T[] {
  const out: T[] = [];
  for (let i: i32 = 0; i < n; i++) out.push(v);
  return out;
}

type Pair<A, B> = { a: A; b: B };

function pair<A, B>(a: A, b: B): Pair<A, B> {
  return { a, b };
}

function maxBy<T extends Measurable>(xs: T[]): f64 {
  let m = -Infinity;
  for (const x of xs) m = Math.max(m, x.measurement());
  return m;
}

interface WithX {
  x: f64;
}
type Point = { x: f64; y: f64 };

function sumX<T extends WithX>(ps: T[]): f64 {
  return ps.reduce((s, p) => s + p.x, 0);
}

export function functions(a: f64, n: i32, s: string): string {
  const xs: f64[] = [a, 2, 3.5, a];
  const ns: i32[] = [n, 1, 2];
  const ss = ['x', s, 'y'];
  reverse(xs);
  reverse(ns);
  reverse(ss);
  const p = pair(a, s);
  const q = pair<i32, boolean>(n, true);
  const ps: Point[] = [{ x: a, y: 1 }, { x: 2, y: 3 }];
  const r = repeats(s, 3);
  return `${id(a)} ${id(n)} ${id(s)} ${last(xs) ?? -1} ${last(ns) ?? -1} ${last(ss) ?? '-'} ${xs.join(',')} ${ns.join(',')} ${ss.join(',')} ${count(xs, a, 0)} ${count(ss, s, 0)} ${p.a} ${p.b} ${q.a} ${q.b} ${sumX(ps)} ${r.join('|')} ${last<f64>([]) ?? -2}`;
}

// ---- callbacks inside a generic function ----

function filterNotEqual<T>(xs: T[], v: T): T[] {
  return xs.filter((x) => x !== v);
}

function indices<T>(xs: T[]): i32[] {
  return xs.map((_, i) => i);
}

export function callbacks(a: f64, s: string): string {
  const xs: f64[] = [a, 1, a, 2];
  const ss = [s, 'b', s];
  return `${filterNotEqual(xs, a).join(',')} ${filterNotEqual(ss, s).join(',')} ${indices(ss).join(',')} ${xs.map((x) => id(x) * 2).join(',')}`;
}

// ---- generic classes ----

class Stack<T> {
  items: T[] = [];
  push(v: T): void {
    this.items.push(v);
  }
  pop(): T | undefined {
    return this.items.pop();
  }
  get size(): i32 {
    return this.items.length;
  }
  mapTo<U>(f: Converter<T, U>): Stack<U> {
    const out = new Stack<U>();
    for (const v of this.items) out.push(f.convert(v));
    return out;
  }
}

abstract class Converter<A, B> {
  abstract convert(a: A): B;
}

class ToText extends Converter<f64, string> {
  convert(a: f64): string {
    return `<${a}>`;
  }
}

class Boxed<T> {
  v: T;
  constructor(v: T) {
    this.v = v;
  }
  describe(): string {
    return 'boxed';
  }
}

class NamedBox<T> extends Boxed<T> {
  name: string;
  constructor(v: T, name: string) {
    super(v);
    this.name = name;
  }
  describe(): string {
    return `boxed ${this.name}`;
  }
}

class Label<T> extends NamedBox<T> {
  describe(): string {
    return `label ${this.name}`;
  }
}

abstract class Measurable {
  abstract measurement(): f64;
}

class Segment extends Measurable {
  l: f64;
  constructor(l: f64) {
    super();
    this.l = l;
  }
  measurement(): f64 {
    return this.l;
  }
}

function describeAll<T>(cs: Boxed<T>[]): string {
  let s = '';
  for (const c of cs) {
    s += c.describe();
    if (c instanceof NamedBox) s += `[${c.name}]`;
    if (c instanceof Label) s += '!';
    s += ';';
  }
  return s;
}

export function classes(a: f64, n: i32, s: string): string {
  const p = new Stack<f64>();
  p.push(a);
  p.push(a * 2);
  const ps = new Stack<string>();
  ps.push(s);
  const t = p.mapTo(new ToText());
  const taken = p.pop();
  const cs: Boxed<f64>[] = [new Boxed(a), new NamedBox(a, 'x'), new Label<f64>(a, 'r')];
  const ci: Boxed<i32>[] = [new NamedBox(n, s)];
  const segs = [new Segment(a), new Segment(3)];
  const another = cs[0];
  another.v = 7;
  return `${p.size} ${ps.size} ${taken ?? -1} ${t.pop() ?? '-'} ${t.size} ${describeAll(cs)} ${describeAll(ci)} ${cs[0].v} ${maxBy(segs)} ${cs.length > 1 && cs[1] instanceof NamedBox}`;
}

// ---- a generic Map inside a class ----

class Index<K, V> {
  m: Map<K, V[]> = new Map<K, V[]>();
  add(k: K, v: V): void {
    if (!this.m.has(k)) this.m.set(k, [v]);
    else this.m.get(k)!.push(v);
  }
  howMany(k: K): i32 {
    return this.m.get(k)?.length ?? 0;
  }
  last(k: K): V {
    return this.m.get(k)!.at(-1)!;
  }
}

export function index(ws: string[]): string {
  const ix = new Index<string, i32>();
  ws.forEach((w, i) => ix.add(w, i));
  let out = '';
  for (const w of ws) out += `${w}:${ix.howMany(w)}/${ix.last(w)} `;
  return out;
}

// ---- self-referential structures, non-generic subclasses of a generic base, generic methods ----

class Node<T> {
  v: T;
  sig: Node<T> | null = null;
  constructor(v: T) {
    this.v = v;
  }
}

class List<T> {
  head: Node<T> | null = null;
  n: i32 = 0;
  put(v: T): void {
    const node = new Node(v);
    node.sig = this.head;
    this.head = node;
    this.n = (this.n + 1) | 0;
  }
  first(): T | undefined {
    return this.head?.v;
  }
  aArray(): T[] {
    const out: T[] = [];
    for (let k = this.head; k !== null; k = k.sig) out.push(k.v);
    return out;
  }
}

class Tree<T> {
  v: T;
  children: Tree<T>[] = [];
  constructor(v: T) {
    this.v = v;
  }
  count(): i32 {
    let n: i32 = 1;
    for (const h of this.children) n = (n + h.count()) | 0;
    return n;
  }
}

class Counter extends Boxed<i32> {
  inc(): void {
    this.v = (this.v + 1) | 0;
  }
  describe(): string {
    return `counter ${this.v}`;
  }
}

class Util {
  static wraps<T>(v: T): Boxed<T> {
    return new Boxed(v);
  }
  repeats<T>(v: T, n: i32): T[] {
    return repeats(v, n);
  }
}

function search<T>(m: Map<string, T>, k: string, def: T): T {
  return m.get(k) ?? def;
}

function firstOptional<T>(x: T | undefined, def: T): T {
  return x === undefined ? def : x;
}

export function structs(a: f64, n: i32, s: string): string {
  const l = new List<string>();
  l.put(s);
  l.put('z');
  const ln = new List<f64>();
  ln.put(a);
  const t = new Tree(s);
  t.children.push(new Tree('h1'));
  t.children[0].children.push(new Tree(s));
  const c = new Counter(n);
  c.inc();
  const cs: Boxed<i32>[] = [c, new Boxed(n)];
  const u = new Util();
  const m = new Map<string, f64>();
  m.set(s, a);
  const e = Util.wraps(a);
  const opt: f64 | undefined = n > 0 ? a : undefined;
  return `${l.aArray().join(',')} ${l.first() ?? '-'} ${ln.first() ?? -1} ${l.n} ${t.count()} ${describeAll(cs)} ${c instanceof Counter} ${e.v} ${u.repeats(n, 2).join(',')} ${search(m, s, -1)} ${search(m, 'another', -1)} ${firstOptional(opt, 9)} ${firstOptional<string>(undefined, s)}`;
}
