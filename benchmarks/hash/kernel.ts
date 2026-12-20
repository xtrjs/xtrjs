// Only here so that the generated crate has the Map and Set runtime (benchmarks/hash/bench.ts, tests/hash-flood.test.ts).
export function use(xs: string[], ys: f64[]): i32 {
  const m = new Map<string, i32>();
  for (const x of xs) m.set(x, 1);
  const s = new Set<f64>();
  for (const y of ys) s.add(y);
  return (m.size + s.size) | 0;
}
