// Spread in record literals (tests/spread.test.ts): `{ ...p, x: 1 }`, `{ ...a, ...b }`, `{ id, ...p }`.
// The sources are records built in XTR (a JS object could have more keys or another order, TSN047): each exported
// function copies its parameters field by field and calls a module function that does the spread.
export type P = { x: f64; y: f64; n: string };
export type Q = { id: i32; x: f64; y: f64; n: string };
export type R = { id: i32; pts: f64[]; note?: f64 };
export type Boxed = { min: V; max: V };
export type V = { x: f64; y: f64 };
export type K = { kind: 'k'; v: f64 };
export type F = { a: i32; b: f64 };
export type G = { a: f64; b: f64 };

function copyP(p: P): P {
  return { x: p.x, y: p.y, n: p.n };
}

function copyV(v: V): V {
  return { x: v.x, y: v.y };
}

/** One field changed: the rest, copied from `p` (a parameter of a module function that always receives a new record). */
function movesL(p: P, d: f64): P {
  return { ...p, x: p.x + d };
}

export function moves(p: P, d: f64): P {
  return movesL(copyP(p), d);
}

/** Two spreads: the last one wins in each field. The sources: local variables with new records. */
export function mix(a0: V, b0: V): f64 {
  const a = copyV(a0);
  const b: V = { x: b0.x, y: b0.y };
  const c: V = { ...a, ...b };
  const e: V = { ...a, ...b, y: a.y };
  return c.x * 1000 + c.y * 100 + e.x * 10 + e.y;
}

/** A field before a spread that lacks it: keys in the order of the target type. The source: a call. */
export function withId(p: P, id: i32): Q {
  return { id, ...copyP(p) };
}

/** The fields of `p` are read when the spread is reached, before the later values (which change `p`). */
export function order(p0: V): f64 {
  const p = copyV(p0);
  const q: V = { ...p, x: raise(p) };
  return q.y * 1000 + p.y * 10 + q.x;
}

function raise(p: V): f64 {
  p.y = p.y + 1;
  return 7;
}

/** A field that is an object is replaced by a new one. */
export function addTo(r0: R, v: f64): f64 {
  const r: R = { id: r0.id, pts: [...r0.pts], note: r0.note };
  const s: R = { ...r, pts: [...r.pts, v] };
  s.pts[0] = -1;
  return r.pts[0] * 100 + s.pts[0] * 10 + s.pts.length + (s.note ?? 0.5);
}

/** From a new object (a call) the object fields are moved too. */
export function again(v: f64): f64 {
  const s: R = { ...updated(v), id: 9 };
  return s.id + s.pts[0] + s.pts.length;
}

function updated(v: f64): R {
  return { id: 1, pts: [v, v], note: undefined };
}

/** A spread inside another literal; the source, from a conditional. */
export function part(c: Boxed): f64 {
  const m: V = { ...(c.max.x > 0 ? copyV(c.min) : { x: -1, y: -1 }), y: 0 };
  const n: Boxed = { min: { ...copyV(c.max) }, max: m };
  return n.min.x * 100 + n.min.y * 10 + n.max.x + n.max.y;
}

/** A constant field (`kind: 'k'`). */
export function constant(k0: K): f64 {
  const k: K = { kind: 'k', v: k0.v };
  const j: K = { ...k, v: k.v * 2 };
  return j.kind === 'k' ? j.v : -1;
}

/** i32 → f64 (number to number, exact). */
export function width(f0: F): f64 {
  const f: F = { a: f0.a, b: f0.b };
  const g: G = { ...f };
  return g.a + g.b;
}

/** Strings: values (shared). */
export function text(p: P): string {
  const q: P = { ...copyP(p), y: 2 };
  return q.n + q.y;
}

/** A union variant narrowed by TypeScript: the literal belongs to that variant. */
export type L = { kind: 'a'; v: f64 } | { kind: 'b'; w: f64 };
function copyL(l: L): L {
  return l.kind === 'a' ? { kind: 'a', v: l.v } : { kind: 'b', w: l.w };
}
export function variant(l0: L): f64 {
  const l = copyL(l0);
  const m: L = l.kind === 'a' ? { ...l, v: l.v + 1 } : { ...l, w: 0 };
  return m.kind === 'a' ? m.v : m.w - 1;
}
