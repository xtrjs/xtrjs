// On-device check of the pending items closed after strings: changing the value of m.get(k)! and
// m.get(k)?. in place (also in a Map<i32, f64[]> parameter that is written back); flat, flatMap,
// copyWithin, toReversed, toSpliced and with; new Map(pairs), new Map(m), new Set(…); Map and Set in Promise.all.
// checks/js/leftovers.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.
type RsP = { x: f64; xs: f64[] };
type RsQ = { x: f64; y: f64 };

// ---- m.get(k)!.push, m.get(k)?.push ----
export function rsGroup(xs: f64[]): Map<i32, f64[]> {
  const m = new Map<i32, f64[]>();
  for (const x of xs) {
    const k: i32 = (i32(x) % 3) | 0;
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(x);
  }
  return m;
}

export function rsOptional(xs: f64[]): f64[] {
  const m = new Map<i32, f64[]>();
  m.set(1, []);
  const out: f64[] = [];
  for (const x of xs) {
    const k: i32 = x > 0 ? 1 : 2;
    out.push(f64(m.get(k)?.push(x) ?? -1));
    m.get(k)?.sort((a, b) => b - a);
  }
  out.push(-9, ...m.get(1)!);
  return out;
}

export function rsRecords(n: i32): Map<i32, RsP> {
  const m = new Map<i32, RsQ>();
  const r = new Map<i32, RsP>();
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
    r.get(i)!.x = m.get(i)!.x + m.get(i)!.y;
  }
  return r;
}

// A parameter changed through get: it is written back.
export function rsAdd(m: Map<i32, f64[]>, k: i32, x: f64): void {
  m.get(k)?.push(x);
  m.get(k)?.sort((a, b) => a - b);
}
export function rsAddForced(m: Map<i32, f64[]>, k: i32, x: f64): i32 {
  m.get(k)!.push(x);
  return m.get(k)!.length;
}
export function rsChangeRecordInMap(m: Map<i32, RsP>): void {
  const ks = [...m.keys()];
  for (const k of ks) {
    m.get(k)!.x += 1;
    m.get(k)!.xs.push(f64(k));
  }
}

// ---- Copies and flattening ----
export function rsCopy(xs: f64[], t: i32, s: i32, e: i32): f64[][] {
  const a: f64[] = xs.slice();
  a.copyWithin(t, s, e);
  const b: f64[] = xs.slice();
  b.copyWithin(t, s);
  return [a, b];
}

export function rsCopyInPlace(xs: f64[], t: i32, s: i32): void {
  xs.copyWithin(t, s);
}

export function rsCopies(xs: f64[], i: i32, d: i32): f64[][] {
  return [xs.toReversed(), xs.toSpliced(i), xs.toSpliced(i, d), xs.toSpliced(i, d, 7, 8, 9)];
}

export function rsWith(xs: f64[], i: i32, v: f64): f64[] {
  return xs.with(i, v);
}

export function rsWithText(xs: string[], i: i32): string[] {
  return xs.with(i, 'z').toReversed().toSpliced(0, 1);
}

export function rsWithTaken(xs: f64[], i: i32): string {
  try {
    return xs.with(i, 1).join(',');
  } catch (e) {
    if (e instanceof RangeError) return `${e.name}: ${e.message}`;
    return 'other';
  }
}

export function rsFlatten(a: f64[][]): f64[] {
  return a.flat();
}

export function rsFlattenDeep(b: f64[][][]): f64[] {
  const one: f64[][] = b.map((x) => x.map((f) => f.slice())).flat();
  return b.flat(2).concat([f64(one.length)]);
}

export function rsFlatMap(xs: f64[]): f64[] {
  return xs.flatMap((x, i) => (x > 2 ? [x, -x, f64(i)] : []));
}

export function rsFlatMapRecords(xs: f64[]): RsQ[] {
  return xs.flatMap((x) => [{ x, y: x * 2 }, { x: -x, y: 0 }]);
}

// ---- new Map / new Set from others ----
export function rsFromPairs(a: f64, b: f64): Map<f64, f64> {
  return new Map<f64, f64>([[a, 1], [b, 2], [NaN, 3], [-0, 4], [a, 5]]);
}

export function rsCopyMap(m: Map<f64, f64>): Map<f64, f64> {
  const n = new Map(m);
  n.set(0.5, 9);
  const e = new Map<f64, f64>(m.entries());
  e.clear();
  n.set(-1, f64(e.size));
  return n;
}

export function rsSets(m: Map<f64, string>): Set<f64> {
  const s = new Set(m.keys());
  const t = new Set(s);
  t.add(1000);
  const u = new Set<f64>(s.values());
  u.delete(1);
  return new Set([...t, ...u, f64(u.size)]);
}

export function rsSetStrings(m: Map<f64, string>): Set<string> {
  return new Set(m.values());
}

// ---- Map and Set in Promise.all ----
async function rsSumMap(m: Map<i32, f64>): Promise<f64> {
  let t: f64 = 0;
  for (const v of m.values()) t += v;
  return t;
}

async function rsFilter(m: Map<f64, f64[]>, s: Set<i32>): Promise<Map<i32, f64>> {
  const out = new Map<i32, f64>();
  for (const [k, v] of m) if (s.has(i32(k))) out.set(i32(k), v.reduce((a, x) => a + x, 0));
  return out;
}

async function rsKeys(m: Map<i32, boolean>): Promise<Set<i32>> {
  const s = new Set<i32>();
  m.forEach((v, k) => {
    if (v) s.add(k);
  });
  return s;
}

export async function rsParallelMaps(m: Map<f64, f64[]>, s: Set<i32>): Promise<Map<i32, f64>> {
  const [a, b] = await Promise.all([rsFilter(m, s), rsFilter(m, s)]);
  const marks = new Map<i32, boolean>([[1, true], [2, false], [3, true]]);
  const [x, y, z] = await Promise.all([rsSumMap(a), rsSumMap(b), rsKeys(marks)]);
  const r = new Map<i32, f64>(a);
  r.set(-1, x + y);
  for (const k of z) r.set((k + 100) | 0, f64(z.size));
  return r;
}

export async function rsParallelSets(s: Set<string>): Promise<Set<string>> {
  const one = '1';
  const two = '2';
  const [a, b] = await Promise.all([rsStrings(s, one), rsStrings(s, two)]);
  for (const x of b) a.add(x);
  return a;
}

async function rsStrings(s: Set<string>, suffix: string): Promise<Set<string>> {
  const r = new Set<string>();
  for (const x of s) r.add(x + suffix);
  return r;
}
import { f64, i32 } from '../../../../packages/xtrjs/types/runtime.ts';
