// Recursive kernels for benchmarks/recursion/bench.ts: what the stack check at the entry of a recursive function costs.

export function fib(n: f64): f64 {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}

function isEven(n: i32): boolean {
  return n === 0 ? true : isOdd((n - 1) | 0);
}

function isOdd(n: i32): boolean {
  return n === 0 ? false : isEven((n - 1) | 0);
}

/** Mutual recursion, `n` deep, `times` times. */
export function parity(n: i32, times: i32): f64 {
  let s: f64 = 0;
  for (let k = 0; k < times; k++) s += isEven((n + (k & 1)) | 0) ? 1 : 0;
  return s;
}

class Node {
  v: f64;
  left: Node | null = null;
  right: Node | null = null;
  constructor(v: f64) {
    this.v = v;
  }
  sum(): f64 {
    const a = this.left;
    const b = this.right;
    return this.v + (a === null ? 0 : a.sum()) + (b === null ? 0 : b.sum());
  }
}

function tree(d: i32, v: f64): Node {
  const n = new Node(v);
  if (d > 0) {
    n.left = tree((d - 1) | 0, v * 2);
    n.right = tree((d - 1) | 0, v * 2 + 1);
  }
  return n;
}

/** A tree of instances `d` levels deep, walked by a recursive method `times` times. */
export function treeSum(d: i32, times: i32): f64 {
  const t = tree(d, 1);
  let s: f64 = 0;
  for (let k = 0; k < times; k++) s += t.sum();
  return s;
}

/** A recursive walk over an implicit binary tree in a typed array (heap order). */
function sumHeap(a: Float64Array, i: i32): f64 {
  if (i >= a.length) return 0;
  return a[i] + sumHeap(a, (2 * i + 1) | 0) + sumHeap(a, (2 * i + 2) | 0);
}

export function heap(a: Float64Array, times: i32): f64 {
  let s: f64 = 0;
  // The write keeps LLVM from computing the walk once for all the rounds (it has no side effects).
  for (let k = 0; k < times; k++) {
    a[0] = f64(k);
    s += sumHeap(a, 0);
  }
  return s;
}

/** Recursive quicksort of a typed array, in place. */
function qs(a: Float64Array, lo: i32, hi: i32): void {
  if (lo >= hi) return;
  const p = a[(lo + ((hi - lo) >> 1)) | 0];
  let i = lo;
  let j = hi;
  while (i <= j) {
    while (a[i] < p) i++;
    while (a[j] > p) j--;
    if (i <= j) {
      const t = a[i];
      a[i] = a[j];
      a[j] = t;
      i++;
      j--;
    }
  }
  qs(a, lo, j);
  qs(a, i, hi);
}

export function sorts(a: Float64Array): f64 {
  qs(a, 0, (a.length - 1) | 0);
  return a[0] + a[a.length - 1];
}

function twice(x: f64): f64 {
  return x * 2;
}

function applyRec(g: (k: f64) => f64, k: f64): f64 {
  return g(k);
}

function recByValue(k: f64): f64 {
  return k <= 0 ? 0 : 1 + applyRec(recByValue, k - 1);
}

function callN(f: (x: f64) => f64, n: i32): f64 {
  let s: f64 = 0;
  for (let k = 0; k < n; k++) s += f(k);
  return s;
}

/**
 * Calls of a function value of a type that a recursive function also has (`recByValue`): natively each call catches
 * the stack error so that a `catch` sees it (recursion.ts). The function called here is not recursive.
 */
export function values(n: i32): f64 {
  return callN(twice, n) + (n < 0 ? callN(recByValue, 1) : 0);
}
