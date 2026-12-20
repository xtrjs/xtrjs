// The persistence benchmark (README.md, "Saving and loading"): `persist` and `flush` of xtrjs/store/persist on a table store of
// 100,000 rows, against Zustand with JSON in MMKV, the reference of section 9 of the store design. Two stores, each a
// case of its own with its reference over the same rows: the four fields of items4.xtr.ts (`makeItems(n, 0, 42)` as
// they are, the rows the budgets and the format spike were set for) and the six of items.xtr.ts (`open` and `change`
// added, one tick applied). Every label names the number of fields and the file's size.
// The same code runs in the app (store/persist-screen.tsx, MODE=persist-*) and on the Mac, in Hermes over the real
// bridge with the native files of cpp/xtr_files.cpp (benchmarks/store/persist.ts). No imports but model.ts: the caller
// passes the module, the core of xtrjs/store and xtrjs/store/persist, a clock in ms, the memory probes and the reference's storage.
//
// Each phase is a process of its own:
//   save:     both stores are persisted, filled, and saved RUNS times in each way; the action cases; the reference's
//             save; last, the files that the next processes load. Every save is read back and checked (outside its time).
//   xtr4, xtr6: a fresh process that persists one store first thing, so `persist` loads its file cold; then the check.
//             The cold load is split into reading the file (the native read that persist makes, timed through a
//             wrapper of the files object) and the rest (decoding and filling the table, and persist's own work).
//   zustand4, zustand6: a fresh process that reads one store's JSON from the reference's storage into a Zustand store,
//             split into reading the string and the rest (JSON.parse and the store); then the check.
// A check that fails throws: no result line is printed for a phase whose data is wrong.
import { makeItems, makeTicks, median, packItems, perCall, shuffled } from './model';

type Any = any;
/** [case, implementation, value]: ms for times, MB for memory, KB for sizes. */
export type Row = [string, string, number];
export type Storage = { put: (k: string, v: string) => void; get: (k: string) => string | undefined };
export type PersistDeps = {
  /** The exports of items.xtr.ts (six fields) and of items4.xtr.ts (four), in Release the native classes. */
  T: Any;
  T4: Any;
  /** xtrjs/store (the core: __storePersist) and xtrjs/store/persist (persist, flush, the internal __persistBackground). */
  store: Any;
  persist: Any;
  now: () => number;
  log: (s: string) => void;
  /** Memory of the process in bytes (phys_footprint on iOS, RSS on Android, malloc on the Mac); NaN if unknown. */
  memory: () => number;
  /** The bytes allocated in the Hermes heap. */
  heap: () => number;
  /** The highest memory of the process so far, in bytes (phys_footprint's peak on iOS, VmHWM on Android, the peak
   *  resident size on the Mac); NaN if unknown. */
  peak: () => number;
  /** The bytes of a store file, or null (the native files object's read). */
  readFile: (name: string) => ArrayBuffer | null;
  /** The reference: where its JSON is kept (MMKV in the app), and a Zustand store over `items`. */
  ref: { label: string; open: () => Storage; zustand: (items: Any[]) => Any };
  n?: number;
  runs?: number;
  /** Called before each step of the save phase, never inside a timed region: where a launch that stops was (the app
   * prints it at once, store/persist-screen.tsx). */
  step?: (what: string) => void;
};
export type Row6 = { id: number; name: string; price: number; category: number; open: number; change: number };
export type Row4 = { id: number; name: string; price: number; category: number };

/** One of the two stores: its file and JSON key, its fields, the rows every phase agrees on and how to load them. */
type Variant = {
  key: '4' | '6';
  name: string;
  jsonKey: string;
  fields: readonly string[];
  make: (d: PersistDeps) => Any;
  expected: (n: number) => { rows: Any[]; base: number[]; load: (s: Any) => void };
};

const FIELDS6 = ['id', 'name', 'price', 'category', 'open', 'change'] as const;
const FIELDS4 = ['id', 'name', 'price', 'category'] as const;

/** The six-field state: the items of the store benchmark, loaded, then one tick of 1,000 new prices. */
export function expected(n: number): { rows: Row6[]; base: number[]; load: (s: Any) => void } {
  const items = makeItems(n, 0, 42);
  const tick = makeTicks(items, 1)[0];
  const rows: Row6[] = items.map((it) => ({ id: it.id, name: it.name, price: it.price, category: it.category, open: it.price, change: 0 }));
  for (let i = 0; i < tick.ids.length; i++) {
    const r = rows[tick.ids[i]];
    r.price = tick.prices[i];
    r.change = (r.price - r.open) / r.open;
  }
  const packed = packItems(items);
  return {
    rows,
    base: items.map((it) => it.price),
    load: (s) => {
      s.load(packed.ids, packed.names, packed.lens, packed.prices, packed.cats);
      s.applyTick(tick.ids, tick.prices);
    },
  };
}

/** The four-field state: `makeItems(n, 0, 42)` as it is, the data of the format spike. */
export function expected4(n: number): { rows: Row4[]; base: number[]; load: (s: Any) => void } {
  const items = makeItems(n, 0, 42);
  const rows: Row4[] = items.map((it) => ({ id: it.id, name: it.name, price: it.price, category: it.category }));
  const packed = packItems(items);
  return { rows, base: items.map((it) => it.price), load: (s) => s.load(packed.ids, packed.names, packed.lens, packed.prices, packed.cats) };
}

export const VARIANTS: Record<'4' | '6', Variant> = {
  '4': { key: '4', name: 'persistbench4', jsonKey: 'persistbench4-json', fields: FIELDS4, make: (d) => new d.T4.Items4(), expected: expected4 },
  '6': { key: '6', name: 'persistbench', jsonKey: 'persistbench-json', fields: FIELDS6, make: (d) => new d.T.Items(), expected },
};
/** The file names, for a caller that clears them. */
export const NAMES = [VARIANTS['4'].name, VARIANTS['6'].name];
const MB = 1024 * 1024;

const kb = (bytes: number) => Math.round(bytes / 1024);
const xtrLabel = (v: Variant, bytes: number) => `XTR persist, ${v.key} fields, ${kb(bytes)} KB`;
const refLabel = (d: PersistDeps, v: Variant, chars: number) => `JSON + ${d.ref.label}, Zustand, ${v.key} fields, ${kb(chars)} KB`;

function fail(msg: string): never {
  throw new Error(`[persistbench] ${msg}`);
}

/** Throws unless `got` holds exactly the rows of `want`, in order (Object.is on every field). */
function sameRows(what: string, fields: readonly string[], got: readonly Any[], want: readonly Any[]): void {
  if (got.length !== want.length) fail(`${what}: ${got.length} rows against ${want.length}`);
  for (let i = 0; i < want.length; i++) {
    for (const f of fields) if (!Object.is(got[i][f], want[i][f])) fail(`${what}: row ${i}, ${f}: ${String(got[i][f])} against ${String(want[i][f])}`);
  }
}

/** Every row of a table store, in table order, read in pages. */
function storeRows(s: Any): Any[] {
  const out: Any[] = [];
  const n = s.size;
  for (let o = 0; o < n; o += 10000) for (const r of s.page(o, 10000)) out.push(r);
  return out;
}

/** The store file of `v` as written, loaded into a store that is not persisted, against `want`: its size in bytes. */
function checkFile(d: PersistDeps, v: Variant, what: string, want: Any[]): number {
  const bytes = d.readFile(v.name);
  if (bytes === null) fail(`${what}: there is no file "${v.name}"`);
  const scratch = v.make(d);
  const info = d.store.__storePersist(scratch);
  if (info === undefined || info.load === undefined) fail('the store is not the native class: a Release build with the native code is needed');
  const code = info.load.call(scratch, new Uint8Array(bytes));
  if (code !== 0) fail(`${what}: the file loads with code ${code}`);
  sameRows(`${what} (${v.key} fields)`, v.fields, storeRows(scratch), want);
  return bytes.byteLength;
}

/** The next price of row `id`: it alternates between the row's first price and 1% more; `change` follows if there is one. */
function bump(r: Any, base: number): void {
  r.price = r.price === base ? base * 1.01 : base;
  if ('change' in r) r.change = (r.price - base) / base;
}

/** The save cases of one store, persisted under its name; the reference's save over the same rows. */
function saveCases(d: PersistDeps, v: Variant, add: (c: string, impl: string, x: number) => void): Any {
  const { store, now } = d;
  const n = d.n ?? 100000;
  const RUNS = d.runs ?? 7;
  const step = (what: string) => d.step?.(`${v.key} fields: ${what}`);
  step('the expected rows');
  const want = v.expected(n);
  const rows = want.rows;

  // A file of an earlier launch is loaded here, then replaced by the state of `expected`.
  const s = v.make(d);
  if (store.__storePersist(s)?.save === undefined) fail('the store is not the native class: a Release build with the native code is needed');
  step('persist (loads the file of an earlier launch)');
  d.persist.persist(s, { name: v.name });
  step('load the rows');
  want.load(s);
  step('the first flush');
  d.persist.flush(s);
  step('check the first save');
  const bytes = checkFile(d, v, 'the first save', rows);
  const XTR = xtrLabel(v, bytes);
  add('file size (KB)', XTR, bytes / 1024);

  // A change that the next save must carry: one price, alternating between two values.
  const ids = shuffled(n, 3);
  let k = 0;
  const change = () => {
    const id = ids[k++ % n];
    bump(rows[id], want.base[id]);
    if (!s.setPrice(id, rows[id].price)) fail(`setPrice(${id}) found no row`);
  };

  for (let run = 0; run < RUNS; run++) {
    // ---- a save as persist starts it (the background save), then until its file is on disk ----
    step(`run ${run}: background save and flush`);
    change();
    const m0 = d.memory();
    const t = now();
    d.persist.__persistBackground();
    const busy = now() - t;
    d.persist.flush(s);
    const disk = now() - t;
    const m1 = d.memory();
    step(`run ${run}: check the save`);
    checkFile(d, v, `save ${run}`, rows);
    add('save: JS thread busy', XTR, busy);
    add('save: until the file is on disk', XTR, disk);
    add('memory: before a save (MB)', XTR, m0 / MB);
    add('memory: after the save (MB)', XTR, m1 / MB);

    // ---- flush after a change: the save and the wait for the disk, on the JS thread ----
    step(`run ${run}: flush after a change`);
    change();
    const tf = now();
    d.persist.flush(s);
    add('flush after a change', XTR, now() - tf);
    step(`run ${run}: check the flush`);
    checkFile(d, v, `flush ${run}`, rows);
    step(`run ${run}: flush, nothing changed`);
    const tn = now();
    d.persist.flush(s);
    add('flush, nothing changed', XTR, now() - tn);
  }

  // ---- an action on the persisted store against the same store not persisted ----
  {
    step('the actions: the store that is not persisted');
    const plain = v.make(d);
    const plainRows = v.expected(n).rows;
    want.load(plain);
    // Each store's prices alternate between two values, followed in its own rows.
    let j = 0;
    const set = (x: Any, xs: Any[], id: number) => {
      bump(xs[id], want.base[id]);
      return x.setPrice(id, xs[id].price);
    };
    for (let run = 0; run < 3; run++) {
      step(`the actions: setPrice, round ${run}`);
      add('setPrice, no subscribers', `the same store, not persisted, ${v.key} fields`, perCall(now, () => set(plain, plainRows, ids[j++ % n]), RUNS));
      add('setPrice, no subscribers', XTR, perCall(now, () => set(s, rows, ids[j++ % n]), RUNS));
    }
    step('the actions: check the store that is not persisted');
    sameRows('the store that is not persisted, after the actions', v.fields, storeRows(plain), plainRows);
    step('the actions: flush');
    d.persist.flush(s);
    step('the actions: check the file');
    checkFile(d, v, 'after the actions', rows);
  }

  // ---- the reference: the same rows as JSON in its storage, from a Zustand store ----
  {
    step(`the reference: open ${d.ref.label}`);
    const storage = d.ref.open();
    step('the reference: a Zustand store');
    const z = d.ref.zustand(rows.map((r) => ({ ...r })));
    // Labelled by the size of the file the cold loads read (these rows carry the prices changed above, which are longer).
    const coldChars = JSON.stringify(v.expected(n).rows).length;
    const REF = refLabel(d, v, coldChars);
    for (let run = 0; run < RUNS; run++) {
      step(`the reference: save ${run}`);
      const m0 = d.memory();
      const t = now();
      storage.put(v.jsonKey, JSON.stringify(z.getState().items));
      add('save: JS thread busy', REF, now() - t);
      add('memory: before a save (MB)', REF, m0 / MB);
      add('memory: after the save (MB)', REF, d.memory() / MB);
    }
    step('the reference: check');
    const text = storage.get(v.jsonKey);
    if (text === undefined) fail('the reference kept nothing');
    sameRows(`the reference (${v.key} fields)`, v.fields, JSON.parse(text), rows);
    add('file size (KB)', REF, coldChars / 1024);
  }
  return s;
}

/** The save process: the cases of the four-field store, then of the six-field one; last, the files of the cold loads. */
export function runSave(d: PersistDeps): { rows: Row[]; info: string[] } {
  const n = d.n ?? 100000;
  const info: string[] = [];
  const acc = new Map<string, number[]>();
  const order: string[] = [];
  const add = (c: string, impl: string, v: number) => {
    const k = JSON.stringify([c, impl]);
    if (!acc.has(k)) {
      acc.set(k, []);
      order.push(k);
    }
    acc.get(k)!.push(v);
  };
  const stores = [VARIANTS['4'], VARIANTS['6']].map((v) => [v, saveCases(d, v, add)] as const);

  // ---- the files the cold processes load ----
  for (const [v, s] of stores) {
    d.step?.(`${v.key} fields: the file of the cold loads`);
    const fresh = v.expected(n);
    fresh.load(s);
    d.persist.flush(s);
    checkFile(d, v, 'the file of the cold loads', fresh.rows);
    d.ref.open().put(v.jsonKey, JSON.stringify(fresh.rows));
  }
  d.step?.('done');
  info.push(`save: every save read back and checked (${n} rows, 4 and 6 fields); the files of the cold loads written`);

  const out: Row[] = order.map((key) => {
    const [c, impl] = JSON.parse(key) as [string, string];
    return [c, impl, Number(median(acc.get(key)!).toPrecision(4))];
  });
  return { rows: out, info };
}

/**
 * Times the native files object's `read` from now on, without touching xtrjs: the app (metro.config.js) and the Mac
 * driver give xtrjs/store/persist the files.cjs of store/timed-files.cjs, which times `read` once this global is set. Call it
 * before the first persist of the process.
 */
function timeReads(now: () => number): { ms: number; bytes: number; calls: number } {
  const acc = { ms: 0, bytes: 0, calls: 0, now };
  (globalThis as Any).__persistbenchReads = acc;
  return acc;
}

/**
 * A cold process: `persist` (or the reference's read) first thing, timed, split into reading the file and the rest,
 * with the memory before and after; then the check of every row. `later` (3 s afterwards in the app, at once on the
 * Mac) adds the memory then.
 */
export function runLoad(d: PersistDeps, kind: 'xtr' | 'zustand', key: '4' | '6', t0: number): { rows: Row[]; info: string[]; later: () => void } {
  const { store, now } = d;
  const v = VARIANTS[key];
  const n = d.n ?? 100000;
  const out: [string, number][] = [];
  const emit = (c: string, x: number) => out.push([c, Number(x.toPrecision(4))]);
  const reads = kind === 'xtr' ? timeReads(now) : null;
  const m0 = d.memory();
  const h0 = d.heap();
  const p0 = d.peak();
  let got: () => Any[];
  let size: number;
  const t = now();
  if (kind === 'xtr') {
    const s = v.make(d);
    d.persist.persist(s, { name: v.name });
    const all = now() - t;
    emit('cold load', all);
    emit('cold load: reading the file', reads!.ms);
    emit('cold load: the rest', all - reads!.ms);
    if (store.__storePersist(s)?.load === undefined) fail('the store is not the native class: a Release build with the native code is needed');
    if (reads!.calls === 0) fail('the timed files object was not used: route ./files.cjs of xtrjs/store/persist to store/timed-files.cjs');
    if (reads!.bytes === 0) fail('persist read no file: run the save phase first');
    size = reads!.bytes;
    got = () => storeRows(s);
    (globalThis as Any).__persistbenchKeep = s;
  } else {
    const storage = d.ref.open();
    const text = storage.get(v.jsonKey);
    const tr = now() - t;
    if (text === undefined) fail('the reference has no data: run the save phase first');
    const z = d.ref.zustand(JSON.parse(text));
    const all = now() - t;
    emit('cold load', all);
    emit('cold load: reading the file', tr);
    emit('cold load: the rest', all - tr);
    size = text.length;
    got = () => z.getState().items;
    (globalThis as Any).__persistbenchKeep = z;
  }
  const m1 = d.memory();
  const h1 = d.heap();
  const p1 = d.peak();
  emit('process start to load start', t - t0);
  emit('memory: before loading (MB)', m0 / MB);
  emit('memory: right after loading (MB)', m1 / MB);
  emit('memory: peak before loading (MB)', p0 / MB);
  emit('memory: peak up to right after loading (MB)', p1 / MB);
  emit('Hermes heap: before loading (MB)', h0 / MB);
  emit('Hermes heap: right after loading (MB)', h1 / MB);
  const impl = kind === 'xtr' ? xtrLabel(v, size) : refLabel(d, v, size);
  const rows = (): Row[] => out.map(([c, x]) => [c, impl, x]);
  const result = { rows: [] as Row[], info: [`cold ${kind}, ${key} fields: ${n} rows checked`], later: () => {} };
  result.rows = rows();
  // `later` (3 s after the load in the app): the memory with nothing else done since the load, then the check, which
  // builds the expected rows and reads every row of the store into JavaScript, and the memory after it. A wrong load
  // throws there, before any row is printed.
  result.later = () => {
    emit('memory: 3 s after loading, before the check (MB)', d.memory() / MB);
    emit('Hermes heap: 3 s after loading, before the check (MB)', d.heap() / MB);
    emit('memory: peak up to 3 s after loading (MB)', d.peak() / MB);
    sameRows(`cold ${kind} (${key} fields)`, v.fields, got(), v.expected(n).rows);
    emit('memory: after the check, every row read into JS (MB)', d.memory() / MB);
    result.rows = rows();
  };
  return result;
}

/** The result line in pieces, as storeParts of model.ts, with PERSIST-PART. */
export function persistParts(line: string, size = 700): string[] {
  const pieces: string[] = [];
  for (let i = 0; i < line.length; ) {
    let e = Math.min(line.length, i + size);
    while (e < line.length && e > i + 1 && /\s/.test(line[e - 1])) e--;
    pieces.push(line.slice(i, e));
    i = e;
  }
  return pieces.map((t, i) => `PERSIST-PART ${i + 1}/${pieces.length} ${t}`);
}
