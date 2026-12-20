// Errors thrown by native code carry the XTR frames (function, file:line:col) in their `stack`
// (tests/stack.test.ts, through the real bridge in Hermes). Line numbers matter: the test expects them.

function checkRadius(r: f64): void {
  if (r < 0) throw new RangeError('radius must be positive');
}

export function areaOf(r: f64): f64 {
  checkRadius(r);
  return Math.PI * r * r;
}

export function sumAll(xs: f64[]): f64 {
  return xs.reduce((a, b) => a + b);
}

export class InvalidStop extends Error {
  stop: string;
  constructor(stop: string) {
    super(`unknown stop "${stop}"`);
    this.name = 'InvalidStop';
    this.stop = stop;
  }
}

export function stopIndex(name: string): i32 {
  if (name.length === 0) throw new InvalidStop(name);
  return name.length;
}

export function rethrows(r: f64): f64 {
  try {
    return areaOf(r);
  } catch (e) {
    throw e;
  }
}

export function recovers(r: f64): f64 {
  try {
    return areaOf(r);
  } catch (e) {
    return -1;
  }
}

export class Counter {
  #n: f64 = 0;
  add(k: f64): f64 {
    if (k > 10) throw new Error('too much');
    this.#n += k;
    return this.#n;
  }
}

function first<T>(xs: T[]): T {
  if (xs.length === 0) throw new TypeError('empty list');
  return xs[0]!;
}

export function firstName(xs: string[]): string {
  return first(xs);
}

export function digits(x: f64, d: i32): string {
  return x.toFixed(d);
}

export function deep(n: f64): f64 {
  if (n <= 0) throw new Error('bottom');
  return deep(n - 1) + 1;
}

export async function areaLater(r: f64): Promise<f64> {
  return areaOf(r);
}

// A long loop: tests/c/crash_test.c stops it with a signal, as a native crash would (deep() no longer overflows the stack).
function down(n: f64): f64 {
  if (n <= 0) return 0;
  return down(n - 1) + Math.sqrt(n);
}

export function spin(n: f64): f64 {
  let s = 0;
  for (let i = 0; i < n; i++) s = s + down(100);
  return s;
}
