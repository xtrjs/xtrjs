// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/truthiness.ts with exports prefixed v6.
// JavaScript truthiness (ToBoolean) on numbers, strings and optionals, and `||`/`&&` returning the value of an
// operand. See tests/truthiness.test.ts.

export function v6IfNumber(x: number): number {
  return x ? 1 : 0;
}

export function v6IfInteger(x: i32): number {
  if (x) return 1;
  return 0;
}

export function v6NotString(s: string): boolean {
  return !s;
}

export function v6While(xs: Int32Array): number {
  let i = 0;
  let s = 0;
  while (xs[i]) {
    s += xs[i];
    i++;
  }
  return s;
}

export function v6OrNumber(a: number, b: number): number {
  return a || b;
}

export function v6AndNumber(a: number, b: number): number {
  return a && b;
}

export function v6OrString(a: string, b: string): string {
  return a || b;
}

export function v6AndString(a: string, b: string): string {
  return a && b;
}

export function v6OrOptional(a: number | undefined, d: number): number {
  return a || d;
}

export function v6OrOptionalString(a: string | null, d: string): string {
  return a || d;
}

export function v6IfOptional(a: number | undefined): number {
  return a ? 1 : 0;
}

export function v6IfOptionalString(a: string | undefined): number {
  if (!a) return 0;
  return a.length;
}

export function v6AndOptional(a: number | undefined, b: number): number | undefined {
  return a && b;
}

export function v6Count(ws: string[]): number {
  const m = new Map<string, number>();
  for (const w of ws) m.set(w, (m.get(w) || 0) + 1);
  let r = 0;
  for (const w of ws) r = r * 10 + (m.get(w) || 0);
  return r;
}

export function v6CountI32(ws: string[]): number {
  const m = new Map<string, i32>();
  for (const w of ws) m.set(w, ((m.get(w) || 0) + 1) | 0);
  return m.get('a') || -1;
}

// The right side is evaluated only when JS evaluates it.
export function v6Short(a: number, xs: Float64Array): number {
  let calls = 0;
  const r = a || (xs[calls++] ?? NaN);
  const q = a && (xs[calls++] ?? NaN);
  return r * 100 + q * 10 + calls;
}

export function v6Conditions(a: number, s: string, o: number | undefined): number {
  let r = 0;
  if (a && s) r += 1;
  if (a || o) r += 2;
  if (!o && !a) r += 4;
  for (let k = 0; s && k < 1; k++) r += 8;
  return r;
}

// TypeScript gives boolean (the truthy values of `s && …` are only `true`): the boolean form.
export function v6Long(s: string | undefined): boolean {
  const c = (s && s.length > 1) || false;
  return c;
}

// A present object (here an array, even an empty one) is always truthy.
export function v6Any(xs: number[] | undefined): number {
  if (!xs) return -1;
  return xs.length;
}
