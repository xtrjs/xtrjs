// Bitwise operators on i32 (tests/bitwise.test.ts): Node and the generated Rust give the same.
export type Flags = { bits: i32; on: boolean };

export function and(a: i32, b: i32): i32 {
  return a & b;
}
export function or(a: i32, b: i32): i32 {
  return a | b;
}
export function xor(a: i32, b: i32): i32 {
  return a ^ b;
}
export function not(a: i32): i32 {
  return ~a;
}
export function shl(a: i32, b: i32): i32 {
  return a << b;
}
export function shr(a: i32, b: i32): i32 {
  return a >> b;
}
// `>>>` gives a uint32: as f64 it is the unsigned value; inside `| 0`, its bits as i32.
export function ushr(a: i32, b: i32): f64 {
  return a >>> b;
}
export function ushrBits(a: i32, b: i32): i32 {
  return (a >>> b) | 0;
}
// The operands of a bitwise operator accept the same modular chains as `| 0`.
export function mixed(a: i32, b: i32): i32 {
  return (((a + b) & 0xff) ^ ((a - b) << 3)) | ((a / b) >> 1) | ~(-a + Math.abs(b)) | ((a >>> 3) & b);
}
export function unaryPlus(a: i32, x: f64): f64 {
  return +x + f64(+a);
}
export function compound(a: i32, b: i32): i32 {
  let x: i32 = a;
  x &= b | 0x0f0f;
  x |= 3;
  x ^= a;
  x <<= b;
  x >>= 2;
  return x;
}
export function arrayCompound(a: i32, b: i32): i32 {
  const v: Int32Array = new Int32Array(5);
  for (let i: i32 = 0; i < v.length; i++) v[i] = a;
  v[0] &= b;
  v[1] |= b;
  v[2] ^= b;
  v[3] <<= b;
  v[4] >>= b;
  return (v[0] ^ v[1] ^ v[2] ^ v[3] ^ v[4]) | 0;
}
export function fieldCompound(a: i32, b: i32): i32 {
  const f: Flags = { bits: a, on: true };
  f.bits ^= b;
  f.bits <<= 1;
  f.on &&= f.bits > 0;
  f.on ||= b === 0;
  return f.on ? f.bits : ~f.bits;
}
export function logicalAssign(a: boolean, b: boolean): i32 {
  let x: boolean = a;
  let y: boolean = a;
  x &&= b;
  y ||= b;
  return (x ? 1 : 0) | (y ? 2 : 0);
}
// 32-bit FNV-1a over the elements: the classic JS hash, with `>>> 0` to see it unsigned.
export function fnv1a(v: Int32Array): f64 {
  let h: i32 = -2128831035; // 0x811c9dc5 | 0
  let k: i32 = 0;
  for (let i: i32 = 0, n: i32 = v.length; i < n; i++, k++) {
    h ^= (v[i] + k) & 0xff;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
