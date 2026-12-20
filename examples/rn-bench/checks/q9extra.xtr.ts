// Ninth batch: re-exported whole by q9barrel.xtr.ts (`export * from`). checks/js/q9extra.ts: same text.
export type Q9Pair = { a: f64; b: f64 };

export function imSumPair(p: Q9Pair): f64 {
  return p.a + p.b;
}
