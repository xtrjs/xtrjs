// On-device check: Array, Map, Set, nested records and string[] through the JSI bridge.
// checks/js/collections.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.
export type CkPoint = { x: f64; y: f64 };
export type CkRoute = { id: i32; pts: CkPoint[]; marks: Set<i32>; tags: string[] };
export type CkSummary = { n: i32; total: f64; center: CkPoint; ids: i32[] };

export function sumArr(xs: f64[]): f64 {
  let s: f64 = 0;
  for (const x of xs) s += x;
  return s;
}

export function doubleUp(xs: f64[]): f64[] {
  return xs.map((x) => x * 2);
}

export function sumPoints(ps: CkPoint[]): f64 {
  let s: f64 = 0;
  for (const p of ps) s += p.x * p.y;
  return s;
}

export function points(n: i32): CkPoint[] {
  return Array.from({ length: n }, (_, i) => ({ x: f64(i), y: f64(i) / 2 }));
}

export function frequencies(xs: f64[]): Map<f64, i32> {
  const m = new Map<f64, i32>();
  for (const x of xs) m.set(x, ((m.get(x) ?? 0) + 1) | 0);
  return m;
}

export function sumMap(m: Map<f64, f64>): f64 {
  let s: f64 = 0;
  for (const [k, v] of m) s += k * v;
  return s;
}

export function uniques(xs: i32[]): Set<i32> {
  return new Set(xs);
}

export function sumSet(s: Set<f64>): f64 {
  let t: f64 = 0;
  for (const v of s) t += v;
  return t;
}

export function byId(ps: CkPoint[]): Map<i32, CkPoint> {
  const m = new Map<i32, CkPoint>();
  for (let i: i32 = 0; i < ps.length; i++) m.set(i, { x: ps[i].x, y: ps[i].y });
  return m;
}

export function groups(xs: f64[]): Map<boolean, f64[]> {
  const m = new Map<boolean, f64[]>();
  const evens: f64[] = xs.filter((x) => x % 2 === 0);
  const odds: f64[] = xs.filter((x) => x % 2 !== 0);
  m.set(true, evens);
  m.set(false, odds);
  return m;
}

export function summary(r: CkRoute): CkSummary {
  let sx: f64 = 0;
  let sy: f64 = 0;
  for (const p of r.pts) {
    sx += p.x;
    sy += p.y;
  }
  const n: f64 = f64(r.pts.length);
  const ids: i32[] = Array.from(r.marks);
  ids.sort((a, b) => a - b);
  return { n: (r.pts.length + r.tags.length) | 0, total: sx + sy, center: { x: sx / n, y: sy / n }, ids };
}

export function newRoute(id: i32, n: i32): CkRoute {
  const pts: CkPoint[] = points(n);
  const marks = new Set<i32>();
  for (let i: i32 = 0; i < n; i = (i + 2) | 0) marks.add(i);
  const tags: string[] = Array.from({ length: n }, (_, i) => 'tag' + String(i));
  return { id, pts, marks, tags };
}

export function matrix(n: i32): f64[][] {
  return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => f64(i) * f64(n) + f64(j)));
}

export function transpose(m: f64[][]): f64[][] {
  const n: i32 = m.length;
  return Array.from({ length: n > 0 ? m[0].length : 0 }, (_, j) => Array.from({ length: n }, (_, i) => m[i][j] ?? NaN));
}

export function words(s: string): string[] {
  return s.split(' ');
}

export function join(xs: string[], sep: string): string {
  return xs.join(sep);
}

export function lengths(xs: string[]): i32[] {
  return xs.map((x) => x.length);
}

export function negates(xs: boolean[]): boolean[] {
  return xs.map((b) => !b);
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
