// Top-level constants with primitive values (tests/constants.test.ts).
const R = 6371000;
const D = 2 * R;
const N: i32 = 4;
const M: i32 = -3;
export const NAME = 'xtrjs';
const EMPTY = '';
const ON = true;
const TAU = Math.PI * 2;
const EPS = Number.EPSILON;
const NEG = -R / 3;
const NOTHING = NaN;
const INF = -Infinity;
const OTHER_N: i32 = N;

export function scale(x: f64): f64 {
  return x * D + TAU - NEG;
}

export function shadow(x: f64): f64 {
  const R: f64 = 1;
  return x + R;
}

export function count(): i32 {
  let s: i32 = 0;
  for (let i: i32 = 0; i < N; i++) s = (s + i) | 0;
  return ON ? (s + M) | 0 : -1;
}

export function table(): Float64Array {
  const t = new Float64Array(OTHER_N);
  t.fill(EPS);
  t[(N - 1) | 0] = R;
  return t;
}

export function greeting(n: i32): string {
  return `${NAME}:${n}${EMPTY}` + NAME.length;
}

export function classify(k: i32): string {
  switch (k) {
    case N:
      return 'n';
    case M:
      return 'm';
    default:
      return NAME;
  }
}

export function sum(xs: Float64Array): f64 {
  return xs.reduce((a, v) => a + v * R, 0);
}

export function byDefault(x: f64 = D): f64 {
  return x;
}

export function odds(): f64 {
  return Number.isNaN(NOTHING) ? INF : 0;
}

class Meter {
  base: f64 = R;
  measures(x: f64): f64 {
    return this.base + x * TAU;
  }
}

export function measures(x: f64): f64 {
  return new Meter().measures(x);
}
