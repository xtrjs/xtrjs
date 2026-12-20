// On-device check of classes: classes used inside exported functions (instances,
// inheritance, super, instanceof, getters/setters, statics, identity, a Map of instances) and custom error classes
// that escape uncaught to JS (XTR_CUSTOM_ERROR → __xtrMakeError), also from an async export.
// checks/js/classes.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.

class ClVec {
  x: f64;
  y: f64;
  constructor(x: f64, y: f64) {
    this.x = x;
    this.y = y;
  }
  add(o: ClVec): ClVec {
    return new ClVec(this.x + o.x, this.y + o.y);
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
  static of(x: f64): ClVec {
    return new ClVec(x, x);
  }
}

export function clVectors(a: f64, b: f64): f64[] {
  const p = new ClVec(a, b);
  const q = p.add(ClVec.of(1));
  q.scale(2);
  q.length = 10;
  return [q.x, q.y, p.length, ClVec.ZERO_X, ClVec.of(2).length];
}

class ClCounter {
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

function clBump(c: ClCounter, times: i32): void {
  for (let i: i32 = 0; i < times; i++) c.inc();
}

export function clAlias(times: i32): string {
  const a = new ClCounter('a');
  const b = a;
  clBump(b, times);
  a.n++;
  b.n = (b.n + 10) | 0;
  const c = new ClCounter('c');
  const xs: ClCounter[] = [a, c, a];
  xs[2].inc();
  return `${a.label}:${a.n}:${b.n}:${a === b}:${a === c}:${c.n}:${a.hidden}:${xs[0] === xs[2]}:${xs.indexOf(c)}`;
}

class ClNode {
  value: f64;
  next: ClNode | null = null;
  constructor(value: f64) {
    this.value = value;
  }
}

export function clList(n: i32): f64 {
  let head: ClNode | null = null;
  for (let i: i32 = 0; i < n; i++) {
    const nd = new ClNode(f64(i));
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

export function clCycle(n: i32): f64 {
  const a = new ClNode(1);
  const b = new ClNode(2);
  a.next = b;
  b.next = a;
  let p: ClNode | null = a;
  let s: f64 = 0;
  for (let i: i32 = 0; i < n && p !== null; i++) {
    s += p.value;
    p = p.next;
  }
  return s;
}

abstract class ClShape {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  abstract area(): f64;
  describe(): string {
    return `${this.name}=${this.area().toFixed(2)}`;
  }
}

class ClRect extends ClShape {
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

class ClSquare extends ClRect {
  constructor(s: f64) {
    super(s, s);
    this.name = 'square';
  }
  describe(): string {
    return `[${super.describe()}]`;
  }
}

class ClCircle extends ClShape {
  r: f64 = 1;
  constructor(r: f64) {
    super('circle');
    this.r = r;
  }
  area(): f64 {
    return Math.PI * this.r * this.r;
  }
}

export function clShapes(k: f64): string {
  const shapes: ClShape[] = [new ClRect(k, 2), new ClSquare(k), new ClCircle(k)];
  let out = '';
  let rects: i32 = 0;
  for (const s of shapes) {
    out += s.describe() + ';';
    if (s instanceof ClRect) rects++;
    if (s instanceof ClSquare) out += `side=${s.w};`;
    if (s instanceof ClCircle) out += `r=${s.r};`;
  }
  const total = shapes.reduce((acc, s) => acc + s.area(), 0);
  return `${out}${rects}:${total.toFixed(3)}`;
}

class ClTree {
  key: i32;
  left: ClTree | undefined;
  right: ClTree | undefined;
  constructor(key: i32) {
    this.key = key;
  }
  insert(k: i32): void {
    if (k < this.key) {
      if (this.left === undefined) this.left = new ClTree(k);
      else this.left.insert(k);
    } else if (this.right === undefined) this.right = new ClTree(k);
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

export function clTree(xs: i32[]): string {
  if (xs.length === 0) return '';
  const t = new ClTree(xs[0]);
  for (let i: i32 = 1; i < xs.length; i++) t.insert(xs[i]);
  const out: i32[] = [];
  t.walk(out);
  return `${out.join(',')}|${t.depth()}`;
}

class ClTemp {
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

class ClClamped extends ClTemp {
  raw: f64 = 0;
  get celsius(): f64 {
    return this.raw;
  }
  set celsius(v: f64) {
    this.raw = Math.max(v, -273.15);
  }
}

export function clTemperatures(v: f64): string {
  const a = new ClTemp();
  const b: ClTemp = new ClClamped();
  a.celsius = v;
  b.celsius = v;
  b.celsius += 1;
  return `${a.celsius}|${a.kelvin}|${b.celsius}|${b.kelvin}|${b instanceof ClClamped}|${a instanceof ClClamped}`;
}

class ClItem {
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

export function clInventory(n: i32, min: f64): string {
  const items: ClItem[] = [];
  for (let i: i32 = 0; i < n; i++) items.push(new ClItem(`i${i}`, i, 1.5 * f64(i)));
  items.forEach((it) => {
    if (((it.qty % 2) | 0) === 0) it.tag = 'even';
  });
  items.sort((a, b) => b.total() - a.total());
  const first = items.length > 0 ? items[0] : undefined;
  const c = items.find((it) => it.total() >= min);
  if (c !== undefined) c.name += '*';
  const names = items.filter((it) => it.total() > 2).map((it) => it.name);
  return `${names.join(',')}|${first?.tag ?? first?.name ?? 'none'}|${c?.tag ?? c?.name ?? 'none'}|${first === c}`;
}

// A Map of instances: the stored value is the same object (changing it through get changes it in the map).
export function clInstanceMap(n: i32): string {
  const m = new Map<i32, ClCounter>();
  const shared = new ClCounter('s');
  for (let i: i32 = 0; i < n; i++) m.set(i, ((i % 2) | 0) === 0 ? shared : new ClCounter(`c${i}`));
  for (const [k, c] of m) {
    for (let j: i32 = 0; j <= k; j++) c.inc();
  }
  m.get(1)?.inc();
  let out = '';
  for (const [k, c] of m) out += `${k}:${c.label}:${c.n}:${c === shared};`;
  return out;
}

export async function clParallel(n: i32): Promise<f64> {
  const [a, b] = await Promise.all([clSumList(n), clSumList((n + 1) | 0)]);
  const t = new ClTree(n);
  t.insert(1);
  return a + b + f64(t.depth());
}

async function clSumList(n: i32): Promise<f64> {
  return clList(n) + clCycle(n);
}

// ---- Custom error classes ----
export class AppError extends Error {
  code: i32;
  constructor(message: string, code: i32) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

export class NotFound extends AppError {
  path: string;
  constructor(path: string) {
    super(`not found: ${path}`, 404);
    this.name = 'NotFound';
    this.path = path;
  }
}

export class Plain extends RangeError {}

export class Measurement extends Error {
  value: f64;
  extra?: string;
  name = 'Measurement';
  twice: f64 = 0;
  constructor(value: f64, extra?: string) {
    super();
    this.value = value;
    this.twice = this.value * 2;
    if (extra !== undefined) this.extra = extra + '!';
  }
}

function clSearch(path: string): i32 {
  if (path === '') throw new AppError('empty path', 400);
  if (path.startsWith('x')) throw new NotFound(path);
  if (path === 'r') throw new Plain('range');
  if (path === 'p') throw new Plain();
  return path.length;
}

export function clTest(path: string): string {
  try {
    return `ok ${clSearch(path)}`;
  } catch (e) {
    let s = '';
    if (e instanceof NotFound) s += `NF ${e.path} ${e.code};`;
    if (e instanceof AppError) s += `AE ${e.code};`;
    if (e instanceof RangeError) s += 'RE;';
    if (e instanceof Plain) s += 'PL;';
    if (e instanceof Error) s += `${e.name}|${e.message}`;
    return s;
  }
}

export function clThrows(path: string): i32 {
  return clSearch(path);
}

export function clMeasure(v: f64, extra: string): f64 {
  if (extra === '') throw new Measurement(v);
  throw new Measurement(v, extra);
}

export function clRethrows(path: string): i32 {
  try {
    return clSearch(path);
  } catch (e) {
    if (e instanceof AppError && e.code === 400) return -1;
    throw e;
  }
}

export async function clThrowsAsync(path: string): Promise<i32> {
  return clSearch(path);
}

export async function clMeasureAsync(v: f64, extra: string): Promise<f64> {
  return clMeasure(v, extra);
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
