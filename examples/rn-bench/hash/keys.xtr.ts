// The kernels of the hasher measurement (hash/bench.ts): add every key and look each one up.
export function hashStr(xs: string[]): i32 {
  const s = new Set<string>();
  for (const x of xs) s.add(x);
  let t: i32 = 0;
  for (const x of xs) if (s.has(x)) t = (t + 1) | 0;
  return t;
}
export function hashF64(xs: f64[]): i32 {
  const s = new Set<f64>();
  for (const x of xs) s.add(x);
  let t: i32 = 0;
  for (const x of xs) if (s.has(x)) t = (t + 1) | 0;
  return t;
}
// Many small sets: what creating an index costs.
export function hashSmall(xs: string[]): i32 {
  let t: i32 = 0;
  for (let i: i32 = 0; (i + 8) <= xs.length; i = (i + 8) | 0) {
    const s = new Set<string>();
    for (let j: i32 = 0; j < 8; j++) s.add(xs[(i + j) | 0] ?? '');
    if (s.has(xs[i] ?? '')) t = (t + 1) | 0;
  }
  return t;
}
