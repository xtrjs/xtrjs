// The store benchmark without React (README.md): the rows of section 9 of the store design that are not about disk,
// for the store written over Store and Table (store/items.xtr.ts) and for the hand-written class it is compared with
// (store/hand.xtr.ts, behind the JS wrapper of the first benchmark). Data and ticks are those of the first benchmark
// (a prototype, not in the repository): 100,000 items { id, name, price, category }, ticks of 1,000 new prices.
//
// Every case first checks that both give the same result (throws otherwise), then times. Both run in the same process,
// interleaved where the case allows it. The file has no imports: the caller passes both modules, the core of
// xtrjs/store, a clock in ms and a logger, so that the same code runs in the app (store/screen.tsx) and on the Mac, in
// Hermes over the real bridge (benchmarks/store/table.ts).

type Any = any;
export type Item = { id: number; name: string; price: number; category: number };
export type Result = { op: string; impl: string; ms: number };
export type Deps = { H: Any; T: Any; store: Any; now: () => number; log: (s: string) => void; n?: number; runs?: number };

// ---------------------------------------------------------------------------------------------------------------
// Data (as in the first benchmark)

export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

const ADJ = ['red', 'blue', 'green', 'smart', 'eco', 'mini', 'pro', 'ultra', 'classic', 'soft', 'dark', 'light'];
const NOUN = ['lamp', 'chair', 'phone', 'table', 'mug', 'shoe', 'bag', 'watch', 'desk', 'sofa', 'cable', 'bottle'];
const CATS = 20;

export function makeItems(n: number, firstId: number, seed: number): Item[] {
  const r = lcg(seed);
  const out: Item[] = [];
  for (let i = 0; i < n; i++) {
    const id = firstId + i;
    const name = `${ADJ[Math.floor(r() * ADJ.length)]} ${NOUN[Math.floor(r() * NOUN.length)]} ${id}`;
    out.push({ id, name, price: Math.round((1 + r() * 999) * 100) / 100, category: Math.floor(r() * CATS) });
  }
  return out;
}

/** A permutation of 0..n-1 (Fisher–Yates with the LCG). */
export function shuffled(n: number, seed: number): number[] {
  const r = lcg(seed);
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}

export type Tick = { ids: Int32Array; prices: Float64Array };

/** Tick k: 1,000 distinct items, each at its loaded price × 0.9–1.1 (the real-time scenario of the first benchmark). */
export function makeTicks(base: Item[], count: number): Tick[] {
  const n = base.length;
  return Array.from({ length: count }, (_, k) => {
    const r = lcg(500 + k);
    const ids = new Int32Array(1000);
    const prices = new Float64Array(1000);
    const p = shuffled(n, 900 + k);
    for (let i = 0; i < 1000; i++) {
      ids[i] = p[i];
      prices[i] = Math.round(base[p[i]].price * (0.9 + r() * 0.2) * 100) / 100;
    }
    return { ids, prices };
  });
}

/**
 * The k items with the largest (price − open) / open, descending, ties by id ascending: the reference of the checks and
 * Zustand's top 20 on the device (insertion into a small list, as in the first benchmark).
 */
export function topChange(items: Item[], open: Record<number, number>, k: number): Item[] {
  const best: Item[] = [];
  const bc: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const o = open[it.id];
    const c = (it.price - o) / o;
    if (bc.length === k) {
      const w = k - 1;
      if (!(c > bc[w] || (c === bc[w] && it.id < best[w].id))) continue;
      best.pop();
      bc.pop();
    }
    let j = bc.length;
    while (j > 0 && (c > bc[j - 1] || (c === bc[j - 1] && it.id < best[j - 1].id))) j--;
    best.splice(j, 0, it);
    bc.splice(j, 0, c);
  }
  return best;
}

export const byPrice = (a: Item, b: Item) => a.price - b.price || a.id - b.id;

type Packed = { ids: Int32Array; names: string; lens: Int32Array; prices: Float64Array; cats: Int32Array };

export function packItems(items: Item[]): Packed {
  const n = items.length;
  const ids = new Int32Array(n);
  const lens = new Int32Array(n);
  const prices = new Float64Array(n);
  const cats = new Int32Array(n);
  const names: string[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const it = items[i];
    ids[i] = it.id;
    names[i] = it.name;
    lens[i] = it.name.length;
    prices[i] = it.price;
    cats[i] = it.category;
  }
  return { ids, names: names.join(''), lens, prices, cats };
}

export function unpackRows(t: string, m: number, ids: Int32Array, prices: Float64Array, cats: Int32Array, lens: Int32Array): Item[] {
  const out: Item[] = new Array(m);
  let k = 0;
  for (let i = 0; i < m; i++) {
    const e = k + lens[i];
    out[i] = { id: ids[i], name: t.slice(k, e), price: prices[i], category: cats[i] };
    k = e;
  }
  return out;
}

/** The fields the hand-written class has, from a row of the table (which also has open and change). */
export function plain(r: Item): Item {
  return { id: r.id, name: r.name, price: r.price, category: r.category };
}

/** A table store loaded with `items` (packed columns, as the hand-written class loads them). */
export function loadTable(T: Any, items: Item[]): Any {
  const s = new T.Items();
  const p = packItems(items);
  s.load(p.ids, p.names, p.lens, p.prices, p.cats);
  return s;
}

// ---------------------------------------------------------------------------------------------------------------
// The hand-written reference: the wrapper of the first benchmark over HandItems (subscribe and notify by hand, rows
// packed, and its row cache with the native page diff for pages read again)

type Cached = { ver: number; row: Item };

export class HandStore {
  readonly native: Any;
  version = 0;
  viewSize = 0;
  #listeners = new Set<() => void>();
  #bi = new Int32Array(256);
  #bp = new Float64Array(256);
  #bc = new Int32Array(256);
  #bl = new Int32Array(256);
  // The page cache: the previous page (its ids and versions in typed arrays), and the rows by id.
  readonly cache = new Map<number, Cached>();
  #ids = new Int32Array(256);
  #vers = new Int32Array(256);
  #src = new Int32Array(256);
  #missAt = new Int32Array(256);
  #want = new Int32Array(256);
  #wq = new Int32Array(256);
  #prev: Item[] = [];
  #prevOffset = 0;

  constructor(H: Any) {
    this.native = new H.HandItems();
  }
  subscribe(l: () => void): () => void {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  #notify(): void {
    this.version++;
    this.#listeners.forEach((l) => l());
  }
  get size(): number {
    return this.native.size;
  }
  load(items: Item[]): void {
    const p = packItems(items);
    this.native.load(p.ids, p.names, p.lens, p.prices, p.cats);
    this.cache.clear();
    this.#prev = [];
    this.#notify();
  }
  add(it: Item): void {
    this.native.add(it.id, it.name, it.price, it.category);
    this.#notify();
  }
  remove(id: number): void {
    this.cache.delete(id);
    if (this.native.remove(id)) this.#notify();
  }
  updatePrice(id: number, price: number): void {
    if (this.native.updatePrice(id, price)) this.#notify();
  }
  applyPrices(ids: Int32Array, prices: Float64Array): void {
    if (this.native.applyPrices(ids, prices) > 0) this.#notify();
  }
  sortByPrice(): number {
    this.#prev = [];
    return (this.viewSize = this.native.sortByPrice());
  }
  viewAll(): number {
    this.#prev = [];
    return (this.viewSize = this.native.viewAll());
  }
  viewIds(): number[] {
    const out = new Int32Array(this.viewSize);
    this.native.viewInto(out);
    return Array.from(out);
  }
  pagePacked(offset: number, count: number): Item[] {
    const m = Math.max(0, Math.min(count, this.viewSize - offset));
    const t = this.native.pagePacked(offset, count, this.#bi, this.#bp, this.#bc, this.#bl);
    return unpackRows(t, m, this.#bi, this.#bp, this.#bc, this.#bl);
  }
  topPacked(k: number): Item[] {
    const t = this.native.topChangePacked(k, this.#bi, this.#bp, this.#bc, this.#bl);
    return unpackRows(t, Math.min(k, this.size), this.#bi, this.#bp, this.#bc, this.#bl);
  }
  dump(): Item[] {
    const n = this.size;
    const ids = new Int32Array(n);
    const ps = new Float64Array(n);
    const cs = new Int32Array(n);
    const ls = new Int32Array(n);
    const t = this.native.dumpPacked(ids, ps, cs, ls);
    return unpackRows(t, n, ids, ps, cs, ls);
  }
  /**
   * Rows [offset, offset + count) of the view (count ≤ 256): the native call compares the page with the previous one
   * and says which rows are the same; a page that did not change returns the previous array itself.
   */
  pageDiffed(offset: number, count: number): Item[] {
    const prev = this.#prev;
    const m = Math.max(0, Math.min(count, this.viewSize - offset));
    const ids = this.#ids;
    const vers = this.#vers;
    const src = this.#src;
    const missAt = this.#missAt;
    const k: number = this.native.pageDiff(offset, count, this.#prevOffset, prev.length, ids, vers, src, missAt);
    const d = offset - this.#prevOffset;
    if (k === 0 && d === 0 && m === prev.length) return prev;
    const cache = this.cache;
    const rows: Item[] = new Array(k);
    const want = this.#want;
    const wq = this.#wq;
    let w = 0;
    for (let q = 0; q < k; q++) {
      const i = missAt[q];
      const e = cache.get(ids[i]);
      if (e !== undefined && e.ver === vers[i]) rows[q] = e.row;
      else {
        want[w] = ids[i];
        wq[w] = q;
        w++;
      }
    }
    if (w >= 25) {
      const t: string = this.native.rowsOfPacked(want, w, this.#bi, this.#bp, this.#bc, this.#bl);
      let c = 0;
      for (let j = 0; j < w; j++) {
        const e = c + this.#bl[j];
        const row = { id: this.#bi[j], name: t.slice(c, e), price: this.#bp[j], category: this.#bc[j] };
        c = e;
        const q = wq[j];
        rows[q] = row;
        cache.set(row.id, { ver: vers[missAt[q]], row });
      }
    } else if (w > 0) {
      const got: Item[] = this.native.rowsOf(want, w);
      for (let j = 0; j < w; j++) {
        const q = wq[j];
        rows[q] = got[j];
        cache.set(got[j].id, { ver: vers[missAt[q]], row: got[j] });
      }
    }
    let out: Item[];
    if (d >= 0) {
      out = prev.slice(d, d + m);
      for (let q = 0; q < k; q++) out[missAt[q]] = rows[q];
    } else {
      out = new Array(m);
      for (let i = 0; i < m; i++) {
        const s = src[i];
        out[i] = s >= 0 ? prev[s] : rows[-1 - s];
      }
    }
    this.#prev = out;
    this.#prevOffset = offset;
    return out;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Timing and checks

/**
 * Which of the first `count` ticks (tick q is ticks[q % ticks.length], applied in order to `base`) change what a screen
 * selects: the top 20 by change (its ids in order, or the price of one of them), or the price of one of `rows`. One
 * array per screen, 1 where the tick changes it. Plain JavaScript, run before anything is timed: a tick that changes
 * nothing on a screen rightly gives an implementation that renders only on change no commit, so the latency of
 * tick → commit is measured over the ticks that change the screen, the same ticks for every implementation.
 */
export function screenChanges(base: Item[], ticks: Tick[], count: number, screens: Record<string, number[]>): Record<string, Uint8Array> {
  const n = base.length;
  const open: Record<number, number> = {};
  for (const it of base) open[it.id] = it.price;
  const ref = base.map((it) => ({ ...it }));
  const pos = new Map<number, number>();
  for (let i = 0; i < n; i++) pos.set(ref[i].id, i);
  const names = Object.keys(screens);
  const of = names.map((k) => new Set(screens[k]));
  const out: Record<string, Uint8Array> = {};
  for (const k of names) out[k] = new Uint8Array(count);
  const key = (top: Item[]) => top.map((it) => `${it.id}:${it.price}`).join(',');
  let prevTop = key(topChange(ref, open, 20));
  for (let q = 0; q < count; q++) {
    const tk = ticks[q % ticks.length];
    const hit = names.map(() => false);
    for (let i = 0; i < tk.ids.length; i++) {
      const it = ref[pos.get(tk.ids[i])!];
      if (it.price === tk.prices[i]) continue;
      it.price = tk.prices[i];
      for (let s = 0; s < names.length; s++) if (of[s].has(it.id)) hit[s] = true;
    }
    const top = key(topChange(ref, open, 20));
    const topChanged = top !== prevTop;
    prevTop = top;
    for (let s = 0; s < names.length; s++) if (topChanged || hit[s]) out[names[s]][q] = 1;
  }
  return out;
}

/**
 * Tick → React commit in the React part of the benchmark (screen.tsx), over the ticks that change the screen
 * (`sent(t, true)`, from `screenChanges`). A tick that changes nothing on the screen is sent with `sent(t, false)`: it
 * is never charged as lag, and a commit it causes (an implementation that renders on every change) is counted in
 * `extra`. A commit includes every tick sent since the previous one, and each tick of the screen among them gets its
 * latency from its own send time: a commit that merges several of them counts the older ones as late as they were, so
 * merging does not flatter a slow implementation. A tick of the screen that is the only one of its commit has its own
 * commit (`own`). The ticks of the screen that no commit followed are `missing` (read it once the screen had time to
 * commit).
 */
export class CommitProbe {
  seq = 0; // the last tick sent (1-based)
  sentAt: number[] = [];
  committed = 0; // the last tick a commit was seen after
  lat: number[] = [];
  own = 0;
  visible = 0; // the ticks sent that change the screen
  commits = 0; // commits seen after a new tick
  extra = 0; // of those, the commits with no new tick that changes the screen
  pending: number[] = []; // the ticks of the screen sent since the last commit
  now: () => number;
  constructor(now: () => number) {
    this.now = now;
  }
  reset(): void {
    this.seq = 0;
    this.committed = 0;
    this.sentAt = [];
    this.lat = [];
    this.own = 0;
    this.visible = 0;
    this.commits = 0;
    this.extra = 0;
    this.pending = [];
  }
  sent(t: number, visible = true): void {
    this.sentAt[++this.seq] = t;
    if (visible) {
      this.visible++;
      this.pending.push(this.seq);
    }
  }
  commit(): void {
    if (this.seq <= this.committed) return;
    this.committed = this.seq;
    this.commits++;
    const p = this.pending;
    if (p.length === 0) {
      this.extra++;
      return;
    }
    const t = this.now();
    if (p.length === 1) this.own++;
    for (let i = 0; i < p.length; i++) this.lat.push(t - this.sentAt[p[i]]);
    this.pending = [];
  }
  get missing(): number {
    return this.pending.length;
  }
}

export function median(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export function pct(xs: number[], q: number): number {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** ms per operation: `runs` timed batches of `batch` calls of f(i) (i counts up across batches), after one warm-up batch. */
export function perOp(now: () => number, batch: number, f: (i: number) => unknown, runs: number): number {
  let i = 0;
  for (let b = 0; b < batch; b++) f(i++);
  const xs: number[] = [];
  for (let r = 0; r < runs; r++) {
    const t = now();
    for (let b = 0; b < batch; b++) f(i++);
    xs.push((now() - t) / batch);
  }
  return median(xs);
}

/** ms per call of a cheap f: batches long enough to time (about 4 ms). */
export function perCall(now: () => number, f: (i: number) => unknown, runs: number): number {
  let i = 0;
  f(i++);
  const t = now();
  f(i++);
  const one = Math.max(now() - t, 0.0005);
  const r = Math.max(1, Math.min(100000, Math.ceil(4 / one)));
  return perOp(now, r, (k) => f(k + i), runs);
}

export function same(what: string, a: unknown, b: unknown): void {
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  if (ja !== jb) {
    let k = 0;
    while (k < ja.length && ja[k] === jb[k]) k++;
    throw new Error(`mismatch in ${what} at ${k}: ${ja.slice(Math.max(0, k - 40), k + 60)} | ${jb.slice(Math.max(0, k - 40), k + 60)}`);
  }
}

/**
 * Runs f as a selector of the reader `id` runs it (what xtrjs/store's select() writes into the bridge's scope): rows
 * that did not change keep their objects, and a result equal to the last one is the same array.
 */
export function readerOf(store: Any): (f: () => unknown) => unknown {
  const b = (globalThis as Any).__xtr?.__rows;
  if (b == null) throw new Error('the bridge has no rows: a Release build with the native code is needed');
  const scope = new Int32Array(b.scope);
  const reader = store.__rowReader();
  let run = 1 << 24;
  return (f) => {
    const p0 = scope[0];
    const p1 = scope[1];
    scope[0] = reader.id;
    scope[1] = run = (run + 1) | 0;
    try {
      return f();
    } finally {
      scope[0] = p0;
      scope[1] = p1;
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The cases

export const PAGE = 50;

export function runCore(d: Deps): Result[] {
  const { H, T, store, now, log } = d;
  const n = d.n ?? 100000;
  const RUNS = d.runs ?? 7;
  const out: Result[] = [];
  const emit = (op: string, impl: string, ms: number) => {
    out.push({ op, impl, ms });
    log(`ROW ${JSON.stringify({ op, impl, n, ms })}`);
  };
  const base = makeItems(n, 0, 42);
  const open: Record<number, number> = {};
  for (const it of base) open[it.id] = it.price;
  const perm = shuffled(n, 7);

  // ---- 1. A tick of 1,000 prices + the top 20 by change ----
  {
    const TICKS = 4 * RUNS + 3;
    const ticks = makeTicks(base, TICKS);
    const x = new HandStore(H);
    x.load(base);
    const s = loadTable(T, base);
    // The same with a subscriber whose selector is the top 20: the tick's notice runs it.
    const s2 = loadTable(T, base);
    let subTop: Item[] = [];
    const stop = store.subscribe(s2, (m: Any) => m.top(20), (v: Item[]) => void (subTop = v));
    // The reference after the ticks that are checked (the first 3 and the last).
    const checked = (k: number) => k < 3 || k === TICKS - 1;
    const want: Item[][] = [];
    const ref = base.map((it) => ({ ...it }));
    for (let k = 0; k < TICKS; k++) {
      for (let i = 0; i < 1000; i++) ref[ticks[k].ids[i]].price = ticks[k].prices[i];
      if (checked(k)) want[k] = topChange(ref, open, 20).map(plain);
    }
    // One implementation after the other (as the first benchmark timed them), each tick timed on its own.
    const time = (what: string, tick: (k: number) => Item[]) => {
      const ts: number[] = [];
      for (let k = 0; k < TICKS; k++) {
        const t = now();
        const top = tick(k);
        ts.push(now() - t);
        if (checked(k)) same(`tick ${k}: ${what}`, want[k], top.map(plain));
      }
      return ts;
    };
    const tHand = time('hand', (k) => {
      x.applyPrices(ticks[k].ids, ticks[k].prices);
      return x.topPacked(20);
    });
    const tTable = time('table', (k) => {
      s.applyTick(ticks[k].ids, ticks[k].prices);
      return s.top(20);
    });
    const tSub = time('table subscribed', (k) => {
      s2.applyTick(ticks[k].ids, ticks[k].prices);
      return subTop;
    });
    stop();
    // The first 3 ticks warm up.
    emit('tick (1,000 prices + top 20)', 'hand', median(tHand.slice(3)));
    emit('tick (1,000 prices + top 20)', 'table', median(tTable.slice(3)));
    emit('tick (1,000 prices + top 20)', 'table, top 20 in a subscriber', median(tSub.slice(3)));
    // The parts, on the state the ticks left.
    emit('only top 20', 'hand', perOp(now, 1, () => x.topPacked(20), RUNS));
    emit('only top 20', 'table', perOp(now, 1, () => s.top(20), RUNS));
    const tk = ticks[TICKS - 1];
    emit('only the tick', 'hand', perOp(now, 1, () => x.applyPrices(tk.ids, tk.prices), RUNS));
    emit('only the tick', 'table', perOp(now, 1, () => s.applyTick(tk.ids, tk.prices), RUNS));
    same('state after the ticks', x.dump(), s.all().map(plain));
  }

  // ---- 2. Sort by price (into a view of ids, then a page of it) ----
  {
    const x = new HandStore(H);
    x.load(base);
    const s = loadTable(T, base);
    x.sortByPrice();
    s.sortByPrice();
    const want = base.slice().sort(byPrice);
    same('sorted ids', want.map((it) => it.id), x.viewIds());
    for (const o of [0, 31337, n - PAGE]) {
      same(`sorted page ${o}: hand`, want.slice(o, o + PAGE), x.pagePacked(o, PAGE));
      same(`sorted page ${o}: table`, want.slice(o, o + PAGE), s.viewPage(o, PAGE).map(plain));
    }
    const ts: number[][] = [[], []];
    for (let r = 0; r <= RUNS; r++) {
      let t = now();
      x.sortByPrice();
      if (r > 0) ts[0].push(now() - t);
      t = now();
      s.sortByPrice();
      if (r > 0) ts[1].push(now() - t);
    }
    emit('sort by price', 'hand', median(ts[0]));
    emit('sort by price', 'table', median(ts[1]));
  }

  // ---- 3. Change one price, no subscribers ----
  {
    const x = new HandStore(H);
    x.load(base);
    const s = loadTable(T, base);
    const price = (i: number) => 1 + (i % 997);
    const id = (i: number) => perm[i % n];
    for (let i = 0; i < 3; i++) {
      x.updatePrice(id(i), price(i));
      s.setPrice(id(i), price(i));
    }
    same('one price changed', x.dump(), s.all().map(plain));
    emit('change one price, no subscribers', 'hand', perCall(now, (i) => x.updatePrice(id(i), price(i)), RUNS));
    emit('change one price, no subscribers', 'table', perCall(now, (i) => s.setPrice(id(i), price(i)), RUNS));
  }

  // ---- 4. Remove one ----
  {
    // The hand-written class: splice the columns and reindex the positions after it (ids anywhere in the list).
    const x = new HandStore(H);
    x.load(base);
    const s = loadTable(T, base);
    for (let i = 0; i < 5; i++) {
      x.remove(perm[i]);
      s.remove(perm[i]);
    }
    same('removed 5', x.dump(), s.all().map(plain));
    let j = 5;
    emit('remove one', 'hand', perOp(now, 5, () => x.remove(perm[j++]), RUNS));
    // The table: churn on 100,000 live rows, each remove (a random live id) followed by a set of a new id, each timed on
    // its own. A remove never compacts; the set that finds the slots full with at least half of them holes compacts
    // them (the first time after ~162,000 steps, from 262,144 slots).
    const t = loadTable(T, base);
    const live = base.map((it) => it.id);
    const r = lcg(77);
    const extra = makeItems(1, 0, 1)[0];
    let nextId = 10_000_000;
    const STEPS = 170_000;
    const rm = new Float64Array(STEPS);
    const add = new Float64Array(STEPS);
    let empty = 0;
    for (let q = 0; q < 1000; q++) {
      const a = now();
      empty += now() - a;
    }
    empty /= 1000;
    for (let q = 0; q < STEPS; q++) {
      const k = Math.floor(r() * live.length);
      const id = live[k];
      let a = now();
      t.remove(id);
      rm[q] = now() - a - empty;
      live[k] = nextId;
      a = now();
      t.add(nextId, extra.name, extra.price, extra.category);
      add[q] = now() - a - empty;
      nextId++;
    }
    if (t.size !== n) throw new Error(`churn: ${t.size} rows, not ${n}`);
    const ids = t.all().map((row: Item) => row.id);
    same('churn: the live ids in insertion order', live.slice().sort((a, b) => a - b), ids.slice().sort((a: number, b: number) => a - b));
    const rmA = Array.from(rm);
    const addA = Array.from(add);
    emit('remove one', 'table', median(rmA));
    emit('remove one (p99.9)', 'table', pct(rmA, 0.999));
    emit('remove one (worst)', 'table', pct(rmA, 1));
    emit('set after removes (median)', 'table', median(addA));
    emit('set after removes (worst: the compaction)', 'table', pct(addA, 1));
    log(`INFO churn: ${STEPS} steps; sets over 100 us: ${addA.filter((v) => v > 0.1).length}; removes over 100 us: ${rmA.filter((v) => v > 0.1).length}`);
  }

  // ---- 5. Read a page of 50 unchanged rows again (as a selector run of a subscription does) ----
  {
    const x = new HandStore(H);
    x.load(base);
    x.viewAll();
    const s = loadTable(T, base);
    s.viewAll();
    const inReader = readerOf(store);
    const o = (5 * 7919) % (n - PAGE);
    const want = base.slice(o, o + PAGE);
    const a = x.pageDiffed(o, PAGE);
    const b = inReader(() => s.page(o, PAGE)) as Item[];
    const c = inReader(() => s.viewPage(o, PAGE)) as Item[];
    same('page: hand', want, a);
    same('page: table', want, b.map(plain));
    same('page from the view: table', want, c.map(plain));
    if (x.pageDiffed(o, PAGE) !== a || inReader(() => s.page(o, PAGE)) !== b || inReader(() => s.viewPage(o, PAGE)) !== c) {
      throw new Error('a page read again is not the same array');
    }
    emit('read a page of 50 again, unchanged', 'hand', perCall(now, () => x.pageDiffed(o, PAGE), RUNS));
    emit('read a page of 50 again, unchanged', 'table (rows().slice)', perCall(now, () => inReader(() => s.page(o, PAGE)), RUNS));
    emit('read a page of 50 again, unchanged', 'table (pick of a view)', perCall(now, () => inReader(() => s.viewPage(o, PAGE)), RUNS));
  }
  return out;
}

/**
 * The result line in pieces of at most `size` characters, as `STORE-PART i/n <piece>` lines to join in order: the
 * system logs cut long messages (os_log on iOS, logcat at about 4,000 characters on Android). A piece never ends in
 * whitespace, so a log tool that trims the end of a line cannot change the text (scripts/store-table.mjs).
 */
export function storeParts(line: string, size = 700): string[] {
  const pieces: string[] = [];
  for (let i = 0; i < line.length; ) {
    let e = Math.min(line.length, i + size);
    while (e < line.length && e > i + 1 && /\s/.test(line[e - 1])) e--;
    pieces.push(line.slice(i, e));
    i = e;
  }
  return pieces.map((t, i) => `STORE-PART ${i + 1}/${pieces.length} ${t}`);
}

/** The medians of several runs of runCore, by op and impl, in the order of the first run. */
export function medians(runs: Result[][]): Result[] {
  return runs[0].map((r) => ({ op: r.op, impl: r.impl, ms: median(runs.map((rs) => rs.find((x) => x.op === r.op && x.impl === r.impl)!.ms)) }));
}
