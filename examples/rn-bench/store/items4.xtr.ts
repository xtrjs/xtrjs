// The four-field store of the persistence benchmark (store/persist.ts): the rows the budgets of section 9 of the store
// design and the format spike were set for, `makeItems(n, 0, 42)` of model.ts as they are. items.xtr.ts has six fields.
import { Store, Table, type Rows } from 'xtrjs/store';

export type Item4 = { id: i32; name: string; price: f64; category: i32 };

export class Items4 extends Store {
  #items = new Table<Item4>('id');

  /** Replaces the whole state (packed columns). */
  load(ids: Int32Array, names: string, lens: Int32Array, prices: Float64Array, cats: Int32Array): void {
    this.#items.clear();
    let k: i32 = 0;
    for (let i: i32 = 0; i < ids.length && i < lens.length && i < prices.length && i < cats.length; i++) {
      const e: i32 = (k + lens[i]) | 0;
      this.#items.set({ id: ids[i], name: names.slice(k, e), price: prices[i], category: cats[i] });
      k = e;
    }
  }

  setPrice(id: i32, price: f64): boolean {
    return this.#items.patch(id, { price });
  }

  get size(): i32 {
    return this.#items.size;
  }

  /** Rows [offset, offset + count) in table order. */
  page(offset: i32, count: i32): Rows<Item4> {
    return this.#items.rows().slice(offset, (offset + count) | 0);
  }
}
