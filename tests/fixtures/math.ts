// Math with an identical result in JS and in Rust (tests/math.test.ts).
export function floor(x: f64): f64 {
  return Math.floor(x);
}
export function ceil(x: f64): f64 {
  return Math.ceil(x);
}
export function trunc(x: f64): f64 {
  return Math.trunc(x);
}
export function round(x: f64): f64 {
  return Math.round(x);
}
export function sign(x: f64): f64 {
  return Math.sign(x);
}
export function hypot2(a: f64, b: f64): f64 {
  return Math.hypot(a, b);
}
export function hypot3(a: f64, b: f64, c: f64): f64 {
  return Math.hypot(a, b, c);
}
export function intOps(a: i32): i32 {
  return (Math.floor(a) + Math.ceil(a) + Math.round(a) + Math.trunc(a) + Math.sign(a)) | 0;
}
export function constants(): f64 {
  return Math.PI + Math.E * 2 + Math.LN2 * 3 + Math.LN10 * 4 + Math.LOG2E * 5 + Math.LOG10E * 6 + Math.SQRT2 * 7 + Math.SQRT1_2 * 8;
}
export function pi(): f64 {
  return Math.PI;
}
export function degToRad(d: f64): f64 {
  return (d * Math.PI) / 180;
}
