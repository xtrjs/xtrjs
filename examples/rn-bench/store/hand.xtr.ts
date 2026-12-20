// The hand-written reference of the store benchmark (README.md): the class the budgets of the store design compare
// with, taken from the first store benchmark (a prototype, not in the repository) with only the members this
// benchmark calls. A plain exported class, not a Store: items { id, name, price, category } kept as columns (one array
// per field) plus the price at load (`open`), an index id → position and a "view" of ids for lists. Records and
// strings cross packed (typed arrays, the names joined + an Int32Array of lengths); the JS wrapper in store/model.ts
// packs and unpacks them, and notifies its subscribers by hand.

export type HandRow = { id: i32; name: string; price: f64; category: i32 };

export class HandItems {
  #ids: i32[];
  #names: string[];
  #prices: f64[];
  #cats: i32[];
  #open: f64[];
  #pos: Map<i32, i32>;
  #view: i32[];
  #vers: i32[]; // per item: changes on every change of the item
  #clock: i32; // the last item version given

  constructor() {
    this.#ids = [];
    this.#names = [];
    this.#prices = [];
    this.#cats = [];
    this.#open = [];
    this.#pos = new Map<i32, i32>();
    this.#view = [];
    this.#vers = [];
    this.#clock = 0;
  }

  get size(): i32 {
    return this.#ids.length;
  }

  #tick(): i32 {
    this.#clock = (this.#clock + 1) | 0;
    return this.#clock;
  }

  #push(id: i32, name: string, price: f64, cat: i32): void {
    this.#pos.set(id, this.#ids.length);
    this.#ids.push(id);
    this.#names.push(name);
    this.#prices.push(price);
    this.#cats.push(cat);
    this.#open.push(price);
    this.#vers.push(this.#tick());
  }

  /** Replaces the whole state (packed columns). */
  load(ids: Int32Array, names: string, lens: Int32Array, prices: Float64Array, cats: Int32Array): void {
    this.#ids.length = 0;
    this.#names.length = 0;
    this.#prices.length = 0;
    this.#cats.length = 0;
    this.#open.length = 0;
    this.#pos.clear();
    this.#view.length = 0;
    this.#vers.length = 0;
    const n = ids.length;
    if (lens.length !== n || prices.length !== n || cats.length !== n) throw new RangeError('columns of different lengths');
    let k: i32 = 0;
    for (let i: i32 = 0; i < n; i++) {
      const e: i32 = (k + lens[i]) | 0;
      this.#push(ids[i], names.slice(k, e), prices[i], cats[i]);
      k = e;
    }
  }

  add(id: i32, name: string, price: f64, cat: i32): void {
    this.#push(id, name, price, cat);
  }

  /** Removes one item keeping the order of the others; false if the id is not there. */
  remove(id: i32): boolean {
    const p = this.#pos.get(id);
    if (p === undefined) return false;
    this.#ids.splice(p, 1);
    this.#names.splice(p, 1);
    this.#prices.splice(p, 1);
    this.#cats.splice(p, 1);
    this.#open.splice(p, 1);
    this.#vers.splice(p, 1);
    this.#pos.delete(id);
    const n = this.#ids.length;
    for (let j: i32 = p; j < n; j++) this.#pos.set(this.#ids[j]!, j);
    return true;
  }

  updatePrice(id: i32, price: f64): boolean {
    const p = this.#pos.get(id);
    if (p === undefined) return false;
    this.#prices[p] = price;
    this.#vers[p] = this.#tick();
    return true;
  }

  /** A batch of price changes (a market tick): the number of ids found. */
  applyPrices(ids: Int32Array, prices: Float64Array): i32 {
    if (prices.length !== ids.length) throw new RangeError('columns of different lengths');
    let found: i32 = 0;
    for (let i: i32 = 0; i < ids.length; i++) {
      const p = this.#pos.get(ids[i]);
      if (p === undefined) continue;
      this.#prices[p] = prices[i];
      this.#vers[p] = this.#tick();
      found = (found + 1) | 0;
    }
    return found;
  }

  // ---- Views: the ids that a list shows, kept natively; pages of rows are read from them ----

  /** Every item by price (then id), ascending: the number of rows. */
  sortByPrice(): i32 {
    const n = this.#ids.length;
    const idx: i32[] = Array.from({ length: n }, (_, i) => i);
    const ps = this.#prices;
    const ids = this.#ids;
    idx.sort((a, b) => {
      const d: f64 = ps[a]! - ps[b]!;
      return d !== 0 ? d : ids[a]! - ids[b]!;
    });
    this.#view.length = 0;
    for (const i of idx) this.#view.push(ids[i]!);
    return this.#view.length;
  }

  /** Every item in store order: the number of rows. */
  viewAll(): i32 {
    this.#view.length = 0;
    const n = this.#ids.length;
    for (let i: i32 = 0; i < n; i++) this.#view.push(this.#ids[i]!);
    return this.#view.length;
  }

  viewInto(out: Int32Array): void {
    const n = this.#view.length;
    if (out.length < n) throw new RangeError('out is shorter than the view');
    for (let i: i32 = 0; i < n; i++) out[i] = this.#view[i]!;
  }

  #viewPositions(offset: i32, count: i32): i32[] {
    const out: i32[] = [];
    const want: i32 = (offset + count) | 0;
    const end: i32 = want < this.#view.length ? want : this.#view.length;
    for (let i: i32 = offset; i < end; i++) out.push(this.#pos.get(this.#view[i]!)!);
    return out;
  }

  /** Fills the columns and returns the names joined (packed rows out). */
  #packed(pos: i32[], ids: Int32Array, prices: Float64Array, cats: Int32Array, lens: Int32Array): string {
    let t = '';
    for (let j: i32 = 0; j < pos.length; j++) {
      const p = pos[j]!;
      const name = this.#names[p]!;
      ids[j] = this.#ids[p]!;
      prices[j] = this.#prices[p]!;
      cats[j] = this.#cats[p]!;
      lens[j] = name.length;
      t += name;
    }
    return t;
  }

  /** Rows [offset, offset + count) of the view, packed: fills the four columns and returns the names joined. */
  pagePacked(offset: i32, count: i32, ids: Int32Array, prices: Float64Array, cats: Int32Array, lens: Int32Array): string {
    return this.#packed(this.#viewPositions(offset, count), ids, prices, cats, lens);
  }

  /**
   * Ids and item versions of rows [offset, offset + count) of the view, compared with the previous page that `ids`/`vers`
   * still hold (read at `prevOffset`, `prevCount` rows). For each row i of the new page: src[i] = the slot of the same
   * row (same id and version) in the previous page, or -1 - q when it is the q-th miss, whose slot goes to missAt[q].
   * Overwrites `ids`/`vers` with the new page. Returns the number of misses.
   */
  pageDiff(offset: i32, count: i32, prevOffset: i32, prevCount: i32, ids: Int32Array, vers: Int32Array, src: Int32Array, missAt: Int32Array): i32 {
    const want: i32 = (offset + count) | 0;
    const end: i32 = want < this.#view.length ? want : this.#view.length;
    const m: i32 = end > offset ? (end - offset) | 0 : 0;
    const d: i32 = (offset - prevOffset) | 0;
    let k: i32 = 0;
    // Ascending when the page moves down (the old slot i + d is read before it is overwritten), descending otherwise.
    for (let t: i32 = 0; t < m; t++) {
      const i: i32 = d >= 0 ? t : (m - 1 - t) | 0;
      const id = this.#view[(offset + i) | 0]!;
      const v = this.#vers[this.#pos.get(id)!]!;
      const j: i32 = (i + d) | 0;
      if (j >= 0 && j < prevCount && ids[j]! === id && vers[j]! === v) src[i] = j;
      else {
        src[i] = (-1 - k) | 0;
        missAt[k] = i;
        k = (k + 1) | 0;
      }
      ids[i] = id;
      vers[i] = v;
    }
    return k;
  }

  #positionsOf(want: Int32Array, k: i32): i32[] {
    const out: i32[] = [];
    for (let i: i32 = 0; i < k; i++) out.push(this.#pos.get(want[i]!)!);
    return out;
  }

  /** The rows of the first k ids of `want`, through the bridge. */
  rowsOf(want: Int32Array, k: i32): HandRow[] {
    const out: HandRow[] = [];
    for (const p of this.#positionsOf(want, k)) out.push({ id: this.#ids[p]!, name: this.#names[p]!, price: this.#prices[p]!, category: this.#cats[p]! });
    return out;
  }

  /** The same rows packed. */
  rowsOfPacked(want: Int32Array, k: i32, ids: Int32Array, prices: Float64Array, cats: Int32Array, lens: Int32Array): string {
    return this.#packed(this.#positionsOf(want, k), ids, prices, cats, lens);
  }

  // ---- Real time: the k items with the largest change since `open` ----

  /** Positions of the k items with the largest (price − open) / open, descending, ties by id ascending. */
  #top(k: i32): i32[] {
    const bp: i32[] = [];
    const bc: f64[] = [];
    const bi: i32[] = [];
    const n = this.#ids.length;
    for (let i: i32 = 0; i < n; i++) {
      const o = this.#open[i]!;
      const c: f64 = (this.#prices[i]! - o) / o;
      const id = this.#ids[i]!;
      if (bc.length === k) {
        const w: i32 = (k - 1) | 0;
        const wc = bc[w]!;
        if (!(c > wc || (c === wc && id < bi[w]!))) continue;
        bp.pop();
        bc.pop();
        bi.pop();
      }
      let j: i32 = bc.length;
      while (j > 0) {
        const q: i32 = (j - 1) | 0;
        const qc = bc[q]!;
        if (!(c > qc || (c === qc && id < bi[q]!))) break;
        j = q;
      }
      bp.splice(j, 0, i);
      bc.splice(j, 0, c);
      bi.splice(j, 0, id);
    }
    return bp;
  }

  topChangePacked(k: i32, ids: Int32Array, prices: Float64Array, cats: Int32Array, lens: Int32Array): string {
    return this.#packed(this.#top(k), ids, prices, cats, lens);
  }

  // ---- Everything out (checks) ----

  dumpPacked(ids: Int32Array, prices: Float64Array, cats: Int32Array, lens: Int32Array): string {
    const pos: i32[] = Array.from({ length: this.#ids.length }, (_, i) => i);
    return this.#packed(pos, ids, prices, cats, lens);
  }
}
