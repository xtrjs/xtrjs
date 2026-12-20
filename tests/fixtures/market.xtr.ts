import { Store, Table, type Row, type Rows } from 'xtrjs/store';

export type Coin = { id: i32; name: string; price: f64 };

/** A comparator that can throw: a row with a negative price cannot be ranked. */
function byPrice(a: Row<Coin>, b: Row<Coin>): f64 {
  if (a.price < 0 || b.price < 0) throw new RangeError('negative price');
  return a.price - b.price;
}

// The Market of the store design (section 3), with remove, clear, pick, loops over the rows and a Rows kept across
// changes (keep).
export class Market extends Store {
  #coins = new Table<Coin>('id');
  #onlyCheap = false;

  load(json: string): void { this.#coins.replaceAll(JSON.parse(json) as Coin[]); }
  add(id: i32, name: string, price: f64): void { this.#coins.set({ id, name, price }); }
  setPrice(id: i32, price: f64): boolean { return this.#coins.patch(id, { price }); }
  bump(id: i32): boolean { return this.#coins.patch(id, { price: this.#coins.get(id)!.price + 1, name: this.#coins.get(id)!.name + '+' }); }
  applyTick(ids: Int32Array, prices: Float64Array): void {
    for (let i: i32 = 0; i < ids.length && i < prices.length; i++) this.#coins.patch(ids[i], { price: prices[i] });
  }
  remove(id: i32): boolean { return this.#coins.remove(id); }
  clear(): void { this.#coins.clear(); }
  toggleCheap(): void { this.#onlyCheap = !this.#onlyCheap; }
  halveAll(): void { for (const c of this.#coins.rows()) this.#coins.patch(c.id, { price: c.price / 2 }); }
  dropCheap(): i32 {
    let n: i32 = 0;
    for (const c of this.#coins.rows()) {
      if (c.price < 10) { this.#coins.remove(c.id); n++; }
    }
    return n;
  }

  get size(): i32 { return this.#coins.size; }
  has(id: i32): boolean { return this.#coins.has(id); }
  coin(id: i32): Row<Coin> | undefined { return this.#coins.get(id); }
  plain(id: i32): Coin | undefined { return this.#coins.get(id); }
  some(ids: i32[]): Rows<Coin> { return this.#coins.pick(ids); }
  all(): Rows<Coin> { return this.#coins.rows(); }
  top(n: i32): Rows<Coin> {
    return this.#coins.rows()
      .filter((c) => !this.#onlyCheap || c.price < 10)
      .sort((a, b) => b.price - a.price)
      .slice(0, n);
  }
  ranked(n: i32): Rows<Coin> { return this.#coins.rows().sort(byPrice).slice(0, n); }
  total(): f64 {
    let s: f64 = 0;
    for (const c of this.#coins.rows()) s += c.price;
    return s;
  }
  names(): string[] { return this.#coins.rows().map((c) => c.name); }
  cheapest(): f64 {
    const rs = this.#coins.rows();
    return rs.length === 0 ? -1 : rs.reduce((m: f64, c) => (c.price < m ? c.price : m), rs[0].price);
  }
  // What was read before the changes stays as it was read.
  keep(): Rows<Coin> {
    const before = this.#coins.rows();
    const one = this.#coins.get(1);
    this.#coins.patch(1, { price: 99 });
    this.#coins.remove(2);
    this.#coins.clear();
    return one ? before.filter((r) => r.id !== one.id || r.price === one.price) : before;
  }
}

/** An exported function that declares the plain record and returns a row: JavaScript gets a new, unfrozen copy. */
export function coinOf(m: Market, id: i32): Coin | undefined {
  return m.coin(id);
}
