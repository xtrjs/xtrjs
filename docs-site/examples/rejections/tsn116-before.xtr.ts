export function mapAll(a: Float64Array, f: (x: number) => number): Float64Array {
  return a.map((x) => f(x));
}
