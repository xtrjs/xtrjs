// Map and Set through the registry (tests/registry.test.ts): key/value pairs and elements in insertion order.
export function sumValues(m: Map<f64, i32>): i32 {
  let s: i32 = 0;
  m.forEach((v) => {
    s = (s + v) | 0;
  });
  return s;
}

export function reverse(m: Map<i32, f64>): Map<f64, i32> {
  const r = new Map<f64, i32>();
  for (const [k, v] of m) r.set(v, k);
  return r;
}

export function uniques(xs: f64[]): Set<f64> {
  return new Set(xs);
}

export function truthy(s: Set<boolean>): i32 {
  return s.has(true) ? s.size : (-s.size) | 0;
}
