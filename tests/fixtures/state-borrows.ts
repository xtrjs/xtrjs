// State across calls with typed arrays as fields and borrows (`const row = this.#table[i]`) in the methods of an
// exported class: the indices are built once in the constructor and the methods read and change them.

type Row = { id: i32; weight: f64 };

export class Mesh {
  #xs: Float64Array;
  #ys: Float64Array;
  #table: Row[];

  constructor(n: i32) {
    this.#xs = new Float64Array(n);
    this.#ys = new Float64Array(n);
    this.#table = [];
    for (let i: i32 = 0; i < n; i++) {
      this.#xs[i] = f64(i) * 1.5;
      this.#ys[i] = f64(i) * f64(i);
      this.#table.push({ id: i, weight: f64(i) * 0.5 });
    }
  }

  get size(): i32 {
    return this.#xs.length;
  }

  product(): f64 {
    let s = 0;
    for (let i: i32 = 0; i < this.#xs.length; i++) s += this.#xs[i] * this.#ys[i];
    return s;
  }

  weightOf(i: i32): f64 {
    if (i < 0 || i >= this.#table.length) throw new RangeError(`no row ${i}`);
    const row = this.#table[i];
    return row.weight + f64(row.id);
  }

  raise(i: i32, d: f64): f64 {
    if (i < 0 || i >= this.#table.length) throw new RangeError(`no row ${i}`);
    const row = this.#table[i];
    row.weight += d;
    this.#ys[i] += d;
    return row.weight;
  }

  copyYs(out: Float64Array): void {
    out.set(this.#ys);
  }
}

export function total(m: Mesh): f64 {
  return m.product() + m.weightOf(0);
}
