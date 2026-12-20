// The remaining typed arrays through the registry (tests/registry.test.ts): each element type with its ABI
// code, as input, writable and output. Separate from ffi_probe.ts, which is copied verbatim into examples/rn-bench.
export function aInt8(src: Uint8Array): Int8Array {
  return new Int8Array(src);
}

export function scale(dst: Uint8ClampedArray, k: f64): void {
  for (let i: i32 = 0; i < dst.length; i++) dst[i] = f64(dst[i]) * k;
}

export function doubleF32(a: Float32Array): Float32Array {
  const out: Float32Array = new Float32Array(a.length);
  for (let i: i32 = 0; i < a.length; i++) out[i] = a[i] * 2;
  return out;
}

export function words(hi: Uint16Array, lo: Int16Array): Uint32Array {
  const out: Uint32Array = new Uint32Array(hi.length);
  for (let i: i32 = 0; i < hi.length; i++) out[i] = f64(hi[i]) * 65536 + f64(lo[i]);
  return out;
}

export function mix(dst: Uint8Array, src: Float32Array): void {
  for (let i: i32 = 0; i < dst.length && i < src.length; i++) dst[i] = src[i];
}
