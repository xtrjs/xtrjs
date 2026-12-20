// Deep recursion (tests/recursion.test.ts): natively a recursive function checks the stack when it is entered and throws
// JavaScript's `RangeError: Maximum call stack size exceeded` instead of overflowing the native stack.

export function deep(n: f64): f64 {
  return n <= 0 ? 0 : 1 + deep(n - 1);
}

export function safe(n: f64): f64 {
  try {
    return deep(n);
  } catch (e) {
    if (e instanceof RangeError) return -1;
    throw e;
  }
}

export function message(n: f64): string {
  try {
    return String(deep(n));
  } catch (e) {
    return (e as Error).name + ': ' + (e as Error).message;
  }
}

// After the error the stack is usable again: the same call with a small depth works.
export function after(n: f64): f64 {
  const a = safe(n);
  return a + deep(10);
}

// Not tail calls (the sum after each one): in release LLVM turns tail-recursive functions into loops, which then use no
// stack at all and go as deep as they like natively.
function isEven(n: f64): f64 {
  return n === 0 ? 0 : 1 + isOdd(n - 1);
}

function isOdd(n: f64): f64 {
  return n === 0 ? 0 : 1 + isEven(n - 1);
}

export function parity(n: f64): f64 {
  return isEven(n) % 2 === 0 ? 1 : 0;
}

class Node {
  v: f64;
  sig: Node | null = null;
  constructor(v: f64) {
    this.v = v;
  }
  sum(): f64 {
    const s = this.sig;
    return this.v + (s === null ? 0 : s.sum());
  }
}

/** A list of `n` nodes built in a loop, summed by a recursive method. */
export function list(n: f64): f64 {
  let cab = new Node(0);
  for (let i = 1; i < n; i++) {
    const x = new Node(i);
    x.sig = cab;
    cab = x;
  }
  return cab.sum();
}

/** The same list, summed in a loop: no recursion in the code, only in what frees it. */
export function iteratedList(n: f64): f64 {
  let cab = new Node(0);
  for (let i = 1; i < n; i++) {
    const x = new Node(i);
    x.sig = cab;
    cab = x;
  }
  let s: f64 = 0;
  let p: Node | null = cab;
  while (p !== null) {
    s += p.v;
    p = p.sig;
  }
  return s;
}

export function local(n: f64): f64 {
  const f = (k: f64): f64 => (k <= 0 ? 0 : 1 + f(k - 1));
  return f(n);
}

function apply(g: (k: f64) => f64, k: f64): f64 {
  return g(k);
}

function byValue(k: f64): f64 {
  return k <= 0 ? 0 : 1 + apply(byValue, k - 1);
}

/** Recursion through a function value. */
export function value(n: f64): f64 {
  return byValue(n);
}

function catchValue(f: (x: f64) => f64, n: f64): f64 {
  try {
    return f(n);
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
}

/** A `try` around the call of a function value whose recursion runs out of stack: it catches the RangeError, as in JS. */
export function caughtValue(n: f64): f64 {
  return catchValue(byValue, n);
}

/** The same through a callback of `map`. */
export function valueInMap(n: f64): f64 {
  const g: (k: f64) => f64 = byValue;
  try {
    return [n].map(g).reduce((s, x) => s + x, 0);
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
}

export async function deepAsync(n: f64): Promise<f64> {
  return deep(n);
}

export function fib(n: f64): f64 {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}

/** Not recursive: no stack check. */
export function flat(n: f64): f64 {
  return n * 2 + 1;
}

/** A chain of `n` function values, each keeping the one before (never called): freeing it must not recurse. */
export function functionChain(n: f64): f64 {
  let f: () => f64 = () => 0;
  for (let i = 0; i < n; i++) {
    const g = f;
    f = () => g() + 1;
  }
  return n;
}

class ChainLink {
  cb: (() => f64) | undefined = undefined;
  v: f64 = 0;
}

/** Instances linked through function-valued fields. */
export function stringFields(n: f64): f64 {
  let h = new ChainLink();
  for (let i = 0; i < n; i++) {
    const p = h;
    const u = new ChainLink();
    u.v = i;
    u.cb = () => p.v;
    h = u;
  }
  return h.v;
}

/**
 * A `try` inside the recursion: JavaScript catches the RangeError in the deepest frame, which returns normally. The
 * result depends on the depth (so it differs between engines); it is a number on both sides. It calls `deep`, which
 * has no Result natively, from inside the `try` (the two modes of recursion.ts).
 */
export function deepWithTry(n: f64): f64 {
  if (n <= 0) return 0;
  try {
    return 1 + deepWithTry(n - 1) + deep(0);
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
}
