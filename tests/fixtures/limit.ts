// tests/limit-strings.test.ts, through the real bridge: a string length limit error reaches
// JavaScript like Hermes's (class and message), also from a function that only fails because of the limit (it does not
// return Result: it propagates with tsn_limit) and from a function used as a value; a try in the caller sees it, and
// parameters that change are written back.

export function twice(h: string): string {
  return h + h;
}

function apply(f: (s: string) => string, x: string): string {
  return f(x);
}

export function twiceByValue(h: string): string {
  return apply((s: string): string => s + s, h);
}

export function pad(n: i32): string {
  return 'a'.padStart(n, 'b');
}

export function padCaught(n: i32): string {
  try {
    return 'a'.padStart(n, 'b');
  } catch (e) {
    return e instanceof RangeError ? 'caught' : 'other';
  }
}

export function repeated(n: i32): i32 {
  return 'a'.repeat(n).length;
}

// A try around a function without Result: the catch sees the error propagating from it, as in JavaScript.
export function twiceCaught(h: string): string {
  try {
    return twice(h);
  } catch (e) {
    return e instanceof RangeError ? `caught ${e.message}` : 'other';
  }
}

// Parameters that change are written back in JavaScript also when the error propagates without Result.
export function pushThenTwice(xs: number[], h: string): string {
  xs.push(1);
  return twice(h);
}

export function pushThenTwiceFinally(xs: number[], h: string): string {
  try {
    xs.push(1);
    return twice(h);
  } finally {
    xs.push(2);
  }
}
