// The store of tests/store-react-compiler.test.ts: a table of items, a scalar field and a derived total, saved by persist.
import { Store, Table, type Row, type Rows } from 'xtrjs/store';

export type Item = { id: i32; name: string; price: f64 };

export class Shop extends Store {
  #items = new Table<Item>('id');
  #title: string = 'shop';
  #next: i32 = 0;

  add(name: string, price: f64): void {
    this.#next++;
    this.#items.set({ id: this.#next, name, price });
  }
  setPrice(id: i32, price: f64): boolean { return this.#items.patch(id, { price }); }
  remove(id: i32): boolean { return this.#items.remove(id); }
  rename(title: string): void { this.#title = title; }

  get title(): string { return this.#title; }
  get count(): i32 { return this.#items.size; }
  item(id: i32): Row<Item> | undefined { return this.#items.get(id); }
  top(n: i32): Rows<Item> { return this.#items.rows().sort((a, b) => b.price - a.price).slice(0, n); }
  total(): f64 {
    let s: f64 = 0;
    for (const r of this.#items.rows()) s += r.price;
    return s;
  }
}
