// Re-exported in full by barrel.xtr.ts (`export * from`).
export type Pair = { a: f64; b: f64 };

export function sum(p: Pair): f64 {
  return p.a + p.b;
}
