// i32 sums without `| 0` where JS uses the exact number: indices and comparisons (tests/sums-i32.test.ts).
export function previous(xs: Float64Array, i: i32): f64 {
  if (i < 1 || i > xs.length) return NaN;
  return xs[i - 1];
}

export function leg(xs: f64[], i: i32, j: i32): f64 {
  return xs[i + j - 1] - xs[(i - j) + 1];
}

export function countTo(n: i32): i32 {
  let c: i32 = 0;
  for (let i: i32 = 0; i < n - 1; i++) c = (c + 1) | 0;
  return c;
}

export function overflows(a: i32, b: i32): boolean {
  // In JS 2147483647 + 1 is 2147483648, not -2147483648: the comparison uses the exact number.
  return a + b > 2147483647;
}

export function mix(x: f64, i: i32): boolean {
  return x <= i - 1;
}

export function same(a: i32, b: i32, c: i32): boolean {
  return a + b === c - 1;
}
