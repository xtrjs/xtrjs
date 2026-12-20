// Typed arrays as fields of records and classes (tests/fields-typed.test.ts): a single owner, like an Array inside
// a record; reading, writing, methods, passing it to functions and naming it with a borrow give the same as Node.
type Buf = { n: i32; xs: Float64Array; flags: Uint8Array };


function updated(n: i32): Buf {
  const xs = new Float64Array(n);
  return { n, xs, flags: new Uint8Array(n) };
}

function fill(b: Buf, k: f64): void {
  for (let i: i32 = 0; i < b.xs.length; i++) b.xs[i] = f64(i) * k;
  b.flags.fill(1);
}

function scale(v: Float64Array, k: f64): void {
  for (let i: i32 = 0; i < v.length; i++) v[i] *= k;
}

function total(v: Float64Array): f64 {
  return v.reduce((a, x) => a + x, 0);
}

export function records(n: i32): f64[] {
  const b = updated(n);
  fill(b, 1.5);
  scale(b.xs, 2);
  if (n > 0) {
    b.xs[0] += 1;
    b.flags[0] = 300;
    b.flags[(n - 1) | 0] += 255;
  }
  const out: f64[] = [total(b.xs), f64(b.xs.length), f64(b.flags.byteLength)];
  b.xs.reverse();
  for (const x of b.xs) out.push(x);
  for (const f of b.flags) out.push(f64(f));
  out.push(f64(b.xs.indexOf(3)), b.xs.includes(6) ? 1 : 0);
  b.xs.subarray(1).fill(9);
  out.push(...b.xs.slice(0, 3));
  const m = b.xs.map((x) => x + 1);
  out.push(total(m));
  // Replacing the field of a local: a new array.
  b.xs = new Float64Array(2);
  b.xs.set([7, 8]);
  if (b.xs.length < 2) return out;
  out.push(b.xs[0], b.xs[1], f64(b.xs.length));
  // The same field as the source: as if copied first (JS).
  b.xs.set(b.xs.subarray(0, 1), 1);
  b.xs.copyWithin(0, 1);
  out.push(b.xs[0], b.xs[1]);
  return out;
}

// A borrow of the field: the same array.
export function localBorrow(n: i32): f64[] {
  const b = updated(n);
  const xs = b.xs;
  for (let i: i32 = 0; i < xs.length; i++) xs[i] = f64(i) * f64(i);
  scale(xs, 0.5);
  const out: f64[] = [];
  for (let i: i32 = 0; i < b.xs.length; i++) out.push(b.xs[i]);
  return out;
}

// Inside a nested record, an Array of records and a Map.
type Layer = { weight: Float32Array };
export function nested(n: i32): f64[] {
  const layers: Layer[] = [];
  for (let i: i32 = 0; i < n; i++) layers.push({ weight: new Float32Array(3).fill(f64(i) + 0.1) });
  const m = new Map<i32, Buf>();
  for (let i: i32 = 0; i < n; i++) m.set(i, updated(i));
  const out: f64[] = [];
  for (const c of layers) out.push(c.weight[0] + c.weight[2]);
  for (let i: i32 = 0; i < layers.length; i++) layers[i].weight[1] = -1;
  for (const c of layers) out.push(...c.weight);
  for (const [k, v] of m) out.push(f64(k), f64(v.xs.length));
  return out;
}

// A class field.
class Hist {
  counts: Int32Array;
  weights: Float64Array = new Float64Array(4);
  constructor(n: i32) {
    this.counts = new Int32Array(n);
  }
  sum(i: i32, w: f64): void {
    this.counts[i] += 1;
    this.weights[(i % 4) | 0] += w;
  }
  total(): f64 {
    let s: f64 = 0;
    for (const c of this.counts) s += f64(c);
    return s + total(this.weights);
  }
}

export function cls(xs: Float64Array): f64[] {
  const h = new Hist(5);
  for (const x of xs) h.sum((i32(Math.abs(x)) % 5) | 0, x);
  h.weights.sort();
  const t = h.total();
  return [t, ...h.weights, ...Float64Array.from(h.counts)];
}
