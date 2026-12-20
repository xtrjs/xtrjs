// A plain .ts file: it exists only in JavaScript.
export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}
