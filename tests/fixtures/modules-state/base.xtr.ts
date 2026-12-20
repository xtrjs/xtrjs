// No classes: imported by count.xtr.ts and uses.xtr.ts (tests/modules-state.test.ts).
export type Pair = { v: f64; w: f64 };

/** A helper that is not exported, with the same name as in the other two files and a different result. */
function rad(x: f64): f64 {
  return x + 100;
}

export function twice(x: f64): f64 {
  return x * 2;
}

export function withRad(x: f64): f64 {
  return rad(x);
}
