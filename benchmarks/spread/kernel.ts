// Cost of object spread, rest parameters, spread calls and enums against the plain forms (benchmarks/spread/bench.ts).
// Each pair does the same work over a typed array; they should cost the same natively.
type P = { x: f64; y: f64; z: f64; w: f64 };

/** `{ ...p, x: … }` in a loop. */
export function spreadRec(a: Float64Array): f64 {
  let p: P = { x: 0, y: 1, z: 2, w: 3 };
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    p = { ...p, x: p.x * 0.5 + a[i] };
    s += p.x + p.w;
  }
  return s;
}

/** The same with every field written out. */
export function manualRec(a: Float64Array): f64 {
  let p: P = { x: 0, y: 1, z: 2, w: 3 };
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    p = { x: p.x * 0.5 + a[i], y: p.y, z: p.z, w: p.w };
    s += p.x + p.w;
  }
  return s;
}

function sum3(...xs: f64[]): f64 {
  let s: f64 = 0;
  for (const x of xs) s += x;
  return s;
}

function flat3(a: f64, b: f64, c: f64): f64 {
  return a + b + c;
}

/** A call to a function with a rest parameter, three arguments. */
export function restCall(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += sum3(a[i], 1, s * 1e-9);
  return s;
}

/** The same call to a function with three parameters. */
export function plainCall(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += flat3(a[i], 1, s * 1e-9);
  return s;
}

/** A call with a spread argument into the rest parameter (a new Array per call, as in JavaScript). */
export function spreadCall(a: Float64Array): f64 {
  const three: f64[] = [1, 2, 3];
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += sum3(a[i], ...three);
  return s;
}

/** `Math.max(...xs)` over the whole array, against a loop. */
export function maxSpread(xs: f64[]): f64 {
  return Math.max(...xs);
}

export function maxLoop(xs: f64[]): f64 {
  let m: f64 = -Infinity;
  for (const x of xs) m = Math.max(m, x);
  return m;
}

enum Op {
  Add,
  Sub,
  Mul,
}
const ADD = 0;
const SUB = 1;
const MUL = 2;

/** A switch over an enum. */
export function withEnum(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    const op: Op = a[i] < 300 ? Op.Add : a[i] < 600 ? Op.Sub : Op.Mul;
    switch (op) {
      case Op.Add:
        s += a[i];
        break;
      case Op.Sub:
        s -= a[i] * 0.5;
        break;
      default:
        s *= 1.0000001;
    }
  }
  return s;
}

/** The same with top-level number constants. */
export function withConstants(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    const op: f64 = a[i] < 300 ? ADD : a[i] < 600 ? SUB : MUL;
    switch (op) {
      case ADD:
        s += a[i];
        break;
      case SUB:
        s -= a[i] * 0.5;
        break;
      default:
        s *= 1.0000001;
    }
  }
  return s;
}
