// undefined and null (tests/optional.test.ts): T | undefined, T | null and T | null | undefined, as in JS.
export type Point = { x: f64; y: f64 };
export type Route = { name: i32; pts: Point[] };

function search(xs: f64[], v: f64): i32 | undefined {
  for (let i: i32 = 0; i < xs.length; i++) if (xs[i] === v) return i;
  return undefined;
}

function half(x: f64): f64 | undefined {
  if (x < 0) return;
  if (x > 100) return undefined;
  return x / 2;
}

// No return at the end: undefined (TypeScript allows it because the type includes undefined).
function sign(x: f64): boolean | undefined {
  if (x > 0) return true;
  if (x < 0) return false;
}

function maybeNull(x: f64): f64 | null {
  return x === 0 ? null : x;
}

function three(k: i32): f64 | null | undefined {
  if (k === 0) return undefined;
  if (k === 1) return null;
  return f64(k) * 1.5;
}

// Narrowing: === undefined, !== null, == null, and the present value afterwards.
export function narrow(k: i32): f64 {
  const v = three(k);
  if (v === undefined) return -1;
  if (v === null) return -2;
  return v + 1;
}

export function loose(k: i32): f64 {
  const v = three(k);
  let s: f64 = 0;
  if (v == null) s += 10;
  if (v != undefined) s += v;
  if (undefined == v) s += 100;
  if (null === v) s += 1000;
  if (v !== null && v !== undefined) s += 0.5;
  return s;
}

export function coalesce(x: f64): f64 {
  const a = half(x) ?? -1;
  const b: f64 | undefined = half(x - 50);
  const c = b ?? a ?? 7;
  let d: f64 | undefined;
  d ??= c * 2;
  d ??= 99;
  const e: f64 | null = maybeNull(x);
  return a + c + d + (e ?? 0.25);
}

export function notStarted(n: i32): f64 {
  let last: f64 | undefined;
  for (let i: i32 = 0; i < n; i++) last = f64(i) * 2;
  return last === undefined ? NaN : last;
}

export function returns(x: f64): f64 {
  const m = half(x);
  const s = sign(x);
  let t: f64 = m === undefined ? -1 : m;
  if (s === true) t += 1000;
  if (s === false) t += 2000;
  if (s === undefined) t += 3000;
  if (s) t += 0.5;
  if (!s) t += 0.25;
  return t;
}

// Equality between optionals (and with a value): same state and same value (NaN not equal to NaN, 0 equal to -0).
export function same(a: f64, b: f64): i32 {
  const x = half(a);
  const y = half(b);
  let r: i32 = 0;
  if (x === y) r |= 1;
  if (x !== y) r |= 2;
  if (x === 0) r |= 4;
  if (y === 1) r |= 8;
  const n1: f64 | null | undefined = three(i32(a));
  const n2: f64 | null | undefined = three(i32(b));
  if (n1 === n2) r |= 16;
  return r;
}

export function nonNull(x: f64): f64 {
  const m = half(x);
  return m! * 3;
}

// Optional strings.
function name(k: i32): string | undefined {
  return k > 0 ? 'n' + String(k) : undefined;
}

export function strings(k: i32): f64 {
  const s = name(k);
  const t: string = s ?? 'none';
  let r: f64 = f64(t.length);
  if (s !== undefined) r += f64(s.length) * 100;
  if (s === 'n7') r += 0.5;
  const u = s?.length ?? -1;
  return r + f64(u) * 10000;
}

// Optional records, arrays and maps: ?. (field, method, index), object truthiness, ! and ??.
function point(k: i32): Point | undefined {
  return k > 0 ? { x: f64(k), y: f64(k) * 2 } : undefined;
}

function list(k: i32): f64[] | undefined {
  if (k <= 0) return undefined;
  const a: f64[] = [];
  for (let i: i32 = 0; i < k; i++) a.push(f64(i) * 1.5);
  return a;
}

export function objects(k: i32): f64 {
  const p = point(k);
  const xs = list(k);
  let r: f64 = 0;
  r += p?.x ?? -1;
  r += f64(xs?.length ?? -1) * 10;
  r += f64(xs?.indexOf(3) ?? -5) * 100;
  r += (xs?.[0] ?? -7) * 1000;
  r += (xs !== undefined ? xs[(k + 3) | 0] ?? 0.0625 : 0) + (xs !== undefined && xs[(k - 1) | 0] === undefined ? 0.03125 : 0);
  if (p) r += p.y;
  if (xs) r += xs[0];
  if (!xs) r += 0.125;
  if (xs !== undefined && xs.length > 2) r += xs[2] * 3;
  const q: Point = p ?? { x: 9, y: 9 };
  return r + q.x;
}

// `a?.[i]` out of range (or after a `?.` in the chain) on the left of `??` or compared with undefined: undefined,
// like `a[i] ?? d` (not a panic).
export function optionalIndices(k: i32): f64 {
  const xs = list(k);
  const r: Route | undefined = k > 1 ? { name: k, pts: [{ x: 1, y: 2 }] } : undefined;
  let s: f64 = xs?.[(k + 2) | 0] ?? -1;
  s += (xs?.[(k - 1) | 0] ?? -2) * 10;
  s += xs?.[(k + 5) | 0] === undefined ? 100 : 0;
  s += (xs?.[f64(k) + 0.5] ?? -3) * 1000;
  s += (r?.pts[k]?.x ?? -4) * 10000;
  s += r?.pts[0].y ?? 0.5;
  const ps: Point[] = [{ x: 3, y: 4 }];
  s += (ps[k]?.x ?? -5) * 100000;
  return s;
}

export function paths(k: i32): f64 {
  const rs: Route[] = [];
  for (let i: i32 = 0; i < k; i++) rs.push({ name: i, pts: [{ x: f64(i), y: 1 }] });
  let s: f64 = rs.find((x) => x.name === 2)?.pts[0].x ?? -1;
  s += f64(rs.find((x) => x.name === 1)?.pts.length ?? -10);
  const m = new Map<i32, Point>();
  m.set(1, { x: 5, y: 6 });
  s += m.get(k)?.y ?? 0.5;
  if (m.get(1)) s += 100;
  return s;
}

// Arrays of optionals, maps with optional values, and what pop, shift, at and get return.
export function elements(n: i32): Float64Array {
  const a: (f64 | undefined)[] = [];
  for (let i: i32 = 0; i < n; i++) a.push(((i % 2) | 0) === 0 ? f64(i) : undefined);
  const m = new Map<i32, f64 | null>();
  m.set(0, null);
  m.set(1, 2.5);
  const out = new Float64Array(8);
  let s: f64 = 0;
  for (const v of a) s += v ?? 100;
  out[0] = s;
  const last = a.pop();
  out[1] = last === undefined ? -1 : last;
  const pri = a.shift();
  out[2] = pri ?? -2;
  const g0 = m.get(0);
  out[3] = g0 === null ? -3 : g0 === undefined ? -4 : g0;
  const g1 = m.get(1);
  out[4] = g1 ?? -5;
  out[5] = m.get(7) ?? -6;
  const at = a.at(-1);
  out[6] = at ?? -7;
  const f = search([1, 2, 3], f64(n));
  out[7] = f === undefined ? -8 : f64(f);
  return out;
}

// Optional parameters (x?: T) and with a default value (x = d: only when undefined is passed, as in JS).
function scale(x: f64, k?: f64, d: f64 = 10, s = 0.5): f64 {
  return x * (k ?? 2) + d + s;
}

function count(xs: f64[] = [1, 2, 3], extra?: f64[]): f64 {
  return f64(xs.length) + (extra?.length !== undefined ? f64(extra.length) * 100 : 0.25);
}

function label(n: i32, pre: string = 'n', maybeNull: f64 | null = 7): string {
  return pre + String(n) + (maybeNull === null ? '!' : String(maybeNull));
}

export function parameters(x: f64): f64 {
  const xs: f64[] = [x, x];
  const missing: f64 | undefined = x > 0 ? undefined : 3;
  return scale(x) + scale(x, 3) * 10 + scale(x, missing, undefined) * 100 + scale(x, 1, 2, 3) * 1000 +
    count() + count(xs) * 10 + count(xs, [1]) * 100 + f64(label(1).length) + f64(label(2, 'ab', null).length) * 10 + f64(label(3, undefined, undefined).length) * 100;
}

// Optional fields: the literal always writes them (also `field: undefined`).
export type Card = { id: i32; note?: f64; weight: f64 | null; prev?: Point };

function card(k: i32): Card {
  return { id: k, note: k > 1 ? f64(k) / 2 : undefined, weight: k > 2 ? null : 1.5, prev: k > 3 ? { x: 1, y: f64(k) } : undefined };
}

export function fields(k: i32): f64 {
  const f = card(k);
  let r: f64 = f.note ?? -1;
  if (f.weight !== null) r += f.weight * 10;
  r += (f.prev?.y ?? -3) * 100;
  f.note ??= 0.125;
  r += f.note * 1000;
  f.weight = 2;
  if (f.prev !== undefined) r += f.prev.x * 10000;
  f.prev = undefined;
  return r + (f.prev === undefined ? 0.5 : 0) + (f.weight ?? 0);
}

// Typed arrays and strings: at, find, findLast, codePointAt and s[i] give T | undefined.
export function typedArrays(k: i32): f64 {
  const a = new Float64Array([1.5, -2, 3]);
  const s = 'hé😀';
  let r: f64 = (a.at(k) ?? 100) + (a.find((v) => v > f64(k)) ?? 1000) + (a.findLast((v) => v < f64(k)) ?? 10000);
  r += f64(s.codePointAt(k) ?? -1) * 2;
  const c = s.at(k);
  r += c === undefined ? 0.5 : f64(c.length) * 0.25;
  r += f64((s[k] ?? 'zz').length) * 0.125;
  return r + f64(s.at((-k) | 0)?.length ?? 7) + a.at(-1)!;
}

// Methods on an optional: after checking it, with `!` and with `?.` (the array is not copied).
type Bag = { ps?: f64[]; m: Map<i32, f64[]> | null };

function map(): Map<i32, f64[]> {
  const m = new Map<i32, f64[]>();
  m.set(1, [5, 6]);
  return m;
}

export function receivers(k: i32): f64 {
  const xs: f64[] | undefined = k > 0 ? [1, 2, 3] : undefined;
  const b: Bag = { ps: k > 1 ? [4, 0.5] : undefined, m: k > 2 ? map() : null };
  let s: f64 = 0;
  if (b.ps !== undefined) {
    s += f64(b.ps.length) + b.ps[0];
    for (const v of b.ps) s += v;
  }
  if (xs) s += f64(xs.indexOf(2)) + f64(xs.filter((v) => v > 1).length) * 10;
  s += f64(b.m?.get(1)?.length ?? 9) * 100 + f64(b.m?.size ?? 0) * 1000 + (xs?.includes(3) ? 0.25 : 0);
  if (k > 1) s += b.ps!.reduce((a, v) => a + v, 0) * 10000 + xs!.map((v) => v * 2)[2];
  return s;
}
