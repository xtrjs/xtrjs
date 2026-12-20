// new Map(pairs), new Map(m), new Set(s), new Set(m.keys()): same results in Node and in Rust (tests/maps-from.test.ts).
type P = { x: f64 };

export function evens(a: f64, b: f64): f64[] {
  const m = new Map<f64, f64>([[a, 1], [b, 2], [NaN, 3], [-0, 4], [a, 5]]);
  const out: f64[] = [f64(m.size)];
  for (const [k, v] of m) out.push(k, v);
  const n = new Map(m);
  n.set(b, 9);
  const e = new Map<f64, f64>(m.entries());
  e.delete(a);
  for (const [k, v] of n) out.push(k, v);
  out.push(-1);
  for (const [k, v] of e) out.push(k, v);
  out.push(f64(m.size), m.get(b) ?? -7);
  return out;
}

export function sets(xs: f64[]): f64[] {
  const m = new Map<f64, f64>();
  for (const x of xs) m.set(x, x * 2);
  const s = new Set(m.keys());
  const v = new Set(m.values());
  const t = new Set(s);
  t.add(1000);
  const u = new Set<f64>(s.values());
  return [f64(s.size), ...s, -1, f64(v.size), ...v, -1, ...t, -1, ...u];
}

export function objects(n: i32): f64[] {
  const m: Map<i32, P> = new Map([[1, { x: 1 }], [2, { x: f64(n) }]]);
  const l = new Map<i32, f64[]>([[0, [f64(n)]], [1, []]]);
  l.get(1)!.push(5);
  const out: f64[] = [];
  for (const [k, p] of m) out.push(f64(k), p.x);
  for (const [k, v] of l) out.push(f64(k), ...v);
  return out;
}
