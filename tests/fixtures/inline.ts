// Single-`return`-statement helpers that can throw (tests/inline.test.ts): `at` and `#pos` get
// `#[inline(always)]` in Rust; `sum` (two statements) and `twice` (does not throw) do not.

function at(v: Float64Array, i: i32): f64 {
  return v[i]! + 1;
}

function sum(v: Float64Array, i: i32): f64 {
  const x = v[i]!;
  return x + 1;
}

function twice(x: f64): f64 {
  return x * 2;
}

export class Table {
  #v: Float64Array;
  #at: i32[];
  constructor(n: i32) {
    this.#v = new Float64Array(n);
    for (let i: i32 = 0; i < n; i++) this.#v[i] = f64(i) * 10;
    this.#at = [0, 1, 2];
  }
  #pos(k: i32, d: i32): f64 {
    return this.#v[(this.#at[k]! + d) | 0]!;
  }
  read(k: i32, d: i32): f64 {
    return this.#pos(k, d) + at(this.#v, d) + sum(this.#v, d) + twice(1);
  }
}

export function test(k: i32, d: i32): string {
  try {
    const t = new Table(4);
    return String(t.read(k, d));
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}
