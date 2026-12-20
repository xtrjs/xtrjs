// `useStore` (xtrjs/react): a component repaints when the result of its selector changes, and only then; an inline
// selector that builds a new array does not loop; an equal result keeps its object; nothing stays subscribed after
// unmounting. With react-test-renderer and `act`, over a hand-made store class like the one of store-core.test.ts.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { Store, __storeClass, __storeTable } from '../packages/xtrjs/store/index.cjs';
import { useStore } from '../packages/xtrjs/react/index.cjs';

const require = createRequire(import.meta.url);
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act, createElement: h, StrictMode, Suspense, useState, useLayoutEffect } = React;

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// React reports problems through console.error. Any message fails the test, except the one react-test-renderer prints
// about its own deprecation.
const DEPRECATED = /react-test-renderer is deprecated/;
const original = console.error;
let errors: unknown[][] = [];
beforeEach(() => {
  errors = [];
  console.error = (...args: unknown[]) => {
    if (!DEPRECATED.test(String(args[0]))) errors.push(args);
  };
});
afterEach(() => {
  console.error = original;
  assert.deepEqual(errors, [], 'React logged an error');
});

function make() {
  class Market extends (Store as any) {
    #n = 0; #label = 'a';
    get n() { return this.#n; }
    get label() { return this.#label; }
    inc() { this.#n++; }
    rename(s: string) { this.#label = s; }
  }
  return __storeClass(Market, {
    'get:n': [1, 0, 0], 'get:label': [2, 0, 0], 'm:inc': [1, 1, 1], 'm:rename': [0, 2, 1],
  }) as any;
}

function mount(element: unknown, options?: object) {
  let r: any;
  act(() => { r = TestRenderer.create(element, options); });
  return r;
}

test('repaints with the new value after an action', () => {
  const m = new (make())();
  function Count() { return String(useStore(m, (s: any) => s.n)); }
  const r = mount(h(Count));
  assert.equal(r.toJSON(), '0');
  act(() => m.inc());
  assert.equal(r.toJSON(), '1');
  act(() => r.unmount());
});

test('does not render again when another field changes', () => {
  const m = new (make())(); let renders = 0;
  const n = (s: any) => s.n;
  function Count() { renders++; return String(useStore(m, n)); }
  const r = mount(h(Count));
  act(() => m.rename('b'));
  assert.equal(renders, 1);
  act(() => r.unmount());
});

test('an inline selector that returns a new array every time does not loop', () => {
  const m = new (make())(); let renders = 0;
  function Pair() { renders++; return String(useStore(m, (s: any) => [s.n])); }
  const r = mount(h(Pair));
  assert.equal(renders, 1);
  act(() => m.inc());
  assert.equal(renders, 2);
  assert.equal(r.toJSON(), '1');
  act(() => r.unmount());
});

test('an equal result keeps the same object between renders', () => {
  const m = new (make())(), seen: unknown[] = [];
  let force = () => {};
  function Pair() { const v = useStore(m, (s: any) => [s.n]); seen.push(v); return null; }
  function Parent() {
    const [k, setK] = useState(0);
    force = () => setK(k + 1);
    return h(Pair, { k });
  }
  const r = mount(h(Parent));
  act(() => force());
  assert.equal(seen.length, 2);
  assert.equal(seen[1], seen[0]);
  act(() => m.inc());
  assert.deepEqual(seen.at(-1), [1]);
  act(() => r.unmount());
});

// A store over a table: what leaves it is a frozen Rows, which still sorts (into a new list) outside the store.
function makeTable() {
  const Coins = __storeTable(['id', 'price'], 'id', ['id']) as any;
  class Market extends (Store as any) {
    #coins = new Coins('id');
    all() { return this.#coins.rows(); }
    put(id: number, price: number) { this.#coins.set({ id, price }); }
  }
  return __storeClass(Market, { 'm:all': [1, 0, 0], 'm:put': [1, 1, 1] }) as any;
}

test('an inline selector that sorts a Rows outside the store: no loop, the same object while equal', () => {
  const m = new (makeTable())(), seen: unknown[] = [];
  m.put(1, 5); m.put(2, 9);
  const byPrice = (a: any, b: any) => b.price - a.price;
  let force = () => {};
  function Top() {
    const v = useStore(m, (s: any) => s.all().sort(byPrice));
    seen.push(v);
    return (v as any[]).map((c) => c.id).join();
  }
  function Parent() {
    const [k, setK] = useState(0);
    force = () => setK(k + 1);
    return h(Top, { k });
  }
  const r = mount(h(Parent));
  assert.equal(r.toJSON(), '2,1');
  act(() => force());
  act(() => m.put(1, 5)); // the same row again: an equal result
  assert.equal(seen.length, 2);
  assert.equal(seen[1], seen[0]);
  act(() => m.put(1, 20));
  assert.equal(r.toJSON(), '1,2');
  assert.equal(seen.length, 3);
  act(() => r.unmount());
});

test('a selector that depends on props uses the latest one', () => {
  const m = new (make())();
  function Times({ k }: { k: number }) { return String(useStore(m, (s: any) => s.n * k)); }
  m.inc();
  const r = mount(h(Times, { k: 2 }));
  assert.equal(r.toJSON(), '2');
  act(() => r.update(h(Times, { k: 3 })));
  assert.equal(r.toJSON(), '3');
  act(() => m.inc());
  assert.equal(r.toJSON(), '6');
  act(() => r.unmount());
});

test('after unmounting, an action notifies nobody and does not throw', () => {
  const m = new (make())(); let runs = 0;
  const n = (s: any) => (runs++, s.n);
  function Count() { return String(useStore(m, n)); }
  const r = mount(h(Count));
  act(() => r.unmount());
  runs = 0;
  m.inc();
  assert.equal(runs, 0); // no subscriber is left to run the selector
});

test('works in StrictMode', () => {
  const m = new (make())(); let runs = 0;
  const n = (s: any) => (runs++, s.n);
  function Count() { return String(useStore(m, n)); }
  const r = mount(h(StrictMode, null, h(Count)));
  assert.equal(r.toJSON(), '0');
  act(() => m.inc());
  assert.equal(r.toJSON(), '1');
  act(() => r.unmount());
  runs = 0;
  m.inc();
  assert.equal(runs, 0);
});

test('an action between the render and the subscription shows the latest value', () => {
  const m = new (make())();
  function Count() { return String(useStore(m, (s: any) => s.n)); }
  // A layout effect runs after the render and before the passive effect in which useSyncExternalStore subscribes.
  function Early() { useLayoutEffect(() => { m.inc(); }, []); return null; }
  const r = mount([h(Count, { key: 'c' }), h(Early, { key: 'e' })]);
  assert.equal(r.toJSON(), '1');
  act(() => r.unmount());
});

test('a render that React discards: the screen ends with the latest value', async () => {
  const m = new (make())(), steps: number[] = []; let ready = false, resolve = () => {}, go = () => {};
  const gate = new Promise<void>((r) => { resolve = r; });
  function Count({ step }: { step: number }) { steps.push(step); return `${step}:${useStore(m, (s: any) => [s.n])[0]}`; }
  function Gate({ step }: { step: number }) { if (step === 1 && !ready) throw gate; return null; }
  function App() {
    const [step, setStep] = useState(0);
    go = () => React.startTransition(() => setStep(1));
    return [h(Count, { key: 'c', step }), h(Gate, { key: 'g', step })];
  }
  let r: any;
  await act(async () => { r = TestRenderer.create(h(App), { unstable_isConcurrent: true }); });
  assert.equal(r.toJSON(), '0:0');
  // The transition renders Count again and suspends: React keeps the committed screen and drops that render.
  await act(async () => { go(); });
  assert.ok(steps.includes(1), 'the transition rendered Count');
  assert.equal(r.toJSON(), '0:0');
  await act(async () => { m.inc(); });
  assert.equal(r.toJSON(), '0:1');
  await act(async () => { ready = true; resolve(); });
  assert.equal(r.toJSON(), '1:1');
  act(() => r.unmount());
});

test('a new store prop: its changes repaint, and the old store\'s do not', () => {
  const C = make(), a = new C(), b = new C(); let renders = 0;
  function Count({ m }: { m: any }) { renders++; return String(useStore(m, (s: any) => s.n)); }
  b.inc();
  const r = mount(h(Count, { m: a }));
  assert.equal(r.toJSON(), '0');
  act(() => r.update(h(Count, { m: b })));
  assert.equal(r.toJSON(), '1');
  renders = 0;
  act(() => a.inc());
  assert.equal(renders, 0);
  act(() => b.inc());
  assert.deepEqual([r.toJSON(), renders], ['2', 1]);
  act(() => r.unmount());
});

// Items by id: a parent shows one child per item, and each child selects its item by id (it throws if it is missing).
function makeList() {
  class List extends (Store as any) {
    #items = new Map<number, string>([[1, 'a'], [2, 'b']]);
    ids() { return [...this.#items.keys()]; }
    name(id: number) { const v = this.#items.get(id); if (v === undefined) throw new Error(`no item ${id}`); return v; }
    remove(id: number) { this.#items.delete(id); }
    rename(id: number, s: string) { this.#items.set(id, s); }
  }
  return __storeClass(List, { 'm:ids': [1, 0, 0], 'm:name': [1, 0, 0], 'm:remove': [1, 1, 1], 'm:rename': [1, 1, 1] }) as any;
}

class Boundary extends React.Component {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  render() { return this.state.error ? `caught: ${(this.state.error as Error).message}` : (this.props as any).children; }
}

// React reports an error that a boundary caught through console.error: the test expects it and removes it.
function expectCaught(message: RegExp) {
  const i = errors.findIndex((args) => args.some((a) => message.test(String((a as Error)?.message ?? a))));
  assert.ok(i >= 0, 'React did not report the caught error');
  errors = errors.filter((args) => !args.some((a) => message.test(String((a as Error)?.message ?? a))));
}

test('a child whose item an action removes disappears, without an error boundary and without the action throwing', () => {
  const l = new (makeList())(); let firstRenders = 0;
  function Item({ id }: { id: number }) { if (id === 1) firstRenders++; return useStore(l, (s: any) => s.name(id)); }
  function Items() { return useStore(l, (s: any) => s.ids()).map((id: number) => h(Item, { key: id, id })); }
  // The children subscribe before the parent (effects run child first), so they are notified first.
  const r = mount(h(Boundary, null, h(Items)));
  assert.deepEqual(r.toJSON(), ['a', 'b']);
  act(() => l.remove(1));
  assert.equal(r.toJSON(), 'b');
  assert.equal(firstRenders, 1); // the removed child is unmounted without rendering again
  act(() => r.unmount());
});

test('a selector that really fails reaches the error boundary, and the action does not throw', () => {
  const l = new (makeList())();
  function Item() { return useStore(l, (s: any) => s.name(1)); }
  const r = mount(h(Boundary, null, h(Item)));
  assert.equal(r.toJSON(), 'a');
  act(() => l.remove(1));
  assert.equal(r.toJSON(), 'caught: no item 1');
  expectCaught(/no item 1/);
  act(() => r.unmount());
});

/** tests/fixtures/store-reads.xtr.ts as Debug runs it (its stores connected), with this file's `xtrjs/store`. */
async function reads(): Promise<any> {
  const file = fileURLToPath(new URL('./fixtures/store-reads.xtr.ts', import.meta.url));
  const core = JSON.stringify(new URL('../packages/xtrjs/store/index.cjs', import.meta.url).href);
  const out = transformSource(file, readFileSync(file, 'utf8'), { dev: true })!.replaceAll("'xtrjs/store'", core);
  const mod = join(mkdtempSync(join(tmpdir(), 'xtr-react-')), 'store-reads.mts');
  writeFileSync(mod, out);
  return import(pathToFileURL(mod).href);
}

test('a component that reads a getter over records next to its selector renders once per change', async () => {
  const { Shop } = await reads();
  const shop = new Shop();
  shop.add(1, 2);
  let renders = 0;
  // `total` sums the records; `cheapest` passes them to a function, so its reads stay in doubt (a write that changes nothing).
  function List() {
    const items = useStore(shop, (s: any) => s.items());
    renders++;
    return `${items.length} items, total ${shop.total}, cheapest ${shop.cheapest}`;
  }
  const r = mount(h(List));
  act(() => shop.add(2, 3));
  assert.deepEqual([r.toJSON(), renders], ['2 items, total 5, cheapest 2', 2]);
  act(() => r.unmount());
});

// Last in this file: the core stays attached to the bridge it finds first, here a stand-in for __xtr.__rows that
// records the readers it opens and closes.
type FakeRows = { reading: Int32Array; opened: number[]; closed: number[] };
let fake: FakeRows | undefined;
function fakeRows(): FakeRows {
  if (fake) return fake;
  const scope = new ArrayBuffer(8);
  const f: FakeRows = { reading: new Int32Array(scope), opened: [], closed: [] };
  let next = 0;
  (globalThis as any).__xtr = { __rows: { scope, open() { f.opened.push(++next); return next; }, close(id: number) { f.closed.push(id); }, count: () => 0 } };
  return (fake = f);
}
const microtasks = () => new Promise((r) => setImmediate(r));

test('an inline selector reads rows with one reader per component: the same in every render, closed on unmount', async () => {
  const f = fakeRows();
  const m = new (make())();
  const seen: number[] = [];
  function Count({ k }: { k: number }) { return String(useStore(m, (s: any) => (seen.push(f.reading[0]), s.n + k))); }
  const r = mount(h(Count, { k: 0 }));
  act(() => m.inc());
  act(() => r.update(h(Count, { k: 1 })));
  act(() => m.inc());
  assert.equal(r.toJSON(), '3');
  await microtasks();
  const id = seen[0];
  // Every run of the selector (renders with a new inline selector, and notices) read as the component's reader.
  assert.ok(seen.length >= 4, String(seen));
  assert.deepEqual([...new Set(seen)], [id]);
  assert.ok(id > 0 && f.opened.includes(id) && !f.closed.includes(id));
  act(() => r.unmount());
  await microtasks();
  assert.deepEqual([f.closed.filter((x) => x === id).length, f.reading[0]], [1, 0]);
});

test('StrictMode runs the effects twice: the reader stays open while the component is mounted, and closes once on unmount', async () => {
  const f = fakeRows();
  const m = new (make())();
  const seen: number[] = [];
  function Count() { return String(useStore(m, (s: any) => (seen.push(f.reading[0]), s.n))); }
  const r = mount(h(StrictMode, null, h(Count)));
  await microtasks();
  // The reader of the render React committed, before the effects ran twice.
  const id = seen[seen.length - 1];
  const opens = f.opened.length;
  act(() => m.inc());
  await microtasks();
  act(() => m.inc());
  assert.equal(r.toJSON(), '2');
  // The notices read as that same reader (its rows kept), nobody closed it, and no reader was opened in its place.
  assert.ok(id > 0, String(seen));
  assert.deepEqual(seen.slice(-2), [id, id]);
  assert.equal(f.closed.includes(id), false, JSON.stringify(f));
  assert.equal(f.opened.length, opens, JSON.stringify(f));
  act(() => r.unmount());
  await microtasks();
  assert.equal(f.closed.filter((x) => x === id).length, 1, JSON.stringify(f));
});
