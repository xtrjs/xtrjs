// Every form of i32 arithmetic the compiler accepts. It runs as is in Node
// (with src/runtime.ts) and compiled to Rust; tests/i32.test.ts compares both results.
export function add(a: i32, b: i32): i32 {
  return (a + b) | 0;
}
export function sub(a: i32, b: i32): i32 {
  return (a - b) | 0;
}
export function chain(a: i32, b: i32): i32 {
  return (a + b - 1 + (a - b) + -a + Math.abs(b)) | 0;
}
export function mul(a: i32, b: i32): i32 {
  return Math.imul(a, b);
}
export function div(a: i32, b: i32): i32 {
  return (a / b) | 0;
}
export function rem(a: i32, b: i32): i32 {
  return (a % b) | 0;
}
export function neg(a: i32): i32 {
  return (-a) | 0;
}
export function abs(a: i32): i32 {
  return Math.abs(a) | 0;
}
export function ident(a: i32): i32 {
  return a | 0;
}
export function trunc(x: f64): i32 {
  return i32(x);
}
