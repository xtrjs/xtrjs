import { Store, Table, type Row, type Rows } from 'xtrjs/store';

export type Coin = { id: i32; name: string; price: f64 };

/** Only reads the record: a row is passed to it by reference, not copied. */
function worth(c: Coin, n: f64): f64 {
  return c.price * n + c.id;
}

// What a first store writes besides the Market of the design: rows on the console, pruning a table with its own rows,
// pick over an Int32Array, rows passed to helpers that take the plain record, and rows destructured.
export class Portfolio extends Store {
  #coins = new Table<Coin>('id');

  add(id: i32, name: string, price: f64): void { this.#coins.set({ id, name, price }); }
  setPrice(id: i32, price: f64): boolean { return this.#coins.patch(id, { price }); }
  remove(id: i32): boolean { return this.#coins.remove(id); }
  clear(): void { this.#coins.clear(); }

  log(id: i32): void {
    const r = this.#coins.get(id);
    if (r !== undefined) console.log(r, r.price);
  }
  prune(min: f64): void { this.#coins.replaceAll(this.#coins.rows().filter((c) => c.price >= min)); }
  sortByPrice(): void { this.#coins.replaceAll(this.#coins.rows().sort((a, b) => a.price - b.price)); }
  keepFirst(n: i32): void {
    const rs = this.#coins.rows().slice(0, n);
    this.#coins.replaceAll(rs);
  }
  onlyThese(ids: Int32Array): void { this.#coins.replaceAll(this.#coins.pick(ids)); }
  picked(ids: Int32Array): Rows<Coin> { return this.#coins.pick(ids); }
  value(id: i32, n: f64): f64 {
    const r = this.#coins.get(id);
    return r ? worth(r, n) + this.#bonus(r) : -1;
  }
  #bonus(c: Coin): f64 { return c.price > 10 ? 1 : 0; }
  sum(): f64 {
    let s: f64 = 0;
    for (const { price, id } of this.#coins.rows()) s += price * id;
    return s;
  }
  label(id: i32): string {
    const r = this.#coins.get(id);
    if (!r) return '';
    const { name, price: p } = r;
    return name + '=' + p;
  }
  coin(id: i32): Row<Coin> | undefined { return this.#coins.get(id); }
  all(): Rows<Coin> { return this.#coins.rows(); }
}
