export function head(a: Float64Array, ratio: number): Float64Array {
  return a.slice(0, i32(a.length * ratio)); // or (a.length * ratio) | 0
}
