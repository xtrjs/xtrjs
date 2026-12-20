// Classes: each exported function runs in Node and in Rust with the same inputs (tests/classes.test.ts).

class Vec2 {
  x: f64;
  y: f64;
  constructor(x: f64, y: f64) {
    this.x = x;
    this.y = y;
  }
  add(o: Vec2): Vec2 {
    return new Vec2(this.x + o.x, this.y + o.y);
  }
  scale(k: f64): void {
    this.x *= k;
    this.y *= k;
  }
  get length(): f64 {
    return Math.hypot(this.x, this.y);
  }
  set length(v: f64) {
    const l = this.length;
    this.scale(v / l);
  }
  static readonly ZERO_X = 0;
  static of(x: f64): Vec2 {
    return new Vec2(x, x);
  }
}

export function vectors(a: f64, b: f64): f64 {
  const p = new Vec2(a, b);
  const q = p.add(Vec2.of(1));
  q.scale(2);
  q.length = 10;
  return q.x + q.y * 1000 + p.length + Vec2.ZERO_X;
}

// References: two names, the same object.
class Counter {
  n: i32 = 0;
  readonly label: string;
  #hidden: f64 = 1.5;
  private step: i32 = 1;
  constructor(label: string) {
    this.label = label;
  }
  inc(): i32 {
    this.n = (this.n + this.step) | 0;
    this.#hidden *= 2;
    return this.n;
  }
  get hidden(): f64 {
    return this.#hidden;
  }
}

function bump(c: Counter, times: i32): void {
  for (let i: i32 = 0; i < times; i++) c.inc();
}

export function alias(times: i32): string {
  const a = new Counter('a');
  const b = a;
  bump(b, times);
  a.n++;
  b.n = (b.n + 10) | 0;
  const c = new Counter('c');
  return `${a.label}:${a.n}:${b.n}:${a === b}:${a === c}:${c.n}:${a.hidden}`;
}

// Linked lists: optional instance fields, traversals and cycles.
class Node {
  value: f64;
  next: Node | null = null;
  constructor(value: f64) {
    this.value = value;
  }
}

export function list(n: i32): f64 {
  let head: Node | null = null;
  for (let i: i32 = 0; i < n; i++) {
    const nd = new Node(f64(i));
    nd.next = head;
    head = nd;
  }
  let s: f64 = 0;
  let p = head;
  while (p !== null) {
    s = s * 2 + p.value;
    p = p.next;
  }
  return s;
}

export function cycle(n: i32): f64 {
  const a = new Node(1);
  const b = new Node(2);
  a.next = b;
  b.next = a;
  let p: Node | null = a;
  let s: f64 = 0;
  for (let i: i32 = 0; i < n && p !== null; i++) {
    s += p.value;
    p = p.next;
  }
  return s;
}

// Inheritance: overriding, super, instanceof, abstract.
abstract class Shape {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  abstract area(): f64;
  describe(): string {
    return `${this.name}=${this.area().toFixed(2)}`;
  }
}

class Rect extends Shape {
  w: f64;
  h: f64;
  constructor(w: f64, h: f64) {
    super('rect');
    this.w = w;
    this.h = h;
  }
  area(): f64 {
    return this.w * this.h;
  }
}

class Square extends Rect {
  constructor(s: f64) {
    super(s, s);
    this.name = 'square';
  }
  describe(): string {
    return `[${super.describe()}]`;
  }
}

class Circle extends Shape {
  r: f64 = 1;
  constructor(r: f64) {
    super('circle');
    this.r = r;
  }
  area(): f64 {
    return Math.PI * this.r * this.r;
  }
}

export function figures(k: f64): string {
  const shapes: Shape[] = [new Rect(k, 2), new Square(k), new Circle(k)];
  let out = '';
  let rects: i32 = 0;
  for (const s of shapes) {
    out += s.describe() + ';';
    if (s instanceof Rect) rects++;
    if (s instanceof Square) out += `side=${s.w};`;
  }
  const total = shapes.reduce((acc, s) => acc + s.area(), 0);
  return `${out}${rects}:${total.toFixed(3)}`;
}

// Binary search tree (recursion over instances).
class Tree {
  key: i32;
  left: Tree | undefined;
  right: Tree | undefined;
  constructor(key: i32) {
    this.key = key;
  }
  insert(k: i32): void {
    if (k < this.key) {
      if (this.left === undefined) this.left = new Tree(k);
      else this.left.insert(k);
    } else if (this.right === undefined) this.right = new Tree(k);
    else this.right.insert(k);
  }
  walk(out: i32[]): void {
    if (this.left !== undefined) this.left.walk(out);
    out.push(this.key);
    this.right?.walk(out);
  }
  depth(): i32 {
    const l = this.left?.depth() ?? 0;
    const r = this.right?.depth() ?? 0;
    return (Math.max(l, r) + 1) | 0;
  }
}

export function tree(xs: i32[]): string {
  if (xs.length === 0) return '';
  const t = new Tree(xs[0]);
  for (let i: i32 = 1; i < xs.length; i++) t.insert(xs[i]);
  const out: i32[] = [];
  t.walk(out);
  return `${out.join(',')}|${t.depth()}`;
}

// Inherited and dispatched getters/setters.
class Temp {
  #c: f64 = 0;
  get celsius(): f64 {
    return this.#c;
  }
  set celsius(v: f64) {
    this.#c = v;
  }
  get kelvin(): f64 {
    return this.#c + 273.15;
  }
}

class Clamped extends Temp {
  raw: f64 = 0;
  get celsius(): f64 {
    return this.raw;
  }
  set celsius(v: f64) {
    this.raw = Math.max(v, -273.15);
  }
}

export function temperatures(v: f64): string {
  const a = new Temp();
  const b: Temp = new Clamped();
  a.celsius = v;
  b.celsius = v;
  b.celsius += 1;
  return `${a.celsius}|${a.kelvin}|${b.celsius}|${b.kelvin}|${b instanceof Clamped}|${a instanceof Clamped}`;
}

// Arrays of instances, callbacks, optionals.
class Item {
  name: string;
  qty: i32;
  price: f64;
  tag?: string;
  constructor(name: string, qty: i32, price: f64) {
    this.name = name;
    this.qty = qty;
    this.price = price;
  }
  total(): f64 {
    return f64(this.qty) * this.price;
  }
}

function expensive(items: Item[], min: f64): Item | undefined {
  return items.find((it) => it.total() >= min);
}

function label(it?: Item): string {
  if (it === undefined) return 'none';
  return it.tag ?? it.name;
}

export function inventory(n: i32, min: f64): string {
  const items: Item[] = [];
  for (let i: i32 = 0; i < n; i++) items.push(new Item(`i${i}`, i, 1.5 * f64(i)));
  items.forEach((it) => {
    if (((it.qty % 2) | 0) === 0) it.tag = 'even';
  });
  items.sort((a, b) => b.total() - a.total());
  const first = items.length > 0 ? items[0] : undefined;
  const c = expensive(items, min);
  if (c !== undefined) c.name += '*';
  const names = items.filter((it) => it.total() > 2).map((it) => it.name);
  return `${names.join(',')}|${label(first)}|${label(c)}|${label()}|${items.indexOf(c ?? new Item('', 0, 0))}|${first === c}`;
}

export function long_(n: i32): f64 {
  let head: Node | null = null;
  for (let i: i32 = 0; i < n; i++) {
    const nd = new Node(1);
    nd.next = head;
    head = nd;
  }
  let s: f64 = 0;
  for (let p = head; p !== null; p = p.next) s += p.value;
  return s;
}

async function sumList(n: i32): Promise<f64> {
  return list(n) + cycle(n);
}

export async function parallel(n: i32): Promise<f64> {
  const [a, b] = await Promise.all([sumList(n), sumList((n + 1) | 0)]);
  const t = new Tree(n);
  t.insert(1);
  return a + b + f64(t.depth());
}

export function optionals(k: f64): f64 {
  const xs: (Vec2 | undefined)[] = [new Vec2(k, 1), undefined];
  const y = xs[0];
  let a: Vec2 | undefined = undefined;
  if (k > 0) a = new Vec2(2, 2);
  if (a) a.x = 5;
  for (const v of xs) if (v !== undefined) v.scale(2);
  xs.forEach((v) => {
    if (v) v.y += 1;
  });
  return (y === undefined ? -1 : y.x + y.y) + (a?.length ?? -1);
}
