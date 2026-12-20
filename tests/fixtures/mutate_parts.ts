// Changing an object through m.get(k)!, m.get(k)?. and a.at(i)!: the same object that is in the map or the array,
// as in JS (tests/mutate-parts.test.ts).
type P = { x: f64; xs: f64[] };
type Q = { x: f64; y: f64 };
type R = { m: Map<i32, f64[]> };

// Grouping: the case that failed to compile (E0596).
export function groupBy(xs: f64[]): f64[] {
  const m = new Map<i32, f64[]>();
  for (const x of xs) {
    const k: i32 = (i32(x) % 3) | 0;
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(x);
  }
  const out: f64[] = [];
  for (const [k, v] of m) out.push(f64(k), f64(v.length), ...v);
  return out;
}

function mark(log: f64[], x: f64): f64 {
  log.push(x);
  return x;
}

// ?. on m.get(k): without the key the arguments are not evaluated, as in JS.
export function optional(xs: f64[]): f64[] {
  const m = new Map<i32, f64[]>();
  m.set(1, []);
  const log: f64[] = [];
  const out: f64[] = [];
  for (const x of xs) {
    const k: i32 = x > 0 ? 1 : 2;
    const n = m.get(k)?.push(mark(log, x)) ?? -1;
    out.push(f64(n));
    m.get(k)?.sort((a, b) => b - a);
  }
  out.push(-9, ...log, -9, ...m.get(1)!);
  return out;
}

// Records in the map: a field written through get is that of the stored record (not a copy).
export function records(n: i32): f64[] {
  const m = new Map<i32, Q>();
  const r = new Map<i32, P>();
  for (let i: i32 = 0; i < n; i++) {
    m.set(i, { x: f64(i), y: 0 });
    r.set(i, { x: 0, xs: [] });
  }
  for (let i: i32 = 0; i < n; i++) {
    m.get(i)!.y = f64(i) * 2;
    m.get(i)!.x++;
    r.get(i)!.xs.push(f64(i));
    r.get(i)?.xs.push(-1);
    r.get(i)!.xs[0] = 7;
    r.get((i + 1) | 0)?.xs.push(100);
  }
  const out: f64[] = [];
  for (const [k, v] of m) out.push(f64(k), v.x, v.y);
  for (const v of r.values()) out.push(f64(v.xs.length), ...v.xs);
  return out;
}

// Maps inside records, in an array, and at(i)!.
export function nested(n: i32): f64[] {
  const rs: R[] = [{ m: new Map<i32, f64[]>() }, { m: new Map<i32, f64[]>() }];
  const a: f64[][] = [[], [], []];
  for (let i: i32 = 0; i < n; i++) {
    const k: i32 = (i % 2) | 0;
    if (!rs[k].m.has(i)) rs[k].m.set(i, []);
    rs[k].m.get(i)!.push(f64(i));
    rs.at(k)!.m.get(i)?.push(f64(i) + 0.5);
    rs.at(-1)!.m.get((i + 1) | 0)?.push(-5);
    a.at(-1)!.push(f64(i));
    a.at((i % 3) | 0)!.push(f64(i) * 10);
  }
  const out: f64[] = [];
  for (const r of rs) {
    for (const [j, w] of r.m) out.push(f64(j), ...w);
  }
  for (const v of a) out.push(f64(v.length), ...v);
  return out;
}

// A parameter changed through get: it is written back to the caller.
export function addTo(m: Map<i32, f64[]>, k: i32, x: f64): void {
  m.get(k)?.push(x);
}
export function usesAdd(n: i32): f64[] {
  const m = new Map<i32, f64[]>();
  m.set(0, []);
  for (let i: i32 = 0; i < n; i++) addTo(m, (i % 2) | 0, f64(i));
  return m.get(0)!;
}
