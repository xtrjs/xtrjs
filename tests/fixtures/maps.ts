// Map and Set: same results in Node and in Rust (tests/maps.test.ts).
type Point = { x: f64; y: f64 };

// SameValueZero keys: NaN equals NaN, -0 is stored as +0; the order is insertion order.
export function keys(xs: f64[]): f64[] {
  const m = new Map<f64, f64>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  const out: f64[] = [f64(m.size), m.has(NaN) ? 1 : 0, m.has(-0) ? 1 : 0, m.get(0) ?? -1];
  for (const [k, v] of m) out.push(k, v);
  m.delete(xs.length > 0 ? xs[0] : 0);
  m.set(xs.length > 0 ? xs[0] : 0, 99);
  for (const k of m.keys()) out.push(k);
  for (const v of m.values()) out.push(v);
  return out;
}

// Deleting and adding during a traversal: JS visits the added entries and skips the deleted ones.
export function walk(n: i32): f64[] {
  const m = new Map<i32, f64>();
  for (let i: i32 = 0; i < n; i++) m.set(i, f64(i) * 10);
  const out: f64[] = [];
  m.forEach((v, k) => {
    out.push(f64(k), v);
    if (k === 1) m.delete(3);
    if (k === 2) m.delete(2);
    if (k === 4) m.set(0, -1);
    if (k < 3) m.set((k + 100) | 0, 7);
  });
  out.push(f64(m.size));
  return out;
}

// clear inside a for … of, and new entries afterwards: they are visited.
export function clears(n: i32): f64[] {
  const s = new Set<i32>();
  for (let i: i32 = 0; i < n; i++) s.add(i);
  const out: f64[] = [];
  let ready = false;
  for (const v of s) {
    out.push(f64(v));
    if (!ready && v === 1) {
      ready = true;
      s.clear();
      s.add(50);
      s.add(51);
    }
  }
  out.push(f64(s.size));
  return out;
}

// Many insertions and deletions (storage compaction does not change the order).
export function many(n: i32): f64[] {
  const s = new Set<i32>();
  for (let i: i32 = 0; i < n; i++) s.add(i);
  for (let i: i32 = 0; i < n; i++) if (((i % 3) | 0) !== 0) s.delete(i);
  for (let i: i32 = 0; i < n; i = (i + 2) | 0) s.add(i);
  return Array.from(s, (v, i) => f64(v) * 1000 + f64(i));
}

// Values that are not Copy (Array) and records.
export function groups(xs: f64[]): f64[] {
  const g = new Map<boolean, f64[]>();
  g.set(true, []);
  g.set(false, []);
  for (const x of xs) {
    const pos = x > 0;
    const actual: f64[] = [...g.get(pos)!, x];
    g.set(pos, actual);
  }
  const out: f64[] = [];
  for (const [k, v] of g) out.push(k ? 1 : 0, f64(v.length), v.reduce((a, b) => a + b, 0));
  g.forEach((v, k) => {
    out.push(k ? f64(v.length) : -f64(v.length));
  });
  const pts = new Map<i32, Point>();
  pts.set(1, { x: 1, y: 2 });
  pts.set(2, { x: 3, y: 4 });
  pts.set(1, { x: 5, y: 6 });
  out.push(pts.get(1)!.x, pts.get(2)!.y, f64(pts.size));
  return out;
}

// Set from an Array and from a typed array, spread, Array.from and has/delete.
export function sets(xs: f64[]): f64[] {
  const s = new Set(xs);
  const t = new Set<f64>(Float64Array.from(xs));
  const out: f64[] = [...s, f64(t.size), s.has(NaN) ? 1 : 0, s.delete(-0) ? 1 : 0];
  const u = Array.from(s.values());
  out.push(...u, f64(s.size));
  const m = new Map<f64, i32>();
  for (const x of xs) m.set(x, i32(x));
  out.push(...Array.from(m.keys()), ...[...m.values()].map((v) => f64(v)));
  return out;
}
