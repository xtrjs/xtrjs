// State across calls (docs/language.md#exported-classes-state-across-calls): an exported class keeps its state on the native side. A toy street graph,
// with its indexes built once, and methods that work on them.

type Step = { node: i32; cost: f64 };

export class NoPath extends Error {
  from: i32;
  upTo: i32;
  constructor(from: i32, upTo: i32) {
    super(`no route from ${from} to ${upTo}`);
    this.name = 'NoPath';
    this.from = from;
    this.upTo = upTo;
  }
}

export class Graph {
  #xs: f64[];
  #ys: f64[];
  #ady: Map<i32, i32[]>;
  #name: string;
  #calls: i32 = 0;
  static readonly VERSION = 2;
  static readonly LABEL = 'graph';

  constructor(xs: Float64Array, ys: Float64Array, edges: Int32Array, name: string) {
    if (xs.length !== ys.length) throw new RangeError(`xs and ys differ: ${xs.length} vs ${ys.length}`);
    this.#xs = Array.from(xs);
    this.#ys = Array.from(ys);
    this.#ady = new Map<i32, i32[]>();
    this.#name = name;
    for (let i: i32 = 0; i < xs.length; i++) this.#ady.set(i, []);
    for (let k: i32 = 0; ((k + 1) | 0) < edges.length; k = (k + 2) | 0) this.#unite(edges[k], edges[(k + 1) | 0]);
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

  /** Shortest path in number of edges (BFS), or NoPath. */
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
    if (previous[b] === -1) throw new NoPath(a, b);
    const reversed: i32[] = [b];
    let c: i32 = b;
    while (c !== a) {
      const pc = previous[c];
      if (pc === undefined) throw new NoPath(a, b);
      c = pc;
      reversed.push(c);
    }
    const out = new Int32Array(reversed.length);
    for (let k: i32 = 0; k < reversed.length; k++) out[k] = reversed[(reversed.length - 1 - k) | 0];
    return out;
  }

  distance(path: Int32Array): f64 {
    let d: f64 = 0;
    for (let k: i32 = 1; k < path.length; k++) {
      const p: i32 = path[(k - 1) | 0];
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
  annotate(steps: Step[]): void {
    for (let k: i32 = 0; k < steps.length; k++) steps[k].cost = this.#xs[steps[k].node] + this.#ys[steps[k].node];
    steps.push({ node: -1, cost: f64(this.#calls) });
  }

  /** Another instance, by reference: the same one, no copy. */
  unite(other: Graph, a: i32, b: i32): i32 {
    other.append(a, b);
    return (this.#xs.length + other.size) | 0;
  }

  same(other: Graph): boolean {
    return other === this;
  }

  optional(a: f64, b?: f64, c: f64 = 1.5): f64 {
    return a + (b ?? 10) * c;
  }
}

/** An instance as a parameter of an exported function. */
export function degree(g: Graph, n: i32): i32 {
  return g.neighbors(n).length;
}

export class Counter {
  #n: f64 = 0;
  sum(x: f64): f64 {
    this.#n += x;
    return this.#n;
  }
}

/** The same sum without state: the baseline for measuring the cost of a method. */
export function flatSum(n: f64, x: f64): f64 {
  return n + x;
}

/** Takes up native memory (to see that it is freed when the GC collects it). */
export class Block {
  #data: f64[];
  constructor(n: i32) {
    this.#data = new Array<f64>(n).fill(1);
  }
  get total(): f64 {
    return this.#data.reduce((s, x) => s + x, 0);
  }
}
