// Test functions for the FFI layer (tests/jsi.test.ts): they cover every type of the C boundary
// and two errors: a Rust panic (`!` on an undefined, which XTR doesn't reproduce) and a RangeError (negative length).
export function at(values: Float64Array, i: i32): f64 {
  return values.at(i)!;
}

export function zeros(n: i32): Float64Array {
  return new Float64Array(n);
}

export function sum(a: i32, b: i32): i32 {
  return (a + b) | 0;
}

export function positive(x: f64): boolean {
  return x > 0;
}

export function twice(values: Int32Array): Int32Array {
  const out: Int32Array = new Int32Array(values.length);
  for (let i: i32 = 0; i < values.length; i++) out[i] = Math.imul(values[i], 2);
  return out;
}

export function nothing(x: f64): void {
  if (x > 0) return;
}

// Arrays writable in place: `dst` is written (the caller's memory), `src` is read-only.
export function copy(dst: Float64Array, src: Float64Array, k: f64): void {
  for (let i: i32 = 0; i < dst.length && i < src.length; i++) dst[i] = src[i] * k;
}

// Records: converted from JS object to struct and back, field by field.
export type Point = { x: f64; y: f64; n: i32; ok: boolean };

export function moves(p: Point, dx: f64): Point {
  return { x: p.x + dx, y: p.y, n: (p.n + 1) | 0, ok: !p.ok };
}

// JS errors thrown with throw: they come back across the boundary with their class code and message (NULL without one).
export function throws(k: i32): f64 {
  if (k === 1) throw new RangeError('out of range: ñ ✓');
  if (k === 2) throw new TypeError();
  if (k === 3) throw new Error('plain');
  return 1.5;
}

// The error comes after writing to the caller's array (as in JS, the write stays).
export function throwsVoid(dst: Float64Array, x: f64): void {
  dst[0] = x;
  if (x < 0) throw new URIError('after the write');
}
