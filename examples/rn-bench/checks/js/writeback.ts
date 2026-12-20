// On-device check: the Array/Map/Set/record parameters the function changes are written
// back into the same JS objects.
// checks/js/writeback.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.
export type CkP = { x: f64; y: f64 };
export type CkR = { id: i32; pts: CkP[]; marks: Set<i32>; names: string[] };

export function push(xs: f64[], v: f64): i32 {
  xs.push(v);
  return xs.length;
}

export function grows(xs: f64[], n: i32): void {
  for (let i: i32 = 0; i < n; i++) xs.push(f64(i) + 0.5);
}

export function trims(xs: f64[], n: i32): void {
  xs.length = n;
}

export function sorts(xs: f64[]): void {
  xs.sort((a, b) => a - b);
}

export function changeOne(xs: f64[], i: i32, v: f64): void {
  xs[i] = v;
}

export function sumOne(xs: f64[]): void {
  for (let i: i32 = 0; i < xs.length; i++) xs[i] += 1;
}

export function readOnly(xs: f64[]): f64 {
  let s: f64 = 0;
  for (const x of xs) s += x;
  return s;
}

export function changeMap(m: Map<f64, f64>): void {
  m.delete(1);
  m.set(1, 10);
  m.set(99, 5);
  m.set(2, 20);
  m.set(-0, 7);
}

export function changeSet(s: Set<i32>): void {
  s.delete(1);
  s.add(1);
  s.add(7);
  s.add(2);
}

export function emptySet(s: Set<i32>): void {
  s.clear();
  s.add(42);
}

export function movePoints(ps: CkP[], dx: f64): i32 {
  for (let i: i32 = 0; i < ps.length; i++) ps[i].x += dx;
  ps.push({ x: 0, y: 0 });
  return ps.length;
}

export function changeRoute(r: CkR): void {
  r.id = (r.id + 1) | 0;
  r.pts[0].y += 1;
  r.pts.push({ x: 9, y: 9 });
  r.marks.add(3);
  r.names.push('ñ😀');
  r.names[0] = r.names[0].toUpperCase();
}

export function pushAndThrow(xs: f64[], v: f64): void {
  xs.push(v);
  if (v < 0) throw new RangeError('negative: ' + String(v));
}

export function copyFirst(ps: CkP[], qs: CkP[]): void {
  ps[0].x = qs[0].x + 1;
}

export function changeStrings(xs: string[]): void {
  xs.push('\uD800');
  xs[0] = xs[0] + '!';
}

export function changeOptionals(xs: (f64 | undefined)[]): void {
  for (let i: i32 = 0; i < xs.length; i++) xs[i] = xs[i] === undefined ? 0 : undefined;
}

export function changeAll(ps: CkP[]): void {
  for (let i: i32 = 0; i < ps.length; i++) {
    ps[i].x += 1;
    ps[i].y -= 1;
  }
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
