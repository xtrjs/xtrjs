// Ninth batch on the device: spread in records and in calls, rest parameters (also exported ones) and the RangeError
// of Hermes's argument limit (tests/fixtures/spread.ts, rest.ts, spread_limit.ts). checks/js/q9spread.ts has
// the same text.
export type Q9P = { x: f64; y: f64; n: string };
export type Q9Q = { id: i32; x: f64; y: f64; n: string };
export type Q9R = { id: i32; pts: f64[]; note?: f64 };
export type Q9V = { x: f64; y: f64 };
export type Q9Box = { min: Q9V; max: Q9V };
export type Q9K = { kind: 'k'; v: f64 };
export type Q9F = { a: i32; b: f64 };
export type Q9G = { a: f64; b: f64 };
export type Q9L = { kind: 'a'; v: f64 } | { kind: 'b'; w: f64 };
export type Q9Row = { id: i32; x: f64; y: f64; z: f64; weight: f64; n: string };

// ---- Spread in record literals ----
// A record that comes from JS may have extra keys or another order, which JS would copy with the spread: the compiler
// only accepts spread of records made in XTR (TSN047). From an exported parameter, field by field (spMove, spVariantOutside);
// the rest copy their parameters and spread the copy, or do it in a function of their own that always receives one.
function copyP(p: Q9P): Q9P {
  return { x: p.x, y: p.y, n: p.n };
}

function copyV(v: Q9V): Q9V {
  return { x: v.x, y: v.y };
}

export function spMove(p: Q9P, d: f64): Q9P {
  return { x: p.x + d, y: p.y, n: p.n };
}

export function spMix(a0: Q9V, b0: Q9V): f64 {
  const a = copyV(a0);
  const b = copyV(b0);
  const c: Q9V = { ...a, ...b };
  const e: Q9V = { ...a, ...b, y: a.y };
  return c.x * 1000 + c.y * 100 + e.x * 10 + e.y;
}

export function spWithId(p: Q9P, id: i32): Q9Q {
  return { id, ...copyP(p) };
}

export function spOrder(p0: Q9V): f64 {
  const p = copyV(p0);
  const q: Q9V = { ...p, x: raise(p) };
  return q.y * 1000 + p.y * 10 + q.x;
}

function raise(p: Q9V): f64 {
  p.y = p.y + 1;
  return 7;
}

export function spAdd(r0: Q9R, v: f64): f64 {
  const r: Q9R = { id: r0.id, pts: [...r0.pts], note: r0.note };
  const s: Q9R = { ...r, pts: [...r.pts, v] };
  s.pts[0] = -1;
  return r.pts[0] * 100 + s.pts[0] * 10 + s.pts.length + (s.note ?? 0.5);
}

export function spAgain(v: f64): f64 {
  const s: Q9R = { ...updated(v), id: 9 };
  return s.id + s.pts[0] + s.pts.length;
}

function updated(v: f64): Q9R {
  return { id: 1, pts: [v, v], note: undefined };
}

export function spPart(c: Q9Box): f64 {
  const m: Q9V = { ...copyV(c.min), y: 0 };
  const n: Q9Box = { min: { ...copyV(c.max) }, max: m };
  return n.min.x * 100 + n.min.y * 10 + n.max.x + n.max.y;
}

/** The new record crosses the boundary: keys in the order of the type, and nested objects are new. */
export function spNewBox(c: Q9Box, d: f64): Q9Box {
  return { min: { ...copyV(c.min), x: c.min.x - d }, max: { ...copyV(c.max) } };
}

export function spConstant(k0: Q9K): f64 {
  const k: Q9K = { kind: 'k', v: k0.v };
  const j: Q9K = { ...k, v: k.v * 2 };
  return j.kind === 'k' ? j.v : -1;
}

export function spWide(f0: Q9F): f64 {
  const f: Q9F = { a: f0.a, b: f0.b };
  const g: Q9G = { ...f };
  return g.a + g.b;
}

export function spText(p: Q9P): string {
  const q: Q9P = { ...copyP(p), y: 2 };
  return q.n + q.y;
}

function copyL(l: Q9L): Q9L {
  return l.kind === 'a' ? { kind: 'a', v: l.v } : { kind: 'b', w: l.w };
}

export function spVariant(l0: Q9L): f64 {
  const l = copyL(l0);
  const m: Q9L = l.kind === 'a' ? { ...l, v: l.v + 1 } : { ...l, w: 0 };
  return m.kind === 'a' ? m.v : m.w - 1;
}

export function spVariantOutside(l: Q9L): Q9L {
  return l.kind === 'a' ? { kind: 'a', v: -l.v } : { kind: 'b', w: l.w * 2 };
}

/** Spread of arrays, typed arrays, strings and Map/Set in an array literal. */
export function spArrays(a: f64[], t: Float64Array, m: Map<f64, f64>, st: Set<f64>): f64[] {
  return [...a, -0, ...t, ...m.keys(), ...m.values(), ...st, ...a];
}

export function spStrings(s: string): string[] {
  return [...s, '|', ...[...s].reverse()];
}

// ---- Rest parameters and spread in calls ----
function sum(a: f64, ...xs: f64[]): f64 {
  let s = a;
  for (const x of xs) s = s * 10 + x;
  return s + xs.length * 1000;
}

function change(...xs: f64[]): f64 {
  xs.push(1);
  xs[0] = 5;
  return xs.length * 10 + xs[0];
}

function optional(a: f64, b?: f64, ...xs: i32[]): f64 {
  return a + (b ?? 0.5) + xs.length;
}

function names(...ns: string[]): string {
  return ns.join('-');
}

export function spRest(a: f64[], b: Float64Array): f64 {
  const r = sum(1) + sum(1, 2, 3) * 2 + sum(0, ...a, 4, ...b) * 3 + change() + change(...a);
  return r + a[0] + optional(1) + optional(1, 2) + optional(1, undefined, 3, 4);
}

export function spArgOrder(): f64 {
  const log: f64[] = [];
  const mark = (v: f64): f64 => {
    log.push(v);
    return v;
  };
  sum(mark(1), mark(2), ...[mark(3), mark(4)], mark(5));
  let s = 0;
  for (const x of log) s = s * 10 + x;
  return s;
}

export function spTexts(s: string): string {
  return names() + '|' + names('a') + '|' + names(...[...s], 'z');
}

/** Exported with rest: JavaScript passes the arguments one by one (or with spread); the wrapper gathers them. */
export function spExported(n: f64, ...xs: f64[]): f64 {
  return n * 100 + xs.length * 10 + (xs.length > 0 ? xs[xs.length - 1] : 0);
}

export function spRestStrings(...ss: string[]): string {
  return `${ss.length}:${ss.join('|')}`;
}

export async function spRestAsync(k: f64, ...xs: f64[]): Promise<f64> {
  let s = k;
  for (const x of xs) s += x;
  return s;
}

export function spMaxima(a: f64[], b: Int32Array, s: Set<f64>): f64 {
  const empty: f64[] = [];
  return Math.max(...a) * 1000 + Math.min(10, ...b, ...s) * 100 + Math.hypot(...a, 3) + Math.max(...empty) + Math.min(...empty);
}

export function spSigns(a: f64[]): f64 {
  return 1 / Math.max(...a) + 1 / Math.min(...a);
}

export function spPoints(s: string): f64 {
  const cs = [...s];
  return cs.length * 100 + cs[cs.length - 1].length;
}

export function spPush(a: f64[], b: Float64Array): f64[] {
  const out: f64[] = [1];
  out.push(...a, 2, ...b);
  out.unshift(...b);
  return out;
}

// ---- The argument limit ----
function f(...xs: f64[]): f64 {
  return xs.length;
}

function f3(a: f64, b: f64, c: f64, ...xs: f64[]): f64 {
  return a + b + c + xs.length;
}

function codeOf(m: string): f64 {
  if (m === 'Maximum call stack size exceeded') return 1;
  if (m === 'Maximum call stack size exceeded (native stack depth)') return 2;
  return 3;
}

/** 0 if the call with `n` spread elements works; 1 or 2 depending on the RangeError message; 3 another message, 4 another class. */
export function spLimit(shape: i32, n: i32): f64 {
  const a: f64[] = new Array<f64>(n).fill(1);
  const b: f64[] = [];
  try {
    if (shape === 0) f(...a);
    else if (shape === 1) f3(1, 2, 3, ...a);
    else if (shape === 2) f(1, ...a, 2);
    else if (shape === 3) Math.max(...a);
    else if (shape === 4) Math.min(1, ...a);
    else if (shape === 5) Math.hypot(...a);
    else if (shape === 6) b.push(...a);
    else if (shape === 7) b.unshift(...a);
    else if (shape === 8) Array.of(...a);
    return 0;
  } catch (e) {
    if (e instanceof RangeError) return codeOf(e.message);
    return 4;
  }
}

/** Uncaught: the RangeError crosses into JavaScript. */
export function spLimitThrows(n: i32): f64 {
  const a: f64[] = new Array<f64>(n).fill(1);
  return Math.max(...a);
}

// ---- Benchmarks: spread versus copying by hand ----
export function spBenchSpread(xs: Float64Array, times: i32): f64 {
  let p: Q9Row = { id: 0, x: 0, y: 0, z: 0, weight: 1, n: 'a' };
  let t: f64 = 0;
  for (let r: i32 = 0; r < times; r++) {
    for (const x of xs) {
      p = { ...p, x: p.x + x, weight: p.weight * 0.5 + 1 };
      t += p.x + p.weight;
    }
  }
  return t;
}

export function spBenchManual(xs: Float64Array, times: i32): f64 {
  let p: Q9Row = { id: 0, x: 0, y: 0, z: 0, weight: 1, n: 'a' };
  let t: f64 = 0;
  for (let r: i32 = 0; r < times; r++) {
    for (const x of xs) {
      p = { id: p.id, x: p.x + x, y: p.y, z: p.z, weight: p.weight * 0.5 + 1, n: p.n };
      t += p.x + p.weight;
    }
  }
  return t;
}

export function spBenchMaxSpread(xs: f64[], times: i32): f64 {
  let t: f64 = 0;
  for (let r: i32 = 0; r < times; r++) t += Math.max(...xs) + Math.min(...xs);
  return t;
}

export function spBenchMaxLoop(xs: f64[], times: i32): f64 {
  let t: f64 = 0;
  for (let r: i32 = 0; r < times; r++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (const x of xs) {
      hi = Math.max(hi, x);
      lo = Math.min(lo, x);
    }
    t += hi + lo;
  }
  return t;
}
