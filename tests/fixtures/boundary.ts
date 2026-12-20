// Boundary copies, through the real bridge in Hermes (tests/boundary.test.ts): string parameters read only when native
// code needs their contents, and typed arrays returned to JavaScript without a copy.

// ---- Strings ----

export function pass(s: string): string {
  return s;
}

export function length(s: string): i32 {
  return s.length;
}

export function upper(s: string): string {
  return s.toUpperCase();
}

export function chunks(s: string, sep: string): i32 {
  return s.split(sep).length;
}

export function parts(s: string, sep: string): string[] {
  return s.split(sep);
}

export function first(s: string): f64 {
  return s.length === 0 ? -1 : s.charCodeAt(0);
}

export function pick(a: string, b: string, which: boolean): string {
  return which ? a : b;
}

export function concatenate(a: string, b: string): string {
  return a + b;
}

export function upperIf(s: string, si: boolean): string {
  if (si) return s.toUpperCase();
  return s;
}

/** Reads the contents, then returns the parameter unchanged. */
export function verifyAndPass(s: string, prefix: string): string {
  if (s.startsWith(prefix)) return s;
  return prefix + s;
}

export type Label = { name: string; n: i32 };

export function label(s: string, n: i32): Label {
  return { name: s, n };
}

export function list(a: string, b: string): string[] {
  return [a, b, a];
}

export function optional(s: string, present: boolean): string | undefined {
  return present ? s : undefined;
}

export function key(s: string, t: string): i32 {
  const m = new Map<string, i32>();
  m.set(s, 1);
  m.set(t, 2);
  return m.get(s) ?? 0;
}

/** A string parameter stored into a written-back array. */
export function annotate(xs: string[], s: string): void {
  xs.push(s);
}

export function equal(a: string, b: string): boolean {
  return a === b;
}

/** Strings kept by an instance outlive the call that received them. */
// Calls that throw after receiving a string by reference.
export function throwsWith(s: string, n: i32): string {
  const g = new Keeper(s);
  g.put(s);
  if (n > 0) throw new RangeError(s);
  return g.value;
}

export function throwsAfterRead(s: string, n: i32): string {
  const t = s.toUpperCase();
  if (n > 0) throw new Error(t + s);
  return t;
}

export function fails(s: string, i: i32): i32 {
  const m = new Map<i32, string>();
  m.set(0, s);
  return m.get(i)!.length;
}

export function outside(s: string, i: i32): string {
  const xs = [s, s + '!'];
  return xs[i] + s;
}

export class Keeper {
  #s: string;
  #all: string[] = [];
  constructor(s: string) {
    this.#s = s;
  }
  put(s: string): void {
    this.#s = s;
    this.#all.push(s);
  }
  putUpper(s: string): void {
    this.#s = s.toUpperCase();
  }
  get value(): string {
    return this.#s;
  }
  all(sep: string): string {
    return this.#all.join(sep);
  }
  // Keeps the string (unread) and throws: the instance outlives the call, so the string is copied before it returns.
  putAndThrow(s: string): void {
    this.#s = s;
    this.#all.push(s);
    throw new Error('kept ' + s.length);
  }
  lengths(): f64 {
    let n = 0;
    for (const s of this.#all) n += s.length;
    return n;
  }
}

export async function passAsync(s: string): Promise<string> {
  return s;
}

export async function upperAsync(s: string): Promise<string> {
  return s.toUpperCase();
}

// ---- Typed arrays ----

export function fillF64(n: i32): Float64Array {
  const r = new Float64Array(n);
  for (let i = 0; i < n; i++) r[i] = i * 0.5;
  return r;
}

export function fillI32(n: i32): Int32Array {
  const r = new Int32Array(n);
  for (let i = 0; i < n; i++) r[i] = i - 3;
  return r;
}

export function emptyF64(): Float64Array {
  return new Float64Array(0);
}

export type Series = { xs: Float64Array; ks: Int32Array; name: string };

export function series(n: i32): Series {
  const xs = new Float64Array(n);
  const ks = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = i * 0.25;
    ks[i] = n - i;
  }
  return { xs, ks, name: 'series' };
}

export function sum(a: Float64Array): f64 {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

export async function fillAsync(n: i32): Promise<Float64Array> {
  return fillF64(n);
}
