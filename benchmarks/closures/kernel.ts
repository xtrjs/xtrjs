// Cost of calling a closure against a plain function in a hot loop (benchmarks/closures/bench.ts). Each export sums
// `f(a[i])` over a typed array; `f` is the same small function written in different ways.

function step(x: f64): f64 {
  return x * 1.5 + 0.25;
}

function applyAll(a: Float64Array, f: (x: f64) => f64): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += f(a[i]);
  return s;
}

/** A top-level function called directly. */
export function flat(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += step(a[i]);
  return s;
}

/** A local function that reads two variables of the function around it (lifted: a direct call with two more arguments). */
export function local(a: Float64Array, k: f64, c: f64): f64 {
  const f = (x: f64): f64 => x * k + c;
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += f(a[i]);
  return s;
}

/** A local function that writes a variable of the function around it (`&mut`). */
export function localWrites(a: Float64Array): f64 {
  let s: f64 = 0;
  const sum = (x: f64): void => {
    s += x * 1.5 + 0.25;
  };
  for (let i: i32 = 0; i < a.length; i++) sum(a[i]);
  return s;
}

/** A top-level function passed as a value to a function-typed parameter (a call through `Rc<dyn Fn>`). */
export function value(a: Float64Array): f64 {
  return applyAll(a, step);
}

/** A closure that keeps two copies, passed as a value. */
export function closureValue(a: Float64Array, k: f64, c: f64): f64 {
  return applyAll(a, (x) => x * k + c);
}

/** The same loop written inline (the callback of `reduce`). */
export function inlined(a: Float64Array): f64 {
  return a.reduce((s, x) => s + (x * 1.5 + 0.25), 0);
}

// The same with i32 (an add that takes one cycle, so the cost of the call is not hidden behind the f64 add).

function step32(x: i32): i32 {
  return (Math.imul(x, 3) + 1) | 0;
}

function applyAll32(a: Int32Array, f: (x: i32) => i32): i32 {
  let s: i32 = 0;
  for (let i: i32 = 0; i < a.length; i++) s = (s + f(a[i])) | 0;
  return s;
}

/** i32: a top-level function called directly. */
export function flat32(a: Int32Array): i32 {
  let s: i32 = 0;
  for (let i: i32 = 0; i < a.length; i++) s = (s + step32(a[i])) | 0;
  return s;
}

/** i32: a local function reading a capture. */
export function local32(a: Int32Array, k: i32): i32 {
  const f = (x: i32): i32 => (Math.imul(x, k) + 1) | 0;
  let s: i32 = 0;
  for (let i: i32 = 0; i < a.length; i++) s = (s + f(a[i])) | 0;
  return s;
}

/** i32: a top-level function as a value. */
export function value32(a: Int32Array): i32 {
  return applyAll32(a, step32);
}

/** i32: a closure with a copy, as a value. */
export function closureValue32(a: Int32Array, k: i32): i32 {
  return applyAll32(a, (x) => (Math.imul(x, k) + 1) | 0);
}

function walk32(a: Int32Array, f: (x: i32) => void): void {
  for (let i: i32 = 0; i < a.length; i++) f(a[i]);
}

/** i32: a closure as a value that writes a shared variable (it lives in a `Rc<Cell<i32>>`). */
export function cellValue32(a: Int32Array, k: i32): i32 {
  let s: i32 = 0;
  walk32(a, (x) => {
    s = (s + ((Math.imul(x, k) + 1) | 0)) | 0;
  });
  return s;
}
