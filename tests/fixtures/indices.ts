// `a[i]` with an index that may not be an element (negative, ≥ length, non-integer, NaN, ±Infinity): the result of
// JavaScript, or a compile error (TSN135) where native code cannot give it. See tests/indices.test.ts.

export type P = { x: number; y: number };

// ---- typed arrays: the value in numeric operations (undefined → NaN) ----
export function twice(a: Float64Array, i: number): number {
  return a[i] * 2;
}
export function sumUpTo(a: Float64Array, n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i];
  return s;
}
export function greaterThan(a: Int32Array, i: number, x: number): boolean {
  return a[i] > x;
}
export function equalTo(a: Int32Array, i: number, x: number): boolean {
  return a[i] === x;
}
export function differentFrom(a: Float64Array, i: number, x: number): boolean {
  return a[i] !== x;
}
export function same(a: Float64Array, i: number, j: number): boolean {
  return a[i] === a[j];
}
export function ifPresent(a: Uint8Array, i: number): string {
  return a[i] ? 'yes' : 'no';
}
export function notFound(a: Float32Array, i: number): boolean {
  return !a[i];
}
export function orZero(a: Float64Array, i: number): number {
  return a[i] || 0;
}
export function bits(a: Int32Array, i: number): number {
  return (a[i] | 0) + (a[i] >>> 1) + ~a[i];
}
export function withMath(a: Float64Array, i: number): number {
  return Math.max(a[i], 1) + Math.abs(a[i]) + Math.floor(a[i]);
}
export function isNaNAt(a: Float64Array, i: number): boolean {
  return isNaN(a[i]) && !Number.isFinite(a[i]);
}
export function negated(a: Int16Array, i: number): number {
  return -a[i];
}
export function text(a: Float64Array, i: number): string {
  return 'v=' + a[i] + ` t=${a[i]}`;
}
export function optional(a: Float64Array, i: number): number | undefined {
  return a[i];
}
export function optionalText(a: Float64Array, i: number): string {
  const v: number | undefined = a[i];
  return v === undefined ? 'undefined' : String(v);
}
export function copy(a: Float64Array, b: Int32Array, i: number): string {
  // Storing the read value in a typed array: undefined is stored as NaN (0 in an Int32Array).
  const c = new Float64Array(1);
  const d = new Int32Array(1);
  d[0] = 7;
  c[0] = a[i];
  d[0] = a[i];
  return `${c[0]} ${d[0]} ${b.length}`;
}

// ---- a local that holds an unproven read (undefined in JS) and is used where the substitute is exact ----
export function local(a: Float64Array, j: number, px: number): number {
  const l2 = a[j];
  if (l2 === 0) return 0;
  return (px - l2) / l2 + (l2 > 1 ? 1 : 0);
}
export function localText(xs: string[], j: number): string {
  const w = xs[j];
  return `${w}|${w === 'a'}|${w ? 1 : 0}`;
}

// ---- Array<number> and Array<boolean> ----
export function list(xs: number[], i: number): string {
  return `${xs[i] - 1} ${xs[i] === 3} ${xs[i] < 2} ${xs[i] ?? -1}`;
}
export function flags(bs: boolean[], i: number): string {
  return `${bs[i] ? 'T' : 'F'} ${bs[i] === false} ${!bs[i]}`;
}

// ---- strings ----
export function letter(s: string, i: number): string | undefined {
  return s[i];
}
export function isA(s: string, i: number): string {
  return `${s[i] === 'a'} ${s[i] !== 'a'} ${s[i] ? 'x' : 'y'} <${s[i]}>`;
}

// ---- as an object: the JS TypeError, which a catch catches ----
export function lenOf(s: string, i: number): string {
  try {
    return String(s[i].length);
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}
export function field(ps: P[], i: number): string {
  try {
    return String(ps[i].x + ps[i].y);
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}
export function row(m: number[][], i: number, j: number): string {
  try {
    return String(m[i][j]);
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}
export function putField(ps: P[], i: number): string {
  try {
    ps[i].x = 5;
    return String(ps[0].x);
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

// ---- indices the compiler proves: the fast path, with any use ----
export function maximum(a: Float64Array): number {
  if (a.length === 0) return -1;
  let m = a[0];
  for (let i = 1; i < a.length; i++) if (a[i] > m) m = a[i];
  return m;
}
export function inRange(a: Float64Array, i: number): number {
  if (!Number.isInteger(i) || i < 0 || i >= a.length) return -1;
  const v = a[i];
  return v;
}
export function i32InRange(a: Int32Array, i: i32): i32 {
  if (i >= 0 && i < a.length) return a[i];
  return -1;
}
export function reversed(xs: number[]): number[] {
  const out: number[] = [];
  for (let i = xs.length - 1; i >= 0; i--) out.push(xs[i]);
  return out;
}
export function neighbors(a: Float64Array): number {
  let s = 0;
  for (let i = 1; i < a.length - 1; i++) s += a[i - 1] * a[i + 1] - a[i];
  return s;
}
export function whileLoop(s: string): number {
  let i = 0;
  let n = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ') n++;
    i++;
  }
  return n;
}
export function parallels(a: Float64Array, b: Float64Array): number {
  if (a.length !== b.length) return -1;
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const x = b[i];
    s += a[i] * x;
  }
  return s;
}
export function last(xs: string[]): string {
  return xs.length > 0 ? xs[xs.length - 1] : '-';
}
export function rows(ps: P[]): number {
  let s = 0;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    s += p.x * p.y;
  }
  return s;
}

// ---- writes ----
/** typed array: inside, it writes; an integer ≥ length is ignored by JS (Hermes too); the rest is an error natively. */
export function put(n: i32, i: number, v: number): string {
  const a = new Float64Array(n);
  a[i] = v;
  a[i] += 1;
  a[i]++;
  return Array.from(a).join(',');
}
export function putI32(n: i32, i: i32, v: number): string {
  const a = new Int8Array(n);
  a[i] = v;
  a[i] *= 2;
  --a[i];
  return Array.from(a).join(',');
}
/** Array: inside, it writes; at length, it appends; beyond (holes) or with an index that is not an element, an error natively. */
export function putList(n: i32, i: number, v: number): string {
  const xs: number[] = [];
  for (let k = 0; k < n; k++) xs.push(k);
  xs[i] = v;
  return xs.join(',');
}
/** `+=` and `++` at length: undefined + v is NaN, and it is appended. */
export function sumList(n: i32, i: number, v: number): string {
  const xs: number[] = [];
  for (let k = 0; k < n; k++) xs.push(k);
  xs[i] += v;
  const before = xs[i]++;
  return `${xs.join(',')} ${before}`;
}
/** The value is read before storing (the same array). */
export function shift(n: i32, i: number): string {
  const a = new Float64Array(n);
  for (let k = 0; k < a.length; k++) a[k] = k + 1;
  a[i] = a[i + 1] * 2;
  return Array.from(a).join(',');
}
/** Writing to an element that does not exist: Hermes's TypeError, with the index in the message. */
export function putRow(m: number[][], i: number, j: number): string {
  try {
    m[i][j] = 5;
    return m.map((r) => r.join(',')).join(';');
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}
/** An output shorter than, equal to or longer than the input: nothing is written outside `out` (and without losing speed). */
export function smooths(n: i32, m: i32): string {
  const a = new Float64Array(n);
  const out = new Float64Array(m);
  for (let k = 0; k < a.length; k++) a[k] = k * k;
  for (let i = 1; i < a.length - 1; i++) out[i] = (a[i - 1] + a[i] + a[i + 1]) / 3;
  for (let i = 0; i < a.length; i++) out[i + 2] += 1;
  return Array.from(out).join(',');
}
/** Both sides of the comparison may be undefined (each one's type doesn't feed back into the other endlessly). */
export function compare(a: Float64Array, b: Float64Array, i: number, j: number): boolean {
  return a[i] < b[j];
}
/** `xs[p]!.push(v)` without a proven index: Hermes's TypeError. */
export function putIn(xs: number[][], p: number, v: number): string {
  try {
    xs[p]!.push(v);
    return xs.map((r) => r.join(',')).join(';');
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}
