// On-device check of the second batch of classes: fields that are collections (Array, Map, Set, records,
// instances, cycles), `x++`/`--x` inside expressions and `super.x` on accessors, inside exported functions.
// It is tests/fixtures/classes2.ts with prefixed names (C3…, c3…): functions and classes share one namespace in
// the app. checks/js/classes3.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.

// ---- `x++` as an expression (variables, record and instance fields, accessors) and `super.x = …` (accessors) ----

type C3Pair = { n: f64; k: i32 };

class C3Counter {
  n: f64 = 0;
  k: i32 = 0;
  get v(): f64 {
    return this.n * 2;
  }
  set v(x: f64) {
    this.n = x;
  }
}

export function c3Increments(x: f64): f64 {
  const c = new C3Counter();
  const a = c.n++ + ++c.n * 10;
  const b = f64(c.k++) + f64(--c.k) * 100;
  const r: C3Pair = { n: x, k: 7 };
  const s = r.n++ + r.n-- * 3 + f64(++r.k);
  const t = c.v++ + c.v;
  const xs = [1.5, 2.5, 3.5];
  let j: i32 = 0;
  const y = xs[j++] + xs[j++] * 10;
  let z = x;
  const w = z++ + --z;
  return a + b * 1e3 + s * 1e6 + t + y * 1e9 + c.n + r.n + f64(r.k) + f64(j) + w;
}

class C3Base {
  x: f64 = 1;
  #m: f64 = 0;
  get m(): f64 {
    return this.#m;
  }
  set m(v: f64) {
    this.#m = v * 2;
  }
}

class C3Child extends C3Base {
  constructor(k: f64) {
    super();
    super.m = k;
  }
  get m(): f64 {
    return super.m + 1000;
  }
  set m(v: f64) {
    super.m = v + 1;
  }
  put(k: f64): f64 {
    super.m = k;
    super.m += 2;
    return this.x + super.m + this.m;
  }
}

export function c3SuperAssign(k: f64): f64 {
  const h = new C3Child(k);
  const a = h.x;
  h.m = 5;
  return a + h.m * 10 + h.put(k) * 1000;
}

function c3SumUpTo(n: i32, x: f64): f64 {
  let s = 0;
  let i: i32 = 0;
  while (i++ < n) s += x++;
  const xs = [1, 2, 3];
  xs.forEach((v) => {
    s += v * f64(i--);
  });
  return s + x + f64(i);
}

export function c3IncrementsInLoops(n: i32): f64 {
  return c3SumUpTo(n, 0.5);
}

// ---- Fields that are collections (Array, Map, Set, records) ----

type C3Point = { x: f64; y: f64 };

class C3Stack {
  items: f64[] = [];
  names: string[] = [];
  push(v: f64): void {
    this.items.push(v);
  }
  pop(): f64 {
    return this.items.pop() ?? -1;
  }
  get cap(): f64 {
    return this.items.length > 0 ? this.items[(this.items.length - 1) | 0] : NaN;
  }
  sum(): f64 {
    let s = 0;
    for (const v of this.items) s += v;
    return s;
  }
  doubleUp(): void {
    for (let i: i32 = 0; i < this.items.length; i++) this.items[i] *= 2;
  }
  copy(): f64[] {
    return [...this.items];
  }
  filter(min: f64): void {
    this.items = this.items.filter((v) => v >= min);
  }
}

export function c3Stacks(n: i32): f64 {
  const p = new C3Stack();
  for (let i: i32 = 0; i < n; i++) p.push(f64(i) * 1.5);
  const q = p;
  q.push(100);
  const t = p.cap;
  const c = p.copy();
  c.push(7);
  p.doubleUp();
  p.filter(3);
  const x = p.pop();
  p.names.push(`n${n}`);
  q.names.push('other');
  return p.sum() + t * 1000 + x + f64(c.length) * 1e6 + f64(p.items.length) * 1e9 + f64(q.names[0].length) + f64(p.names.length) * 0.5;
}

class C3Box {
  min: C3Point = { x: 0, y: 0 };
  max: C3Point;
  constructor(w: f64) {
    this.max = { x: w, y: w };
  }
  area(): f64 {
    return (this.max.x - this.min.x) * (this.max.y - this.min.y);
  }
  moves(d: f64): void {
    this.min.x += d;
    this.max.x += d;
    this.max.y++;
  }
  center(): void {
    this.min = { x: -this.max.x / 2, y: -this.max.y / 2 };
  }
}

export function c3Boxes(w: f64): f64 {
  const c = new C3Box(w);
  const a = c.area();
  c.moves(1);
  const b = c.area();
  c.center();
  return a + b * 100 + c.area() * 1e4 + c.min.x;
}

class C3Node {
  value: f64;
  children: C3Node[] = [];
  parent: C3Node | null = null;
  constructor(v: f64) {
    this.value = v;
  }
  append(h: C3Node): void {
    h.parent = this;
    this.children.push(h);
  }
  total(): f64 {
    let s = this.value;
    for (const h of this.children) s += h.total();
    return s;
  }
  loopDepth(): i32 {
    let d: i32 = 0;
    for (let i: i32 = 0; i < this.children.length; i++) d = Math.max(d, this.children[i].loopDepth());
    return (d + 1) | 0;
  }
}

export function c3TreeNodes(n: i32): f64 {
  const root = new C3Node(1);
  let actual = root;
  for (let i: i32 = 0; i < n; i++) {
    const h = new C3Node(f64(i));
    actual.append(h);
    if (((i % 3) | 0) === 0) actual = h;
    actual.append(new C3Node(0.5));
  }
  return root.total() + f64(root.loopDepth()) * 1000 + (root.children.length > 0 && root.children[0].parent === root ? 1e6 : 0);
}

class C3Frequencies {
  count: Map<string, i32> = new Map<string, i32>();
  seen: Set<string> = new Set<string>();
  ve(s: string): void {
    const k = this.count.get(s) ?? 0;
    this.count.set(s, (k + 1) | 0);
    this.seen.add(s);
  }
  text(): string {
    let t = '';
    for (const [k, v] of this.count) t += `${k}=${v};`;
    return t + this.seen.size;
  }
}

export function c3Frequencies(xs: string[]): string {
  const f = new C3Frequencies();
  for (const x of xs) f.ve(x);
  f.count.delete('b');
  return f.text() + (f.seen.has('a') ? '+' : '-');
}

// Shapes that read the field while changing it: the arguments are evaluated before taking the borrow (as in JS,
// which already holds the object: the result is the same as long as the field is not replaced).
class C3Series {
  xs: f64[] = [];
  m: Map<string, f64> = new Map<string, f64>();
  s: Set<f64> = new Set<f64>();
  p: C3Point = { x: 1, y: 2 };
  rows: f64[][] = [];
  length(): f64 {
    return f64(this.xs.length);
  }
  grows(n: i32): f64 {
    for (let i: i32 = 0; i < n; i++) {
      this.xs.push(f64(this.xs.length) + this.length());
      this.m.set(`k${(i % 3) | 0}`, (this.m.get(`k${(i % 3) | 0}`) ?? 0) + this.xs[i]);
      this.s.add(f64(this.s.size));
    }
    for (let i: i32 = 1; i < this.xs.length; i++) {
      this.xs[i] += this.xs[(i - 1) | 0];
      this.xs[(i - 1) | 0] = this.xs[i] - this.length();
    }
    this.p.x = this.p.y + f64(this.xs.length);
    this.p.y += this.p.x;
    this.rows.push([this.p.x, this.p.y]);
    if (this.rows.length > 0) this.rows[0][1] = this.rows[0][0] + f64(this.rows.length);
    let t = 0;
    for (const [k, v] of this.m) t += v * f64(k.length);
    return t + this.xs.reduce((a, b) => a + b, 0) + this.p.x * 10 + this.p.y + this.rows[0][1] + f64(this.s.size);
  }
}

export function c3Series(n: i32): f64 {
  return new C3Series().grows(n);
}

// Cycles through collection fields (broken when the exported call ends) and long chains (no recursion).
class C3Vertex {
  id: i32;
  exits: C3Vertex[] = [];
  byName: Map<string, C3Vertex> = new Map<string, C3Vertex>();
  constructor(id: i32) {
    this.id = id;
  }
}

export function c3CyclicGraph(n: i32): i32 {
  const vs: C3Vertex[] = [];
  for (let i: i32 = 0; i < n; i++) vs.push(new C3Vertex(i));
  if (vs.length === 0) return 0;
  for (let i: i32 = 0; i < vs.length; i++) {
    const a = vs[i];
    const b = i + 1 < vs.length ? vs[i + 1] : vs[0];
    a.exits.push(b);
    b.byName.set(`from${a.id}`, a);
  }
  let s: i32 = 0;
  for (const v of vs) s = (((s + v.exits.length) | 0) + v.byName.size) | 0;
  return s;
}

export function c3LongString(n: i32): i32 {
  const root = new C3Vertex(0);
  let v = root;
  for (let i: i32 = 1; i < n; i++) {
    const w = new C3Vertex(i);
    v.exits.push(w);
    v = w;
  }
  let k: i32 = 0;
  let x: C3Vertex | undefined = root;
  while (x !== undefined) {
    k = (k + 1) | 0;
    x = x.exits.length > 0 ? x.exits[0] : undefined;
  }
  return k;
}

// Inheritance: the base class field is used by the subclass methods; overrides that change it.
class C3Record {
  lines: string[] = [];
  annotate(s: string): void {
    this.lines.push(s);
  }
  summary(): string {
    return this.lines.join('|');
  }
}
class C3CountedRecord extends C3Record {
  times: Map<string, i32> = new Map<string, i32>();
  annotate(s: string): void {
    super.annotate(`${this.lines.length}:${s}`);
    this.times.set(s, ((this.times.get(s) ?? 0) + 1) | 0);
  }
  summary(): string {
    let t = super.summary();
    this.times.forEach((v, k) => {
      t += ` ${k}x${v}`;
    });
    return t;
  }
}

export function c3Records(xs: string[]): string {
  const rs: C3Record[] = [new C3Record(), new C3CountedRecord()];
  for (const r of rs) for (const x of xs) r.annotate(x);
  return rs.map((r) => r.summary()).join(' / ');
}

// for … of over an Array field of values: like the JS iterator, it sees what the body adds or removes.
class C3Queue {
  xs: f64[] = [];
  children: C3Queue[] = [];
  put(v: f64): void {
    this.xs.push(v);
  }
  handle(cap: i32): f64 {
    let s = 0;
    for (const v of this.xs) {
      s += v;
      if (this.xs.length < cap) this.put(v + 1);
      if (v > 3) this.xs.pop();
    }
    for (const [i, h] of this.children.entries()) {
      h.put(f64(i));
      if (this.children.length < 4) this.children.push(new C3Queue());
    }
    return s + f64(this.xs.length) * 1000 + f64(this.children.length) * 1e6;
  }
}

export function c3Queues(n: i32): f64 {
  const c = new C3Queue();
  for (let i: i32 = 0; i < n; i++) c.put(f64(i));
  c.children.push(new C3Queue());
  return c.handle((n + 5) | 0);
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
