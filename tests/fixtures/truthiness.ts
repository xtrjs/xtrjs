// JavaScript truthiness (ToBoolean) on numbers, strings and optionals, and `||`/`&&` that return the value of an
// operand. See tests/truthiness.test.ts.

export function ifNumber(x: number): number {
  return x ? 1 : 0;
}

export function ifInteger(x: i32): number {
  if (x) return 1;
  return 0;
}

export function notString(s: string): boolean {
  return !s;
}

export function whileLoop(xs: Int32Array): number {
  let i = 0;
  let s = 0;
  while (xs[i]) {
    s += xs[i];
    i++;
  }
  return s;
}

export function orNumber(a: number, b: number): number {
  return a || b;
}

export function andNumber(a: number, b: number): number {
  return a && b;
}

export function orString(a: string, b: string): string {
  return a || b;
}

export function andString(a: string, b: string): string {
  return a && b;
}

export function orOptional(a: number | undefined, d: number): number {
  return a || d;
}

export function orOptionalString(a: string | null, d: string): string {
  return a || d;
}

export function ifOptional(a: number | undefined): number {
  return a ? 1 : 0;
}

export function ifOptionalString(a: string | undefined): number {
  if (!a) return 0;
  return a.length;
}

export function andOptional(a: number | undefined, b: number): number | undefined {
  return a && b;
}

export function count(ws: string[]): number {
  const m = new Map<string, number>();
  for (const w of ws) m.set(w, (m.get(w) || 0) + 1);
  let r = 0;
  for (const w of ws) r = r * 10 + (m.get(w) || 0);
  return r;
}

export function countI32(ws: string[]): number {
  const m = new Map<string, i32>();
  for (const w of ws) m.set(w, ((m.get(w) || 0) + 1) | 0);
  return m.get('a') || -1;
}

// The right-hand side is only evaluated when JS evaluates it.
export function shortFmt(a: number, xs: Float64Array): number {
  let calls = 0;
  const r = a || (xs[calls++] ?? NaN);
  const q = a && (xs[calls++] ?? NaN);
  return r * 100 + q * 10 + calls;
}

export function conditions(a: number, s: string, o: number | undefined): number {
  let r = 0;
  if (a && s) r += 1;
  if (a || o) r += 2;
  if (!o && !a) r += 4;
  for (let k = 0; s && k < 1; k++) r += 8;
  return r;
}

// TypeScript gives boolean (the truthy values of `s && …` are only `true`): the boolean form.
export function length(s: string | undefined): boolean {
  const c = (s && s.length > 1) || false;
  return c;
}

// A present object (here an array, even if empty) is always truthy.
export function present(xs: number[] | undefined): number {
  if (!xs) return -1;
  return xs.length;
}
