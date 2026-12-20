// Swapping two variables with `[a, b] = [b, a]` (tests/swap.test.ts): arrays, scalars and records.
export type Pair = { a: f64; b: i32 };

// Double buffer: each pass reads `prev` and writes `cur`, then they are swapped (without copying).
export function smooth(v: Float64Array, passes: i32): Float64Array {
  let prev: Float64Array = new Float64Array(v.length);
  let cur: Float64Array = new Float64Array(v.length);
  for (let i: i32 = 0; i < v.length; i++) prev[i] = v[i];
  for (let p: i32 = 0; p < passes; p++) {
    for (let i: i32 = 0; i < prev.length; i++) {
      const l: f64 = i > 0 ? prev[(i - 1) | 0] : prev[i];
      const r: f64 = ((i + 1) | 0) < prev.length ? prev[(i + 1) | 0] : prev[i];
      cur[i] = (l + prev[i] + r) / 3;
    }
    [prev, cur] = [cur, prev];
  }
  const out: Float64Array = new Float64Array(prev.length);
  for (let i: i32 = 0; i < prev.length; i++) out[i] = prev[i] - cur[i];
  return out;
}

// Scalars (parameters too) and local records.
export function fib(n: i32, x: f64, y: f64): f64 {
  let a: i32 = 0;
  let b: i32 = 1;
  for (let i: i32 = 0; i < n; i++) {
    [a, b] = [b, a];
    b = (a + b) | 0;
    [x, y] = [y, x];
  }
  let p: Pair = { a: x, b: a };
  let q: Pair = { a: y, b: b };
  if (((n % 2) | 0) === 1) [p, q] = [q, p];
  return p.a * 10 + f64(q.b) - q.a + f64(p.b);
}
