export function head(a: Float64Array, ratio: number): Float64Array {
  return a.slice(0, a.length * ratio);
}
