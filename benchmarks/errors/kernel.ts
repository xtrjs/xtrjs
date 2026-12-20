// Cost of the no-error path of throw/try (benchmarks/errors/bench.ts): the same loop with a function that can
// throw (Result) and with one that returns NaN; a try inside and outside the loop; a finally on every iteration.

function rootChecked(x: f64): f64 {
  if (x < 0) throw new RangeError('negative input');
  return Math.sqrt(x);
}

function rootPlain(x: f64): f64 {
  if (x < 0) return NaN;
  return Math.sqrt(x);
}

export function sumPlain(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += rootPlain(a[i]);
  return s;
}

export function sumChecked(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += rootChecked(a[i]);
  return s;
}

export function sumTryOutside(a: Float64Array): f64 {
  let s: f64 = 0;
  try {
    for (let i: i32 = 0; i < a.length; i++) s += rootChecked(a[i]);
  } catch {
    return -1;
  }
  return s;
}

export function sumTryInside(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    try {
      s += rootChecked(a[i]);
    } catch {
      s -= 1;
    }
  }
  return s;
}

export function sumFinally(a: Float64Array): f64 {
  let s: f64 = 0;
  let n: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    try {
      s += rootChecked(a[i]);
    } finally {
      n += 1;
    }
  }
  return s + n;
}

// Without the chain of additions (which bounds the loop by the latency of one add), the no-error loop can be vectorized.
export function fillPlain(a: Float64Array, out: Float64Array): void {
  for (let i: i32 = 0; i < a.length; i++) out[i] = rootPlain(a[i]);
}

export function fillChecked(a: Float64Array, out: Float64Array): void {
  for (let i: i32 = 0; i < a.length; i++) out[i] = rootChecked(a[i]);
}
