// The function stays in the file: pick it with a value the app passes.
function scale(x: number): number {
  return x * 2;
}
function shift(x: number): number {
  return x + 1;
}

export function mapAll(a: Float64Array, op: 'scale' | 'shift'): Float64Array {
  return op === 'scale' ? a.map((x) => scale(x)) : a.map((x) => shift(x));
}
