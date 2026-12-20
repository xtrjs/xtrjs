// On-device check of exported classes (docs/language.md#exported-classes-state-across-calls): native objects that keep their state between
// calls, with #private fields, getters/setters, static constants, instances as parameters, custom errors,
// typed arrays as fields and borrows (`const row = this.#table[i]`). Exported names carry the St/st prefix
// (they are unique across the app). checks/js/state.ts has the same text: it is the JS reference.

type StStep = { node: i32; cost: f64 };
type StRow = { id: i32; weight: f64; marks: i32[] };

export class StNoRoute extends Error {
  from: i32;
  upTo: i32;
  constructor(from: i32, upTo: i32) {
    super(`no route from ${from} to ${upTo}`);
    this.name = 'StNoRoute';
    this.from = from;
    this.upTo = upTo;
  }
}

export class StGraph {
  #xs: Float64Array;
  #ys: Float64Array;
  #ady: Map<i32, i32[]>;
  #name: string;
  #calls: i32 = 0;
  static readonly VERSION = 2;
  static readonly LABEL = 'graph';

  constructor(xs: Float64Array, ys: Float64Array, edges: Int32Array, name: string) {
    if (xs.length !== ys.length) throw new RangeError(`xs and ys differ: ${xs.length} vs ${ys.length}`);
    this.#xs = new Float64Array(xs);
    this.#ys = new Float64Array(ys);
    this.#ady = new Map<i32, i32[]>();
    this.#name = name;
    for (let i: i32 = 0; i < xs.length; i++) this.#ady.set(i, []);
    for (let k: i32 = 0; k + 1 < edges.length; k = (k + 2) | 0) this.#unite(edges[k], edges[k + 1]);
  }

  #unite(a: i32, b: i32): void {
    if (!this.#ady.has(a) || !this.#ady.has(b)) throw new RangeError(`no node ${this.#ady.has(a) ? b : a}`);
    this.#ady.get(a)!.push(b);
    this.#ady.get(b)!.push(a);
  }

  get size(): i32 {
    return this.#xs.length;
  }

  get name(): string {
    return this.#name;
  }

  set name(v: string) {
    this.#name = v.trim();
  }

  append(a: i32, b: i32): void {
    this.#unite(a, b);
  }

  neighbors(n: i32): i32[] {
    this.#calls++;
    const out: i32[] = [];
    if (this.#ady.has(n)) for (const v of this.#ady.get(n)!) out.push(v);
    return out;
  }

  calls(): i32 {
    return this.#calls;
  }

  /** Shortest path in number of edges (BFS), or StNoRoute. */
  path(a: i32, b: i32): Int32Array {
    this.#calls++;
    const n: i32 = this.#xs.length;
    const previous = new Int32Array(n).fill(-1);
    const queue: i32[] = [a];
    previous[a] = a;
    let i: i32 = 0;
    while (i < queue.length) {
      const x: i32 = queue[i];
      i++;
      if (x === b) break;
      for (const y of this.#ady.get(x)!) {
        if (previous[y] === -1) {
          previous[y] = x;
          queue.push(y);
        }
      }
    }
    if (previous[b] === -1) throw new StNoRoute(a, b);
    const reversed: i32[] = [b];
    let c: i32 = b;
    while (c !== a) {
      const pc = previous[c];
      if (pc === undefined) throw new StNoRoute(a, b);
      c = pc;
      reversed.push(c);
    }
    const out = new Int32Array(reversed.length);
    for (let k: i32 = 0; k < reversed.length; k++) out[k] = reversed[reversed.length - 1 - k];
    return out;
  }

  distance(path: Int32Array): f64 {
    let d: f64 = 0;
    for (let k: i32 = 1; k < path.length; k++) {
      const p: i32 = path[k - 1];
      const q: i32 = path[k];
      d += Math.hypot(this.#xs[q] - this.#xs[p], this.#ys[q] - this.#ys[p]);
    }
    return d;
  }

  /** Writes into the caller's array (in place, no copy). */
  coordinates(n: i32, out: Float64Array): void {
    out[0] = this.#xs[n];
    out[1] = this.#ys[n];
  }

  /** Changes the caller's array (written back). */
  annotate(steps: StStep[]): void {
    for (let k: i32 = 0; k < steps.length; k++) steps[k].cost = this.#xs[steps[k].node] + this.#ys[steps[k].node];
    steps.push({ node: -1, cost: f64(this.#calls) });
  }

  /** Another instance, by reference: the same one, no copy. */
  unite(other: StGraph, a: i32, b: i32): i32 {
    other.append(a, b);
    return (this.#xs.length + other.size) | 0;
  }

  same(other: StGraph): boolean {
    return other === this;
  }

  optional(a: f64, b?: f64, c: f64 = 1.5): f64 {
    return a + (b ?? 10) * c;
  }

  /** Moves a node: changes the field's typed array (persists until the next call). */
  moves(n: i32, dx: f64, dy: f64): f64 {
    this.#xs[n] += dx;
    this.#ys[n] += dy;
    return this.#xs[n] + this.#ys[n];
  }
}

/** An instance as a parameter of an exported function. */
export function stDegree(g: StGraph, n: i32): i32 {
  return g.neighbors(n).length;
}

export class StCounter {
  #n: f64 = 0;
  sum(x: f64): f64 {
    this.#n += x;
    return this.#n;
  }
  get value(): f64 {
    return this.#n;
  }
}

/** The same sum without state: the baseline to measure the cost of a method. */
export function stFlatSum(n: f64, x: f64): f64 {
  return n + x;
}

/** Takes native memory (to see that it is freed when the GC collects it). */
export class StBlock {
  #data: Float64Array;
  constructor(n: i32) {
    this.#data = new Float64Array(n).fill(1);
  }
  get total(): f64 {
    return this.#data.reduce((s, x) => s + x, 0);
  }
}

/** Typed arrays as fields and borrows of table rows in the methods. */
export class StMesh {
  #xs: Float64Array;
  #ys: Float64Array;
  #table: StRow[];

  constructor(n: i32) {
    this.#xs = new Float64Array(n);
    this.#ys = new Float64Array(n);
    this.#table = [];
    for (let i: i32 = 0; i < n; i++) {
      this.#xs[i] = f64(i) * 1.5;
      this.#ys[i] = f64(i) * f64(i);
      this.#table.push({ id: i, weight: f64(i) * 0.5, marks: [] });
    }
  }

  get size(): i32 {
    return this.#xs.length;
  }

  product(): f64 {
    let s = 0;
    for (let i: i32 = 0; i < this.#xs.length; i++) s += this.#xs[i] * this.#ys[i];
    return s;
  }

  weightOf(i: i32): f64 {
    if (i < 0 || i >= this.#table.length) throw new RangeError(`no row ${i}`);
    const row = this.#table[i];
    return row.weight + f64(row.id) + f64(row.marks.length);
  }

  raise(i: i32, d: f64): f64 {
    if (i < 0 || i >= this.#table.length) throw new RangeError(`no row ${i}`);
    const row = this.#table[i];
    row.weight += d;
    row.marks.push(i);
    this.#ys[i] += d;
    return row.weight;
  }

  copyYs(out: Float64Array): void {
    out.set(this.#ys);
  }

  /** Destructuring of a borrowed row and a sum with `a[i - 1]` in i32. */
  summary(): string {
    let s: f64 = 0;
    for (let i: i32 = 1; i < this.#table.length; i++) {
      const { id, weight } = this.#table[i];
      const previous = this.#table[i - 1];
      s += weight - previous.weight + f64(id);
    }
    return `${this.#table.length}:${s}`;
  }
}

export function stTotal(m: StMesh): f64 {
  return m.product() + m.weightOf(0);
}

/** Throws a custom error from the constructor (the class and the message reach JS). */
export class StStrict {
  #n: i32;
  constructor(n: i32) {
    if (n < 0) throw new StNoRoute(n, (-n) | 0);
    this.#n = n;
  }
  get n(): i32 {
    return this.#n;
  }
  fails(): i32 {
    if (this.#n === 0) throw new TypeError('zero');
    return this.#n;
  }
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
