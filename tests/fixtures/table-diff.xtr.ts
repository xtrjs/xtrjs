import { Store, Table, type Row, type Rows } from 'xtrjs/store';

// The stores of the random sequences of tests/table-diff.test.ts: every table operation, queries with comparators and
// filters that are consistent, tied, inconsistent, NaN-producing or throwing, actions that throw after writing, nested
// actions, rows held across changes, a table keyed by strings and optional fields.

export type Coin = { id: i32; name: string; price: f64; tag?: string; note: string | null };
export type Label = { key: string; n: i32; text?: string };

/** A comparator that throws: a row with a negative price cannot be ranked. */
function byPrice(a: Row<Coin>, b: Row<Coin>): f64 {
  if (a.price < 0 || b.price < 0) throw new RangeError('negative price ' + a.id + ' ' + b.id);
  return a.price - b.price;
}

/** A filter that throws on a NaN price. */
function cheap(c: Row<Coin>): boolean {
  if (Number.isNaN(c.price)) throw new TypeError('NaN price ' + c.id);
  return c.price < 10;
}

/** The ids and prices of some rows, as text. */
function show(rs: Rows<Coin>): string {
  let s = '';
  for (const r of rs) s += r.id + ':' + r.price + ':' + r.name + ';';
  return s;
}

export class Desk extends Store {
  #coins = new Table<Coin>('id');
  #labels = new Table<Label>('key');
  #onlyCheap = false;
  #count: i32 = 0;

  load(json: string): void { this.#coins.replaceAll(JSON.parse(json) as Coin[]); }
  add(id: i32, name: string, price: f64, tag: string | undefined, note: string | null): void {
    this.#coins.set({ id, name, price, tag, note });
  }
  addPlain(id: i32, name: string, price: f64): void { this.#coins.set({ id, name, price, tag: undefined, note: null }); }
  setPrice(id: i32, price: f64): boolean { return this.#coins.patch(id, { price }); }
  rename(id: i32, name: string): boolean { return this.#coins.patch(id, { name }); }
  retag(id: i32, tag: string, note: string | null): boolean { return this.#coins.patch(id, { tag, note }); }
  untag(id: i32): boolean { return this.#coins.patch(id, { tag: undefined }); }
  same(id: i32): boolean { return this.#coins.patch(id, {}); }
  /** Throws a TypeError when the id is not present (the `!` is wrong). */
  bump(id: i32): boolean { return this.#coins.patch(id, { price: this.#coins.get(id)!.price + 1, name: this.#coins.get(id)!.name + '+' }); }
  remove(id: i32): boolean { return this.#coins.remove(id); }
  clear(): void { this.#coins.clear(); }
  toggleCheap(): void { this.#onlyCheap = !this.#onlyCheap; }
  count(): void { this.#count++; }
  halveAll(): void { for (const c of this.#coins.rows()) this.#coins.patch(c.id, { price: c.price / 2 }); }
  dropCheap(): i32 {
    let n: i32 = 0;
    for (const c of this.#coins.rows()) {
      if (c.price < 10) { this.#coins.remove(c.id); n++; }
    }
    return n;
  }
  /** Writes, then throws. */
  failAfter(id: i32, price: f64): void {
    this.#coins.patch(id, { price });
    this.#onlyCheap = !this.#onlyCheap;
    throw new Error('failed after writing ' + id);
  }
  /** Throws before writing, when `id` is negative. */
  failBefore(id: i32): void {
    if (id < 0) throw new RangeError('negative id ' + id);
    this.#coins.remove(id);
  }
  /** An action that calls other actions. */
  nested(id: i32, price: f64): i32 {
    this.setPrice(id, price);
    this.addPlain((id + 1000) | 0, 'n' + id, price);
    this.remove((id + 2000) | 0);
    this.count();
    return this.#coins.size;
  }
  /** Inserts n rows from `base` and removes them again: holes, then compaction on a later insert. */
  churn(base: i32, n: i32): void {
    for (let i: i32 = 0; i < n; i++) this.addPlain((base + i) | 0, 'c' + i, i);
    for (let i: i32 = 0; i < n; i++) this.#coins.remove((base + i) | 0);
  }
  /** Removes every row with an id other than `keep`, then puts some back. */
  shuffle(keep: i32): void {
    for (const c of this.#coins.rows()) if (c.id !== keep) this.#coins.remove(c.id);
    for (let i: i32 = 0; i < 5; i++) this.addPlain((keep + i + 1) | 0, 's' + i, i * 3);
  }
  /** Rows held in variables while the table changes (`op`): what was read stays as it was read. */
  hold(op: i32, id: i32): string {
    const all = this.#coins.rows();
    const one = this.#coins.get(id);
    const picked = this.#coins.pick([id, id, (id + 1) | 0]);
    const before = show(all) + '|' + show(picked);
    if (op === 0) this.#coins.patch(id, { price: -7, name: 'held' });
    else if (op === 1) this.#coins.remove(id);
    else if (op === 2) this.#coins.clear();
    else if (op === 3) this.#coins.set({ id, name: 'reset', price: 3, tag: undefined, note: 'r' });
    else this.#coins.replaceAll([{ id: (id + 1) | 0, name: 'only', price: 1, tag: undefined, note: null }]);
    const after = show(all) + '|' + show(picked);
    return (before === after ? 'kept ' : 'changed ') + (one ? one.name + ':' + one.price : 'none') + ' ' + after + ' ' + this.#coins.size;
  }
  /** The rows read before `op`, returned after it. */
  holdRows(op: i32, id: i32): Rows<Coin> {
    const all = this.#coins.rows();
    if (op === 0) this.#coins.patch(id, { price: 1e9 });
    else if (op === 1) this.#coins.remove(id);
    else this.#coins.clear();
    return all;
  }
  /** replaceAll with the table's own rows (a snapshot), in reverse. */
  reverse(): void {
    const all = this.#coins.rows();
    const out: Coin[] = [];
    for (let i: i32 = all.length - 1; i >= 0; i--) {
      const r = all[i];
      out.push({ id: r.id, name: r.name, price: r.price, tag: r.tag, note: r.note });
    }
    this.#coins.replaceAll(out);
  }
  setLabel(key: string, n: i32, text: string | undefined): void { this.#labels.set({ key, n, text }); }
  relabel(key: string, n: i32): boolean { return this.#labels.patch(key, { n }); }
  unlabel(key: string): boolean { return this.#labels.remove(key); }

  get size(): i32 { return this.#coins.size; }
  get counted(): i32 { return this.#count; }
  get cheapOnly(): boolean { return this.#onlyCheap; }
  has(id: i32): boolean { return this.#coins.has(id); }
  coin(id: i32): Row<Coin> | undefined { return this.#coins.get(id); }
  plain(id: i32): Coin | undefined { return this.#coins.get(id); }
  some(ids: i32[]): Rows<Coin> { return this.#coins.pick(ids); }
  all(): Rows<Coin> { return this.#coins.rows(); }
  /** The fused top-n with a consistent comparator (a NaN price falls back to the full sort). */
  top(n: i32): Rows<Coin> {
    return this.#coins.rows()
      .filter((c) => !this.#onlyCheap || c.price < 10)
      .sort((a, b) => b.price - a.price)
      .slice(0, n);
  }
  /** By name (a consistent order on strings), then by price. */
  byName(n: i32): Rows<Coin> {
    return this.#coins.rows().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || a.price - b.price).slice(0, n);
  }
  /** Price down, then id up: `||` hides a NaN of the first term (sorted over keys; a key that is NaN or infinite, the full sort). */
  priceId(n: i32): Rows<Coin> { return this.#coins.rows().sort((a, b) => b.price - a.price || a.id - b.id).slice(0, n); }
  /** The whole table by price up, then id down: a sort over keys, without a slice. */
  priceIdAll(): Rows<Coin> { return this.#coins.rows().sort((a, b) => a.price - b.price || b.id - a.id); }
  /** Three terms, the name descending in the middle, after a filter. */
  three(n: i32): Rows<Coin> {
    return this.#coins.rows()
      .filter((c) => !this.#onlyCheap || c.price < 10)
      .sort((a, b) => a.price - b.price || (b.name < a.name ? -1 : b.name > a.name ? 1 : 0) || b.id - a.id)
      .slice(0, n);
  }
  /** Rows' own sort of a snapshot, over keys too. */
  allPriceId(): Rows<Coin> { return this.all().sort((a, b) => b.price - a.price || a.id - b.id); }
  /** Ties: the tens of the price. */
  tens(n: i32): Rows<Coin> { return this.#coins.rows().sort((a, b) => Math.floor(a.price / 10) - Math.floor(b.price / 10)).slice(0, n); }
  /** An inconsistent comparator. */
  odd(n: i32): Rows<Coin> { return this.#coins.rows().sort((a, b) => ((a.id + b.id) % 3) - 1).slice(0, n); }
  /** A comparator that throws on a negative price. */
  ranked(n: i32): Rows<Coin> { return this.#coins.rows().sort(byPrice).slice(0, n); }
  /** A filter that throws on a NaN price. */
  cheap(): Rows<Coin> { return this.#coins.rows().filter(cheap); }
  /** A filter and a sort over a snapshot (not fused). */
  window(s: i32, e: i32): Rows<Coin> { return this.#coins.rows().slice(s, e); }
  sortedAll(): Rows<Coin> { return this.all().sort((a, b) => a.price - b.price); }
  total(): f64 {
    let s: f64 = 0;
    for (const c of this.#coins.rows()) s += c.price;
    return s;
  }
  names(): string[] { return this.#coins.rows().map((c) => c.name); }
  tags(): string {
    let s = '';
    for (const c of this.#coins.rows()) s += (c.tag === undefined ? '-' : c.tag) + '/' + (c.note === null ? 'null' : c.note) + ',';
    return s;
  }
  cheapest(): f64 {
    const rs = this.#coins.rows();
    return rs.length === 0 ? -1 : rs.reduce((m: f64, c) => (c.price < m ? c.price : m), rs[0].price);
  }
  labels(): Rows<Label> { return this.#labels.rows(); }
  label(key: string): Row<Label> | undefined { return this.#labels.get(key); }
  pickLabels(keys: string[]): Rows<Label> { return this.#labels.pick(keys); }
  get labelCount(): i32 { return this.#labels.size; }
}

/** An exported function that takes the store: one action that reads and writes everything. */
export function moveAll(d: Desk, by: f64): i32 {
  let n: i32 = 0;
  for (const c of d.all()) {
    d.setPrice(c.id, c.price + by);
    n++;
  }
  return n;
}

/** An exported function that only reads (still counted as a write of every field). */
export function firstName(d: Desk): string {
  const rs = d.all();
  return rs.length === 0 ? '' : rs[0].name;
}
