// Boundary copies on the device (eighth round, MODE=boundary8; the same functions as tests/fixtures/boundary.ts with an f8
// prefix): string parameters read only when native code needs their contents, typed arrays returned without a copy.

// ---- Strings ----

export function f8Pass(s: string): string {
  return s;
}

export function f8Length(s: string): i32 {
  return s.length;
}

export function f8Upper(s: string): string {
  return s.toUpperCase();
}

export function f8Pieces(s: string, sep: string): i32 {
  return s.split(sep).length;
}

export function f8Parts(s: string, sep: string): string[] {
  return s.split(sep);
}

export function f8First(s: string): f64 {
  return s.length === 0 ? -1 : s.charCodeAt(0);
}

export function f8Choose(a: string, b: string, which: boolean): string {
  return which ? a : b;
}

export function f8Concat(a: string, b: string): string {
  return a + b;
}

export function f8UpperIf(s: string, si: boolean): string {
  if (si) return s.toUpperCase();
  return s;
}

/** Reads the contents, then returns the parameter unchanged. */
export function f8CheckAndPass(s: string, prefix: string): string {
  if (s.startsWith(prefix)) return s;
  return prefix + s;
}

export type F8Label = { name: string; n: i32 };

export function f8Label(s: string, n: i32): F8Label {
  return { name: s, n };
}

export function f8List(a: string, b: string): string[] {
  return [a, b, a];
}

export function f8Optional(s: string, present: boolean): string | undefined {
  return present ? s : undefined;
}

export function f8Key(s: string, t: string): i32 {
  const m = new Map<string, i32>();
  m.set(s, 1);
  m.set(t, 2);
  return m.get(s) ?? 0;
}

/** A string parameter stored into a written-back array. */
export function f8Annotate(xs: string[], s: string): void {
  xs.push(s);
}

export function f8Equal(a: string, b: string): boolean {
  return a === b;
}

/** Strings kept by an instance outlive the call that received them. */
export class F8Keeper {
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
  lengths(): f64 {
    let n = 0;
    for (const s of this.#all) n += s.length;
    return n;
  }
}

export async function f8PassAsync(s: string): Promise<string> {
  return s;
}

export async function f8UpperAsync(s: string): Promise<string> {
  return s.toUpperCase();
}

// ---- Typed arrays ----

export function f8FillF64(n: i32): Float64Array {
  const r = new Float64Array(n);
  for (let i = 0; i < n; i++) r[i] = i * 0.5;
  return r;
}

export function f8FillI32(n: i32): Int32Array {
  const r = new Int32Array(n);
  for (let i = 0; i < n; i++) r[i] = i - 3;
  return r;
}

export function f8EmptyF64(): Float64Array {
  return new Float64Array(0);
}

export type F8Series = { xs: Float64Array; ks: Int32Array; name: string };

export function f8Series(n: i32): F8Series {
  const xs = new Float64Array(n);
  const ks = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = i * 0.25;
    ks[i] = n - i;
  }
  return { xs, ks, name: 'series' };
}

export function f8Sum(a: Float64Array): f64 {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

export async function f8FillAsync(n: i32): Promise<Float64Array> {
  return f8FillF64(n);
}
