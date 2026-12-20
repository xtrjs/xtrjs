// Kernels for `node benchmarks/number/bench.ts`: the same index loops written with `i32` counters and with plain
// `number` (no annotation), over a Float64Array and over a `number[]`.

export function sumI32(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += a[i];
  return s;
}

export function sumNumber(a: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

export function sumListI32(a: f64[]): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += a[i];
  return s;
}

export function sumListNumber(a: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

export function smoothI32(a: Float64Array, out: Float64Array): void {
  for (let i: i32 = 1; i < a.length - 1; i++) out[i] = (a[(i - 1) | 0] + a[i] + a[(i + 1) | 0]) / 3;
}

export function smoothNumber(a: Float64Array, out: Float64Array): void {
  for (let i = 1; i < a.length - 1; i++) out[i] = (a[i - 1] + a[i] + a[i + 1]) / 3;
}

export function pairsI32(a: number[]): number {
  let c: i32 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < a.length; j++) if (a[i] > a[j]) c = (c + 1) | 0;
  }
  return c;
}

export function pairsNumber(a: number[]): number {
  let c = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = i + 1; j < a.length; j++) if (a[i] > a[j]) c++;
  }
  return c;
}

// A counter outside a `for` header (a `while` loop): it only changes with `++`, so it is kept as an integer that
// saturates at 2^53 (exactly what f64 does), not bounded by `.length`.
export function sumWhile(a: Float64Array): number {
  let s = 0;
  let i = 0;
  while (i < a.length) {
    s += a[i];
    i++;
  }
  return s;
}

export function smoothWhile(a: Float64Array, out: Float64Array): void {
  let i = 1;
  while (i < a.length - 1) {
    out[i] = (a[i - 1] + a[i] + a[i + 1]) / 3;
    i++;
  }
}
