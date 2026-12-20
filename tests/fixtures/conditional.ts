// The conditional operator `?:` (tests/conditional.test.ts): f64, i32, boolean, nested, with literals and arrays.
export function clamp01(t: f64): f64 {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

export function pick(c: boolean, a: i32, b: i32): i32 {
  return c ? a : b;
}

export function negZero(x: f64): f64 {
  return x === 0 ? -0 : x;
}

export function not(c: boolean): boolean {
  return c ? false : true;
}

export function literals(c: boolean, x: i32): i32 {
  return ((c ? 1 : 2) + x) | 0;
}

export function inLocal(x: f64): f64 {
  let t: f64 = x > 0 ? x * 2 : -x;
  t = t > 10 ? 10 : t;
  return t;
}

// Only the chosen branch is evaluated: out of range, the array is not read.
export function safeAt(a: Float64Array, i: i32): f64 {
  return i >= 0 && i < a.length ? a[i] : NaN;
}

function filled(n: i32, v: f64): Float64Array {
  const out: Float64Array = new Float64Array(n);
  for (let i: i32 = 0; i < n; i++) out[i] = v;
  return out;
}

export function chooseArray(c: boolean, n: i32): Float64Array {
  const a: Float64Array = c ? filled(n, 1) : new Float64Array(n);
  return a;
}
