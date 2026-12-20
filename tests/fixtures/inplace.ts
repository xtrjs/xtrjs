// Array parameters writable in place (tests/inplace.test.ts).

// Writes to `v`: `v` is writable.
export function scale(v: Float64Array, k: f64): void {
  for (let i: i32 = 0; i < v.length; i++) v[i] *= k;
}

// Writable by transitivity: passes `v` to a writable parameter. The factor reads `v` before writing it.
export function normalize(v: Float64Array): void {
  scale(v, v.length > 0 ? 1 / v[0] : 1);
}

// Recursive: writes `out` from `i` to the end.
export function ramp(out: Int32Array, i: i32): void {
  if (i >= out.length) return;
  out[i] = Math.imul(i, i);
  ramp(out, (i + 1) | 0);
}

// A local array passed to a writable parameter, and reading an element alongside a call that writes.
export function local(n: i32): f64 {
  const a: Float64Array = new Float64Array(n);
  for (let i: i32 = 0; i < n; i++) a[i] = f64(i) + 0.5;
  const before: f64 = a[0];
  const r: f64 = a[n < 1 ? 0 : (n - 1) | 0] + bump(a);
  return before + r + a[0];
}

function bump(v: Float64Array): f64 {
  if (v.length === 0) return NaN;
  v[0] += 1;
  return v[0];
}

// Two writable ones and one read-only.
export function split(src: Float64Array, lo: Float64Array, hi: Float64Array, cut: f64): i32 {
  let n: i32 = 0;
  for (let i: i32 = 0; i < src.length; i++) {
    if (src[i] < cut) {
      lo[i] = src[i];
      n++;
    } else hi[i] = src[i];
  }
  return n;
}
