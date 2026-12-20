// `x!` with no value and destructuring past the end (tests/assertions.test.ts): never a panic. Where Hermes throws
// (the value is used right away as an object), its TypeError; everywhere else an XTR TypeError with the expression and
// the line (JS would carry on with undefined: a documented difference), which can be caught.
type P = { x: number; y: number };

export function element(xs: number[], i: number): string {
  try {
    const v = xs[i]!;
    return `${v * 2}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function typed(a: Float64Array, i: number): string {
  try {
    return `${a[i]! + 1}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function letter(s: string, i: number): string {
  try {
    return s[i]!.toUpperCase();
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function field(ps: P[], i: number): string {
  try {
    return `${ps[i]!.x}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function row(m: number[][], i: number, j: number): string {
  try {
    return `${m[i]!.length + (m[i]![j] ?? -1)}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function map(n: number): string {
  const m = new Map<number, number>([[1, 10]]);
  try {
    const v = m.get(n)!;
    return `${v + 1}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function atPosition(xs: number[], i: i32): string {
  try {
    const v = xs.at(i)!;
    return `${v}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function search(xs: number[], x: number): string {
  try {
    const v = xs.find((y) => y > x)!;
    return `${v}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

/** No `catch`: the function throws (the bridge turns it into a JS exception). */
export function noCatch(xs: number[], i: number): number {
  return xs[i]! * 2;
}

/** A proven loop: the `!` adds no check. */
export function sum(xs: Float64Array): number {
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i]!;
  return s;
}

export function destructure(xs: number[]): string {
  try {
    const [a, b] = xs;
    return `${a + b}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

/** With a type that admits undefined, the exact JS result. */
export function destructureOptional(xs: (number | undefined)[]): string {
  const [a, b] = xs;
  return `${a ?? -1} ${b ?? -1}`;
}
