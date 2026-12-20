// The store benchmark (README.md) written over Store and Table: the same items and operations as the hand-written
// class of store/hand.xtr.ts, the way an app would write them. A row keeps the price at load (`open`) and its change
// since then (`change`), so that the top by change is a comparator on one field, which the compiler runs as a top-n
// walk over the table.
import { Store, Table, type Row, type Rows } from 'xtrjs/store';

export type Item = { id: i32; name: string; price: f64; category: i32; open: f64; change: f64 };

export class Items extends Store {
  #items = new Table<Item>('id');
  #view: i32[] = [];

  /** Replaces the whole state (packed columns, as the hand-written class loads them). */
  load(ids: Int32Array, names: string, lens: Int32Array, prices: Float64Array, cats: Int32Array): void {
    this.#items.clear();
    this.#view = [];
    let k: i32 = 0;
    for (let i: i32 = 0; i < ids.length && i < lens.length && i < prices.length && i < cats.length; i++) {
      const e: i32 = (k + lens[i]) | 0;
      this.#items.set({ id: ids[i], name: names.slice(k, e), price: prices[i], category: cats[i], open: prices[i], change: 0 });
      k = e;
    }
  }

  add(id: i32, name: string, price: f64, category: i32): void {
    this.#items.set({ id, name, price, category, open: price, change: 0 });
  }

  remove(id: i32): boolean {
    return this.#items.remove(id);
  }

  setPrice(id: i32, price: f64): boolean {
    const open = this.#items.get(id)?.open;
    if (open === undefined) return false;
    return this.#items.patch(id, { price, change: (price - open) / open });
  }

  /** A market tick: the new prices of some items. */
  applyTick(ids: Int32Array, prices: Float64Array): void {
    for (let i: i32 = 0; i < ids.length && i < prices.length; i++) {
      const open = this.#items.get(ids[i])?.open;
      if (open !== undefined) this.#items.patch(ids[i], { price: prices[i], change: (prices[i] - open) / open });
    }
  }

  get size(): i32 {
    return this.#items.size;
  }

  item(id: i32): Row<Item> | undefined {
    return this.#items.get(id);
  }

  all(): Rows<Item> {
    return this.#items.rows();
  }

  /** The n items with the largest change since load; ties keep the load order. */
  top(n: i32): Rows<Item> {
    return this.#items.rows().sort((a, b) => b.change - a.change).slice(0, n);
  }

  /** Rows [offset, offset + count) in table order. */
  page(offset: i32, count: i32): Rows<Item> {
    return this.#items.rows().slice(offset, (offset + count) | 0);
  }

  /** Every item by price (then id) into the view: the number of rows. */
  sortByPrice(): i32 {
    this.#view = this.#items.rows().sort((a, b) => a.price - b.price || a.id - b.id).map((r) => r.id);
    return this.#view.length;
  }

  /** Every item in table order into the view: the number of rows. */
  viewAll(): i32 {
    this.#view = this.#items.rows().map((r) => r.id);
    return this.#view.length;
  }

  /** Rows [offset, offset + count) of the view. */
  viewPage(offset: i32, count: i32): Rows<Item> {
    return this.#items.pick(this.#view.slice(offset, (offset + count) | 0));
  }
}
