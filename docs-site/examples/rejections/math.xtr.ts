// The helper moved into a *.xtr.ts file, so native code can call it.
export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}
