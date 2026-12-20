// Async functions: the same in JS (Node) and native through the registry (tests/c/async_test.cpp).
export type Point = { x: f64; n: i32; ok: boolean };

async function sleep(ms: f64): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function total(a: Float64Array): Promise<f64> {
  let s: f64 = 0;
  for (const v of a) s += v;
  return s;
}

async function slow(a: Float64Array, ms: f64): Promise<f64> {
  await sleep(ms);
  return await total(a);
}

async function rootI(x: f64): Promise<f64> {
  if (x === -1) throw new RangeError('minus one');
  if (x < 0) throw new TypeError('negative');
  return Math.sqrt(x);
}

export async function sum(a: Float64Array): Promise<f64> {
  return await total(a);
}

export async function scale(a: Float64Array, k: f64): Promise<Float64Array> {
  return a.map((v) => v * k);
}

export async function bytes(n: i32): Promise<Uint8Array> {
  const out: Uint8Array = new Uint8Array(n);
  for (let i: i32 = 0; i < n; i++) out[i] = Math.imul(i, 3);
  return out;
}

export async function point(x: f64, n: i32): Promise<Point> {
  return { x: x * 2, n: (n + 1) | 0, ok: x > 0 };
}

export async function moves(p: Point, d: f64): Promise<Point> {
  return { x: p.x + d, n: p.n, ok: !p.ok };
}

export async function root(x: f64): Promise<f64> {
  if (x < 0) throw new RangeError('x must not be negative');
  return await rootI(x);
}

export async function noMessage(): Promise<void> {
  throw new Error();
}

// A panic inside the task (`!` on an undefined: XTR does not reproduce it): rejects the promise with an Error.
export async function outside(a: Float64Array, i: i32): Promise<f64> {
  const m = new Map<i32, f64>();
  for (let k: i32 = 0; k < a.length; k++) m.set(k, a[k]);
  return m.get(i)!;
}

export async function nothing(): Promise<void> {}

export async function speaks(n: i32): Promise<i32> {
  for (let i: i32 = 0; i < n; i++) console.log('step', i, f64(i) / 2);
  console.warn('done', n > 1);
  return n;
}

export async function catches(x: f64): Promise<f64> {
  try {
    console.log('x', x);
  } catch (e) {
    if (e instanceof TypeError) return -1;
    throw e;
  }
  console.log('after');
  return x;
}

export async function parallel(a: Float64Array, ms: f64): Promise<f64> {
  const h: i32 = (a.length / 2) | 0;
  const [x, y] = await Promise.all([slow(a.subarray(0, h), ms), slow(a.subarray(h), ms)]);
  return x * 1000 + y;
}

export async function series(a: Float64Array, ms: f64): Promise<f64> {
  const h: i32 = (a.length / 2) | 0;
  const x: f64 = await slow(a.subarray(0, h), ms);
  const y: f64 = await slow(a.subarray(h), ms);
  return x * 1000 + y;
}

export async function firstError(x: f64): Promise<f64> {
  const [, b] = await Promise.all([rootI(x), rootI(x - 5), rootI(x - 6)]);
  return b;
}

export async function catchAll(x: f64): Promise<f64> {
  try {
    const [a, b] = await Promise.all([rootI(x), rootI(x + 1)]);
    return a + b;
  } catch (e) {
    if (e instanceof RangeError) return -1;
    return -2;
  }
}

export async function four(a: Float64Array): Promise<f64> {
  const q: i32 = (a.length / 4) | 0;
  const [w, x, y, z] = await Promise.all([total(a.subarray(0, q)), total(a.subarray(q, Math.imul(2, q))), total(a.subarray(Math.imul(2, q), Math.imul(3, q))), total(a.subarray(Math.imul(3, q)))]);
  await Promise.all([sleep(1), sleep(2)]);
  return w + x + y + z;
}

export async function sleepFor(ms: f64): Promise<f64> {
  await sleep(ms);
  await new Promise((r) => {
    setTimeout(r, -5);
  });
  return ms;
}

export async function speaksLate(ms: f64): Promise<f64> {
  await sleep(ms);
  console.log('late', ms);
  return ms;
}

// Other values in async exports: strings, Array, Map, Set and nested records (copied on the JS thread;
// decoded, computed and encoded on the worker thread; they return to the JS thread through the output arena).
export type Leg = { id: i32; pts: Point[]; labels: string[] };

export async function chunks(s: string, sep: string): Promise<string[]> {
  return s.split(sep).map((w) => `<${w}>`);
}

export async function unite(xs: string[], n: i32): Promise<string> {
  return xs.slice(0, n).join('+') + `#${xs.length}`;
}

export async function count(m: Map<f64, f64[]>, s: Set<i32>): Promise<Map<i32, f64>> {
  const out = new Map<i32, f64>();
  for (const [k, v] of m) if (s.has(i32(k))) out.set(i32(k), v.reduce((a, x) => a + x, 0));
  return out;
}

export async function keys(m: Map<i32, boolean>): Promise<Set<i32>> {
  const s = new Set<i32>();
  m.forEach((v, k) => { if (v) s.add(k); });
  return s;
}

async function sumMap(m: Map<i32, f64>): Promise<f64> {
  let t: f64 = 0;
  for (const v of m.values()) t += v;
  return t;
}

// Map and Set in Promise.all: the same Map read from two threads at once, and Maps as results.
export async function mapsInParallel(m: Map<f64, f64[]>, s: Set<i32>): Promise<string> {
  const [a, b] = await Promise.all([count(m, s), count(m, s)]);
  const marks = new Map<i32, boolean>([[1, true], [2, false]]);
  const [x, y, z] = await Promise.all([sumMap(a), sumMap(b), keys(marks)]);
  return `${a.size} ${b.size} ${x} ${y} ${z.size}`;
}

// Map<string, …> and Set<string> shared by two Promise.all calls (TsnStr is Arc: Send and Sync).
async function countStrings(m: Map<string, string[]>, s: Set<string>): Promise<Map<string, i32>> {
  const out = new Map<string, i32>();
  for (const [k, v] of m) if (!s.has(k)) out.set(k + '#', v.length);
  return out;
}

async function joinMap(m: Map<string, i32>): Promise<string> {
  let r = '';
  for (const [k, v] of m) r += `${k}=${v};`;
  return r;
}

async function countSet(s: Set<string>): Promise<Set<string>> {
  const t = new Set<string>();
  for (const x of s) t.add(x + x);
  return t;
}

export async function textsInParallel(m: Map<string, string[]>, s: Set<string>): Promise<string> {
  const [a, b, t] = await Promise.all([countStrings(m, s), countStrings(m, s), countSet(s)]);
  const [x, y] = await Promise.all([joinMap(a), joinMap(b)]);
  let r = `${a.size} ${b.size} ${t.size} ${x} ${y}`;
  for (const k of t) r += ` ${k}`;
  return r;
}

export async function lengthen(t: Leg, p: Point): Promise<Leg> {
  const pts: Point[] = t.pts.map((q) => ({ x: q.x, n: q.n, ok: q.ok }));
  pts.push({ x: p.x, n: p.n, ok: p.ok });
  return { id: (t.id + 1) | 0, pts, labels: [...t.labels, `${t.id}`] };
}

// Strings as keys, values and fields.
export type Card = { name: string; n: i32 };

export async function groupBy(m: Map<string, string>, f: Card, s: Set<string>): Promise<Map<string, Card>> {
  const out = new Map<string, Card>();
  for (const [k, v] of m) if (!s.has(k)) out.set(k + v, { name: v, n: f.n });
  out.set(f.name, { name: f.name + '!', n: (f.n + 1) | 0 });
  return out;
}

// console of a record with string fields from the worker thread: the bridge copies its units before returning to the
// JS thread (xtr_async.h, XtrConsoleArg).
export async function speakCard(name: string, n: i32): Promise<i32> {
  const f: Card = { name: name + '\uD800', n };
  console.log(f, name);
  f.name = 'other';
  console.info(f);
  return n;
}

async function length(xs: string[]): Promise<f64> {
  return xs.reduce((a, s) => a + f64(s.length), 0);
}

async function greater(xs: f64[][]): Promise<f64[]> {
  return xs.map((f) => f.reduce((a, x) => Math.max(a, x), -Infinity));
}

// Promise.all with strings and Array (TsnStr and Vec move to other threads; Map and Set do not: TSN010).
export async function inParallel(a: string[], b: string[], m: f64[][]): Promise<string> {
  const [x, y, z] = await Promise.all([length(a), length(b), greater(m)]);
  return `${x} ${y} ${z.join()}`;
}
