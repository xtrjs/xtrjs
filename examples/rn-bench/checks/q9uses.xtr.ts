// Ninth batch: uses q9shapes.xtr.ts through its namespace (`import * as`), through the barrel (re-exported) and its
// classes (tests/fixtures/imports/uses.xtr.ts). checks/js/q9uses.ts: same text (imports from ./q9shapes and ./q9barrel).
import * as fm from './q9shapes.xtr';
import { imArea as surface, Q9_SCALE, imMeasure, imSumPair, type Q9Shape, type Q9Pair } from './q9barrel.xtr';
import { Q9Counter, Q9OutOfRange, imMix } from './q9shapes.xtr';

export function imTotal(rs: Float64Array): f64 {
  let t: f64 = 0;
  for (const r of rs) {
    const f: fm.Q9Shape = { kind: 'circle', r };
    t += fm.imArea(f) * fm.Q9_SCALE + surface({ kind: 'rect', w: r, h: 1 });
  }
  return t;
}

export function imPerimeters(w: f64, h: f64): f64 {
  const f: Q9Shape = { kind: 'rect', w, h };
  const m: fm.Q9Mode = 'perimeter';
  const p: Q9Pair = { a: w, b: h };
  return imMeasure(f, m) + imSumPair(p) * Q9_SCALE + fm.imMeasurement(f, 'area');
}

/** A union from another file as a parameter and as a result. */
export function imScale(f: Q9Shape, k: f64): fm.Q9Shape {
  if (f.kind === 'circle') return { kind: 'circle', r: f.r * k };
  return { kind: 'rect', w: f.w * k, h: f.h };
}

export function imCount(xs: Float64Array): f64 {
  const c = new Q9Counter();
  for (const x of xs) c.sum(x);
  return c.total + c.steps;
}

export function imSafe(x: f64): f64 {
  try {
    return fm.imCheck(x);
  } catch (e) {
    if (e instanceof Q9OutOfRange) return -e.value;
    throw e;
  }
}

/** An instance of a class from another file as a parameter of an exported function. */
export function imUsesCounter(c: Q9Counter, x: f64): f64 {
  return c.sum(x) * 10;
}

/** Throws an error class from another file to JavaScript. */
export function imThrowsFromOther(x: f64): f64 {
  if (x > 1) throw new Q9OutOfRange(x);
  return x;
}

export async function imThrowsFromOtherAsync(x: f64): Promise<f64> {
  if (x > 1) throw new fm.Q9OutOfRange(x);
  return x;
}

// ---- Benchmark: the same helper in another file and in this one ----
function localMix(h: i32, x: i32): i32 {
  return (Math.imul(h ^ x, 0x01000193) + 0x9e3779b9) | 0;
}

export function imHashOther(xs: Int32Array, times: i32): i32 {
  let h: i32 = 0;
  for (let r: i32 = 0; r < times; r++) for (const x of xs) h = imMix(h, x);
  return h;
}

export function imHashLocal(xs: Int32Array, times: i32): i32 {
  let h: i32 = 0;
  for (let r: i32 = 0; r < times; r++) for (const x of xs) h = localMix(h, x);
  return h;
}

export function imAreasOther(rs: Float64Array, times: i32): f64 {
  let t: f64 = 0;
  for (let r: i32 = 0; r < times; r++) for (const x of rs) t += fm.imArea({ kind: 'rect', w: x, h: 2 }) + surface({ kind: 'circle', r: x });
  return t;
}

function areaLocal(f: Q9Shape): f64 {
  if (f.kind === 'circle') return Math.PI * f.r * f.r;
  return f.w * f.h;
}

export function imAreasLocal(rs: Float64Array, times: i32): f64 {
  let t: f64 = 0;
  for (let r: i32 = 0; r < times; r++) for (const x of rs) t += areaLocal({ kind: 'rect', w: x, h: 2 }) + areaLocal({ kind: 'circle', r: x });
  return t;
}
