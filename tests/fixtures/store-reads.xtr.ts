// Stores whose reads must notify nobody (tests/store-bridge.test.ts, tests/store-react.test.ts): a getter that sums the
// records of a list, a member whose reads stay in doubt (the list goes to a function of the module), and what a selector
// may call: an exported function that surely writes the store, one that does through another, and members and
// functions whose writes the compiler cannot be sure of.
import { Store } from 'xtrjs/store';

export type Item = { id: i32; price: f64 };

function lowest(xs: Item[]): f64 {
  let m: f64 = Infinity;
  for (const x of xs) if (x.price < m) m = x.price;
  return m;
}

export class Shop extends Store {
  #items: Item[] = [];
  add(id: i32, price: f64): void { this.#items.push({ id, price }); }
  items(): Item[] { return this.#items.map((r) => ({ id: r.id, price: r.price })); }
  get total(): f64 { let s: f64 = 0; for (const r of this.#items) s += r.price; return s; }
  get cheapest(): f64 { return lowest(this.#items); }
}

export class Counter extends Store {
  #n: i32 = 0;
  inc(): void { this.#n++; }
  get n(): i32 { return this.#n; }
  later(): i32 {
    const f = (): void => { this.inc(); };
    const g = f;
    g();
    return this.#n;
  }
}

export function bump(c: Counter): i32 { c.inc(); return c.n; }
export function twice(c: Counter): i32 { bump(c); return bump(c); }
export function viaLater(c: Counter): i32 { return c.later(); }
