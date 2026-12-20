// Array, Map, Set and record parameters the function changes: the caller sees the changes, as in JS (in Rust, `&mut`;
// at the boundary, the bridge returns the final state to the same JS object). Used in tests/writeback.test.ts.

export type Point = { x: f64; y: f64 };
export type Route = { id: i32; pts: Point[]; marks: Set<i32> };
export type Boxed = { min: Point; max: Point; n: i32 };

// ---- Array of scalars and of strings: any change (growing, shortening, reordering).

export function push(xs: f64[], v: f64): i32 {
  xs.push(v);
  xs.push(v * 2);
  return xs.length;
}

export function trims(xs: f64[], n: i32): void {
  xs.length = n;
}

export function sorts(xs: f64[]): void {
  xs.sort((a, b) => a - b);
}

export function reverse(xs: i32[]): void {
  xs.reverse();
}

export function remove(xs: f64[]): f64 {
  return xs.shift() ?? -1;
}

export function splice(xs: i32[], i: i32): i32[] {
  return xs.splice(i, 1, 7, 8);
}

export function writes(xs: f64[], i: i32, v: f64): void {
  xs[i] = v;
}

function doubleUp(xs: f64[]): void {
  for (let i: i32 = 0; i < xs.length; i++) xs[i] *= 2;
}

/** Changes its parameter through another function (twice): also inferred. */
export function doubleUp2(xs: f64[]): void {
  doubleUp(xs);
  doubleUp(xs);
}

/** Changes made before an error are visible to the caller, as in JS. */
export function pushAndThrow(xs: f64[], v: f64): void {
  xs.push(v);
  if (v < 0) throw new RangeError('negative');
  xs.push(v);
}

export function greet(ns: string[]): void {
  ns.push('hola');
  if (ns.length > 1) ns[0] = ns[0] + '!';
}

export function negates(bs: boolean[]): void {
  for (let i: i32 = 0; i < bs.length; i++) bs[i] = !bs[i];
}

/** Two parameters that change at once. */
export function pass(a: f64[], b: f64[]): void {
  while (a.length > 0) b.push(a.pop()!);
}

/** One changes, the other is only read: the read one is not returned. */
export function copyInto(dst: f64[], src: f64[]): void {
  for (const v of src) dst.push(v);
}

/** Only reads: not writable (and not written back). */
export function sum(xs: f64[]): f64 {
  let s: f64 = 0;
  for (const v of xs) s += v;
  return s;
}

// ---- Arrays of arrays.

export function rows(m: f64[][]): void {
  if (m.length > 0) m[0].push(1);
  m.push([2, 3]);
  m[(m.length - 1) | 0].reverse();
  for (let i: i32 = 0; i < m.length; i++) m[i].sort((a, b) => b - a);
}

// ---- Records.

export function moves(p: Point, dx: f64): void {
  p.x += dx;
}

export function moveAll(ps: Point[], dx: f64): i32 {
  for (let i: i32 = 0; i < ps.length; i++) ps[i].x += dx;
  ps.push({ x: dx, y: -dx });
  return ps.length;
}

export function grows(r: Route, x: f64): void {
  r.pts.push({ x, y: x });
  r.marks.add(i32(x));
  r.id = (r.id + 1) | 0;
  if (r.pts.length > 1) r.pts[0].y = -0;
}

export function widen(c: Boxed, d: f64): void {
  c.min.x -= d;
  c.min.y -= d;
  c.max.x += d;
  c.max.y += d;
  c.n++;
}

function raiseY(p: Point): void {
  p.y += 1;
}

/** An element of a parameter, passed to another function that changes it: the same object. */
export function raiseFirst(ps: Point[]): void {
  if (ps.length > 0) raiseY(ps[0]);
  if (ps.length > 1) raiseY(ps[(ps.length - 1) | 0]);
}

export function raiseBox(c: Boxed): void {
  raiseY(c.min);
  raiseY(c.max);
}

// ---- Map and Set.

export function count(m: Map<f64, i32>, x: f64): void {
  m.set(x, ((m.get(x) ?? 0) + 1) | 0);
}

/** Deleting and re-adding a key moves it to the end (the JS order). */
export function atEnd(m: Map<i32, f64>, k: i32): void {
  const v: f64 = m.get(k) ?? 0;
  m.delete(k);
  m.set(k, v + 1);
}

export function empty(m: Map<i32, f64>): void {
  m.clear();
  m.set(5, -0);
}

export function rotate(s: Set<i32>, k: i32): void {
  s.delete(k);
  s.add(k);
  s.add((k + 100) | 0);
}

/** A Map whose values are objects: entries can be deleted, not replaced. */
export function prune(m: Map<i32, Point>, k: i32): boolean {
  return m.delete(k);
}

// ---- A local passed to a function that changes it (by reference, no copy).

function fill(xs: f64[], n: i32): void {
  for (let i: i32 = 0; i < n; i++) xs.push(f64(i));
}

export function local(n: i32): f64 {
  const xs: f64[] = [];
  fill(xs, n);
  doubleUp(xs);
  return sum(xs);
}

/** Changes and throws from an inner function; the caller catches it: the changes remain. */
export function caught(xs: f64[]): i32 {
  try {
    pushAndThrow(xs, -1);
  } catch (e) {
    if (e instanceof RangeError) return xs.length;
  }
  return -1;
}

// ---- Values that may be missing inside a parameter that changes (undefined/null × write-back).

export type Optionals = { n?: f64; k: i32 | null; q?: Point; xs: (f64 | undefined)[] };

/** Optional fields and elements: they appear, disappear or go from undefined to null; the object in `q` is new. */
export function refill(o: Optionals, v: f64): void {
  o.n ??= v;
  if (v > 0) o.k = null;
  else o.k = 7;
  o.q ??= { x: v, y: -v };
  o.xs.push(undefined);
  if (o.xs.length > 1) o.xs[0] = v;
  if (o.xs.length > 2) o.xs[1] = undefined;
}

/** Only changes a scalar field: optionals that do not change (also an object that is present) are not touched. */
export function countOptional(o: Optionals): void {
  o.xs.push(o.n ?? -1);
}

/** Map with values that can be null; pop from an Array of scalars (T | undefined). */
export function nullify(m: Map<i32, f64 | null>, xs: f64[], k: i32): f64 | undefined {
  m.set(k, null);
  m.set((k + 1) | 0, f64(xs.length));
  return xs.pop();
}

/** An Array of optional objects: they can be added (also undefined), not changed through the optional (TSN099). */
export function addTo(ps: (Point | undefined)[], v: f64): i32 {
  ps.push(undefined);
  ps.push({ x: v, y: v });
  return ps.length;
}

/** A read-only optional parameter next to one that changes. */
export function withDefault(xs: f64[], extra?: f64[], factor: f64 = 2): void {
  xs.push(f64(extra?.length ?? -1) * factor);
}

// ---- Strings: text keys and values in Map and Set, text fields in records.

export type Note = { title: string; n: f64; author?: string };

export function label(m: Map<string, string>, k: string): void {
  m.delete(k);
  m.set(k, k + '!');
  m.set('updated', '\uD800');
}

export function countWords(m: Map<string, i32>, s: string): void {
  for (const w of s.split(' ')) m.set(w, ((m.get(w) ?? 0) + 1) | 0);
}

export function rotateStrings(s: Set<string>, k: string): void {
  s.delete(k);
  s.add(k);
  s.add(k + k);
}

export function retitle(n: Note, t: string): void {
  n.title = t + n.title;
  if (n.author === undefined) n.author = t;
  else n.author = undefined;
  n.n += 1;
}

export function notes(ns: Note[], t: string): void {
  for (let i: i32 = 0; i < ns.length; i++) ns[i].title += t;
  ns.push({ title: t, n: 0, author: undefined });
}

export function byTitle(m: Map<string, Note>, t: string): void {
  if (m.has(t)) m.delete(t);
}

// Results with strings inside (through the registry, no write-back).
export function index(ws: string[]): Map<string, i32> {
  const m = new Map<string, i32>();
  for (let i: i32 = 0; i < ws.length; i++) m.set(ws[i], ((m.get(ws[i]) ?? 0) + i) | 0);
  return m;
}

export function cards(ns: string[], m: Map<string, string | undefined>): Note[] {
  return ns.map((t, i) => ({ title: t, n: f64(i), author: m.get(t) ?? undefined }));
}

export function letters(s: string): Set<string> {
  const r = new Set<string>();
  for (const c of s) r.add(c);
  return r;
}
