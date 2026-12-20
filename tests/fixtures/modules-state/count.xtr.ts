// An exported class (a native object in Release) in a file that imports from another: its methods call the imports
// and a helper of its own with the same name as in the other files, and borrow from its fields.
import { twice, type Pair } from './base.xtr.ts';

type Row = { id: i32; weight: f64 };

function rad(x: f64): f64 {
  return x * 3;
}

export class Account {
  #total: f64 = 0;
  #rows: Row[] = [];
  #evens: Pair[] = [];

  sum(x: f64): f64 {
    this.#total += twice(x) + rad(x);
    this.#rows.push({ id: this.#rows.length, weight: x });
    this.#evens.push({ v: x, w: 0 });
    return this.#total;
  }

  /** One borrow that changes the object (`&mut`) and another that only reads. */
  mark(i: i32): f64 {
    if (i < 0 || i >= this.#rows.length || i >= this.#evens.length) throw new RangeError(`no row ${i}`);
    const f = this.#rows[i];
    f.weight = f.weight + 1;
    const p = this.#evens[i];
    const { v, w } = p;
    return f.weight + v + w;
  }

  get total(): f64 {
    return this.#total;
  }
}

/** A function of a module with classes, imported by another file. */
export function free(x: f64): f64 {
  return rad(x) + twice(1);
}

/** The class inside an exported function: the same in Node and in Rust. */
export function test(x: f64): f64 {
  const c = new Account();
  c.sum(x);
  c.sum(1);
  return c.mark(1) + c.mark(0) + c.total;
}
