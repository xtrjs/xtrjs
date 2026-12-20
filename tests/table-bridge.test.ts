// Rows that cross the real bridge (packages/xtrjs/cpp/xtr_jsi.cpp) as frozen objects that are reused while the row's
// version has not changed (tests/fixtures/market.xtr.ts, Hermes 0.5 and 0.9, tests/bridge.ts). Within a subscription a
// row that did not change is the same object from one result to the next, and a list whose versions did not change is
// the same array; outside a subscription nothing is stored; the cache keeps the rows of the last two results of each
// reader, and nothing after the reader closes; a runtime destroyed with live subscriptions frees what the bridge held
// (under AddressSanitizer). Debug (the twin) and a Release build from another version of the file give the same rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';
import { linked, runner, runScript } from './bridge.ts';

const MARKET = fileURLToPath(new URL('./fixtures/market.xtr.ts', import.meta.url));
const SHAPES = fileURLToPath(new URL('./fixtures/rows-shapes.xtr.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];
const HOOKS = ['XTR_TEST_HOOKS'];

// What both builds must give, and what only the bridge does (N): arrays reused, nothing stored outside subscriptions.
const CONSOLE = `
const warns = [];
globalThis.console = { warn: (m) => warns.push(String(m)), log() {}, error() {} };
`;
const SCENARIO = `
const bridge = globalThis.__xtr.__rows;
const count = () => bridge.count();
function load(s, n) {
  const a = [];
  for (let i = 1; i <= n; i++) a.push({ id: i, name: 'c' + i, price: i });
  s.load(JSON.stringify(a));
}
const ROWS = Object.getPrototypeOf(store.__storeRows([]));
const isRows = (a) => Array.isArray(a) && Object.isFrozen(a) && Object.getPrototypeOf(a) === ROWS && a.every((r) => Object.isFrozen(r));
// Rows of b that are objects of a.
const kept = (a, b) => b.filter((r) => a.indexOf(r) !== -1).length;

// A patch of one row of the top 20 gives a new array with 19 of the same objects; a patch of a row outside it, the
// same array (natively) or an equal one (the twin), and no notice either way.
function identity(m) {
  const s = new m.Market();
  load(s, 30);
  const results = [], notes = [];
  const un = store.subscribe(s, (x) => { const r = x.top(20); results.push(r); return r; }, (v) => notes.push(v.length));
  s.setPrice(25, 1000);
  s.setPrice(5, 2);
  const [a, b, c] = results;
  const out = {
    runs: results.length, notes, rows: results.every(isRows), kept: kept(a, b), fresh: b.length - kept(a, b),
    top: b[0].id + ':' + b[0].price, filtered: isRows(b.filter((r) => r.price > 20)), sorted: isRows(b.sort((p, q) => p.price - q.price)),
    sameArray: c === b, keptAfter: kept(b, c),
  };
  un();
  return out;
}

// Calls of the same member in one run, and in later runs while its rows do not change.
function sameArray(m) {
  const s = new m.Market();
  load(s, 100);
  const ids = [7, 3, 50, 3];
  const seen = [];
  const un = store.subscribe(s, (x) => { const a = x.some(ids), b = x.some(ids), c = x.coin(3); seen.push([a, b, c]); return a.length; }, () => {});
  s.setPrice(99, 1);
  s.toggleCheap(); // another field: the selector does not run again
  s.setPrice(3, 4);
  const [r0, r1, r2] = seen;
  un();
  return {
    runs: seen.length, inRun: r0[0] === r0[1], acrossRuns: r1[0] === r0[0], rowAcross: r1[2] === r0[2] && r0[2] === r0[0][1],
    afterPatch: r2[0] !== r1[0], keptAfterPatch: kept(r1[0], r2[0]), coinIsNew: r2[2] !== r1[2] && r2[2] === r2[0][1] && r2[2].price === 4,
  };
}

// A selector that calls the same member twice with other arguments: each list that did not change is its same array.
function twice(m) {
  const s = new m.Market();
  load(s, 10);
  const seen = [];
  const un = store.subscribe(s, (x) => [x.some([1, 2]), x.some([3]), x.size], (v, p) => seen.push([v, p]));
  s.add(11, 'c11', 11);
  s.setPrice(3, 30);
  un();
  const [[v1, p1], [v2, p2]] = seen;
  return { notices: seen.length, first: v1[0] === p1[0], second: v1[1] === p1[1], afterPatch: [v2[0] === p2[0], v2[1] !== p2[1], kept(p2[1], v2[1])] };
}

// The lists kept per call shrink when a later run makes fewer calls: three picks, then one, then a run that reads one
// row (no list) or nothing from the bridge. Rows held: those of the last two runs, and each call's last list.
function fewerCalls(m) {
  const out = {};
  for (const last of ['row', 'nothing']) {
    const s = new m.Market();
    load(s, 10);
    const reader = store.__rowReader();
    const read = (f) => store.__observe(s, f, undefined, reader).get();
    read((x) => [x.some([1]), x.some([2]), x.some([3])]);
    const three = count();
    read((x) => x.some([4]));
    const one = count();
    read(last === 'row' ? (x) => x.coin(5) : (x) => x.size);
    out[last] = [three, one, count()];
    store.__closeReader(reader);
  }
  return out;
}

// Readers walking a table in pages: the bridge keeps the rows of the last two results of each reader (from the second
// page on, the 50 of this page and the 50 of the previous one; reading a page again builds nothing, so it turns nothing).
function paging(m) {
  const s = new m.Market();
  load(s, 10000);
  const reader = store.__rowReader();
  let max = 0, previous;
  let reused = 0;
  for (let p = 0; p < 200; p++) {
    const ids = [];
    for (let i = 0; i < 50; i++) ids.push(p * 50 + i + 1);
    const v = store.__observe(s, (x) => x.some(ids), undefined, reader).get();
    // The same page again with the same reader: the same array.
    if (store.__observe(s, (x) => x.some(ids), undefined, reader).get() === v) reused++;
    max = Math.max(max, count());
    previous = v;
  }
  const open = count();
  const id = reader.id;
  store.__closeReader(reader);
  const closed = count();
  // A closed id that reaches the bridge again (written by hand here) finds no rows and keeps none.
  const scope = new Int32Array(bridge.scope);
  const saved = [scope[0], scope[1]];
  scope[0] = id;
  scope[1] = 12345;
  s.some([1, 2, 3]);
  scope[0] = saved[0];
  scope[1] = saved[1];
  return { max, open, closed, reused, last: previous[49].id, afterClosedId: count() };
}

// Subscriptions that end: nothing left. Reads outside a subscription: new frozen objects, nothing stored. A member
// that declares the plain record: a new object JavaScript may change, never stored.
function lifetime(m) {
  const s = new m.Market();
  load(s, 40);
  const un1 = store.subscribe(s, (x) => x.top(20), () => {});
  const un2 = store.subscribe(s, (x) => x.coin(3), () => {});
  const open = count();
  un1();
  const one = count();
  un2();
  const a = s.coin(1), b = s.coin(1), all = s.all();
  const plain = s.plain(1), viaFn = m.coinOf(s, 1);
  return {
    open, one, closed: count(), outside: [a !== b, Object.isFrozen(a), isRows(all), all !== s.all(), all[0] !== a],
    plain: [Object.isFrozen(plain), Object.isFrozen(viaFn), plain !== s.plain(1)], stored: count(),
  };
}

// A selector that throws, and one that subscribes again while it runs: each leaves the reader that was active before.
function readers(m) {
  const s = new m.Market();
  load(s, 10);
  const c0 = count();
  let error = '';
  try { store.subscribe(s, (x) => { x.coin(1); throw new Error('boom'); }, () => {}); } catch (e) { error = e.message; }
  const afterThrow = count();
  s.coin(2);
  s.all();
  const outside = count();
  const inner = [], firsts = [];
  const outer = store.subscribe(s, (x) => {
    if (inner.length === 0) inner.push(store.subscribe(s, (y) => y.coin(2), () => {}));
    const r = x.coin(1);
    firsts.push(r);
    return r.price;
  }, () => {});
  const both = count();
  s.setPrice(3, 33);
  inner[0]();
  const one = count();
  outer();
  return { c0, error, afterThrow, outside, both, one, closed: count(), sameRow: firsts.length === 2 && firsts[0] === firsts[1] };
}

// A reader that nobody closes (a render React discards): the bridge drops its rows once the collector finds it.
function collected(m) {
  const s = new m.Market();
  load(s, 30);
  (function () { const r = store.__rowReader(); store.__observe(s, (x) => x.top(20), undefined, r).get(); })();
  const open = count();
  let tries = 0;
  const until = now() + 5e6;
  while (count() !== 0 && now() < until) {
    gc();
    tries++;
    s.top(1); // a call of the bridge: it drops what the collector found
  }
  return { open, after: count(), tries: tries > 0 };
}

const run = (f) => { try { return f(); } catch (e) { return 'error ' + e.message; } };
print(JSON.stringify({
  identity: [run(() => identity(J.market)), run(() => identity(N.market))],
  sameArray: run(() => sameArray(N.market)),
  sameArrayJ: run(() => sameArray(J.market)),
  twice: run(() => twice(N.market)),
  fewerCalls: run(() => fewerCalls(N.market)),
  paging: run(() => paging(N.market)),
  lifetime: run(() => lifetime(N.market)),
  readers: run(() => readers(N.market)),
  collected: run(() => collected(N.market)),
  warns,
}));
done();
`;

// Rows read before any reader exists (no subscription, no useStore), from a public member, a getter, an action and an
// exported function that takes the store; rows with optional, nullable, boolean, i32, literal and enum fields. Both
// builds give the same rows; natively nothing is stored until a subscription reads them, and then they are reused.
const SHAPES_SCENARIO = `
const bridge = globalThis.__xtr.__rows;
const ROWS = Object.getPrototypeOf(store.__storeRows([]));
const isRows = (a) => Array.isArray(a) && Object.isFrozen(a) && Object.getPrototypeOf(a) === ROWS && a.every((r) => Object.isFrozen(r));
const kept = (a, b) => b.filter((r) => a.indexOf(r) !== -1).length;
const DATA = [
  { id: 1, label: 'one', note: 'n1', weight: 2.5, owner: 'ann', done: false, kind: 'a', tier: 0, color: 'red' },
  { id: 2, label: 'two', owner: null, done: true, kind: 'b', tier: 10, color: 'blue' },
  { id: 3, label: 'three', weight: 9, owner: 'bo', done: false, kind: 'a', tier: 0, color: 'blue' },
];
// Each row: its keys in order, and for note and weight whether the key is there (-), undefined (u) or its type.
const show = (rs) => ({
  rows: isRows(rs),
  keys: rs.map((r) => Object.keys(r).join(',')),
  optional: rs.map((r) => ['note', 'weight', 'owner'].map((k) => (!(k in r) ? '-' : r[k] === undefined ? 'u' : r[k] === null ? 'n' : typeof r[k])).join('')),
  values: rs.map((r) => JSON.stringify(Object.entries(r))),
});
function shapes(m) {
  const b = new m.Board();
  b.load(JSON.stringify(DATA));
  b.add(4, undefined, undefined, null);
  b.add(5, 'x', 7, 'cy');
  const stored = () => (bridge === undefined ? 0 : bridge.count());
  const out = { all: show(b.all()), open: show(b.open), heavy: show(m.heavy(b, 3)), finish: show(b.finish(3)), stored: stored() };
  const seen = [];
  const un = store.subscribe(b, (x) => { const r = x.all(); seen.push(r); return r; }, () => {});
  b.rename(1, 'uno');
  out.subscribed = [seen.length, kept(seen[0], seen[1]), seen[1][0] !== seen[0][0], seen[1][0].label];
  un();
  out.closed = stored();
  return out;
}
const run = (f) => { try { return f(); } catch (e) { return 'error ' + e.message; } };
// The native build first: a reader of the twin must not be what makes the native rows work.
const nativeModule = N['rows-shapes'];
print(JSON.stringify({ native: nativeModule.__xtrN === true, n: run(() => shapes(nativeModule)), j: run(() => shapes(J['rows-shapes'])), warns }));
done();
`;

// The order of an app: xtrjs/store is evaluated before __xtr exists, which the first .xtr.ts module installs (here
// through a stand-in for the TurboModule; the harness installed it before the script). A reader made then gets its id
// once the bridge is there.
const CORE_FIRST = `
const installed = globalThis.__xtr;
delete globalThis.__xtr;
globalThis.__turboModuleProxy = (name) => (name === 'Xtr' ? { install() { globalThis.__xtr = installed; } } : null);
`;
const EARLY_READER = `
const early = store.__rowReader();
const earlyId = early.id;
`;
const AFTER_EARLY = `
const em = new N['rows-shapes'].Board();
em.load(JSON.stringify([{ id: 1, label: 'one', owner: null, done: false, kind: 'a', tier: 0, color: 'red' }]));
const e1 = store.__observe(em, (x) => x.all(), undefined, early).get();
em.add(2, undefined, undefined, null);
const e2 = store.__observe(em, (x) => x.all(), undefined, early).get();
const held = __xtr.__rows.count(), laterId = early.id > 0;
store.__closeReader(early);
print(JSON.stringify({ earlyId, laterId, kept: e2[0] === e1[0], held, closed: __xtr.__rows.count() }));
`;

function shapesRun(v: string, order: 'bridge first' | 'core first'): any {
  const linkedText = linked([SHAPES]);
  const script =
    order === 'bridge first'
      ? CONSOLE + linkedText + SHAPES_SCENARIO
      : CONSOLE + CORE_FIRST + linkedText.replace('\nconst N = ', `\n${EARLY_READER}const N = `) + AFTER_EARLY + SHAPES_SCENARIO;
  return runScript(runner([SHAPES], v, { defines: HOOKS }), script).trim().split('\n').map((l) => JSON.parse(l));
}

for (const v of VERSIONS) {
  const skip = hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)`;

  test(`table rows in Hermes ${v}: a row that did not change keeps its object within a subscription, in both builds`, { skip }, () => {
    const r = JSON.parse(runScript(runner([MARKET], v, { defines: HOOKS }), CONSOLE + linked([MARKET]) + SCENARIO).trim().split('\n').pop()!);
    const expected = { runs: 3, notes: [20], rows: true, kept: 19, fresh: 1, top: '25:1000', filtered: true, sorted: true, keptAfter: 20 };
    const [j, n] = r.identity;
    assert.deepEqual({ ...j, sameArray: undefined }, { ...expected, sameArray: undefined });
    assert.deepEqual(n, { ...expected, sameArray: true });
    assert.deepEqual(r.warns, []);
  });

  test(`table rows in Hermes ${v}: the same array while no version changed; nothing stored outside a subscription`, { skip }, () => {
    const r = JSON.parse(runScript(runner([MARKET], v, { defines: HOOKS }), CONSOLE + linked([MARKET]) + SCENARIO).trim().split('\n').pop()!);
    assert.deepEqual(r.sameArray, { runs: 3, inRun: true, acrossRuns: true, rowAcross: true, afterPatch: true, keptAfterPatch: 2, coinIsNew: true });
    // The twin: new arrays, the same row objects.
    assert.deepEqual(r.sameArrayJ, { runs: 3, inRun: false, acrossRuns: false, rowAcross: true, afterPatch: true, keptAfterPatch: 2, coinIsNew: true });
    // Found by tests/table-diff.test.ts: the bridge kept one last list per member, so the second call replaced the first.
    assert.deepEqual(r.twice, { notices: 2, first: true, second: true, afterPatch: [true, true, 0] });
    // After one call, the lists of the second and third calls go at the next run that reads a row; a run that reads
    // nothing from the bridge cannot drop them (that would cost a call into native code per selector run).
    assert.deepEqual(r.fewerCalls, { row: [3, 4, 2], nothing: [3, 4, 4] });
    assert.deepEqual(r.lifetime, { open: 21, one: 1, closed: 0, outside: [true, true, true, true, true], plain: [false, false, true], stored: 0 });
  });

  test(`table rows in Hermes ${v}: walking 10 000 rows in pages of 50 keeps at most 100; closing the reader, none`, { skip }, () => {
    const r = JSON.parse(runScript(runner([MARKET], v, { defines: HOOKS }), CONSOLE + linked([MARKET]) + SCENARIO).trim().split('\n').pop()!);
    assert.equal(typeof r.paging, 'object', String(r.paging));
    assert.deepEqual(r.paging, { max: 100, open: 100, closed: 0, reused: 200, last: 10000, afterClosedId: 0 });
  });

  test(`table rows in Hermes ${v}: nested and failing selectors leave the reader that was active; a forgotten reader is dropped`, { skip }, () => {
    const r = JSON.parse(runScript(runner([MARKET], v, { defines: HOOKS }), CONSOLE + linked([MARKET]) + SCENARIO).trim().split('\n').pop()!);
    assert.deepEqual(r.readers, { c0: 0, error: 'boom', afterThrow: 0, outside: 0, both: 2, one: 1, closed: 0, sameRow: true });
    assert.deepEqual(r.collected, { open: 20, after: 0, tries: true });
  });

  test(`table rows in Hermes ${v}: a Release build from another version of the file uses the twin, with the same rows`, { skip }, () => {
    const script = CONSOLE + linked([MARKET], { [MARKET]: readFileSync(MARKET, 'utf8') + '// another version\n' }) + SCENARIO;
    const r = JSON.parse(runScript(runner([MARKET], v, { defines: HOOKS }), script).trim().split('\n').pop()!);
    assert.deepEqual(r.identity[1], r.identity[0]);
    assert.deepEqual(r.sameArray, r.sameArrayJ);
  });

  for (const order of ['bridge first', 'core first'] as const) {
    test(`table rows in Hermes ${v} (${order}): rows without any reader, from a member, a getter, an action and a function; every kind of field`, { skip }, () => {
      const lines = shapesRun(v, order);
      const r = lines[lines.length - 1];
      assert.equal(r.native, true);
      assert.equal(typeof r.n, 'object', String(r.n));
      assert.equal(typeof r.j, 'object', String(r.j));
      const keys = 'id,label,note,weight,owner,done,kind,tier,color';
      assert.deepEqual(r.n.all.keys, [keys, keys, keys, keys, keys]);
      // A missing optional field is an own property set to undefined, in both builds; null stays null.
      assert.deepEqual(r.n.all.optional, ['stringnumberstring', 'uun', 'unumberstring', 'uun', 'stringnumberstring']);
      assert.deepEqual(r.n.all.values[1], JSON.stringify(Object.entries({ id: 2, label: 'two', note: undefined, weight: undefined, owner: null, done: true, kind: 'b', tier: 10, color: 'blue' })));
      assert.deepEqual([r.n.open.rows, r.n.open.values.length, r.n.heavy.values.length, r.n.finish.values.length], [true, 4, 2, 2]);
      // Nothing stored until a subscription; then the rows that did not change are the same objects.
      assert.deepEqual([r.n.stored, r.n.subscribed, r.n.closed], [0, [2, 4, true, 'uno'], 0]);
      assert.deepEqual({ ...r.j, stored: 0, closed: 0 }, { ...r.n, stored: 0, closed: 0 });
      if (order === 'core first') assert.deepEqual(lines[0], { earlyId: 0, laterId: true, kept: true, held: 2, closed: 0 });
      assert.deepEqual(r.warns, []);
    });
  }

  // Point 4 of the design: a runtime destroyed (a reload) with live subscriptions, open readers and rows in the cache.
  // The values the bridge held are released while the runtime is destroyed (AddressSanitizer: no use after free), and
  // the next runtime starts with none.
  test(`table rows in Hermes ${v}: a runtime destroyed with live subscriptions frees the cache, under AddressSanitizer`, { skip }, () => {
    const bin = runner([MARKET], v, { san: 'address', defines: HOOKS });
    const dir = mkdtempSync(join(tmpdir(), 'xtr-table-bridge-'));
    const first = join(dir, 'first.js');
    const reload = join(dir, 'reload.js');
    // Rows held when the runtime is destroyed, per reader (two generations and the last list of each, see RowScope): the
    // patch moves row ROWS (the most expensive) out of the top TOP (TOP rows now + its old version), and gives all() a
    // new version of it (ROWS + 1); coin(7) keeps its row; the reader's page, its PAGE rows.
    const ROWS = 300, TOP = 20, PAGE = 3;
    const held = TOP + 1 + (ROWS + 1) + 1 + PAGE;
    const live = `
const s = new N.market.Market();
s.load(JSON.stringify(Array.from({ length: ${ROWS} }, (_, i) => ({ id: i + 1, name: 'n' + i, price: i }))));
// Rows before any reader exists: the runtime has just started (also after the reload).
const before = s.all().length;
const subs = [store.subscribe(s, (x) => x.top(${TOP}), () => {}), store.subscribe(s, (x) => x.all(), () => {}), store.subscribe(s, (x) => x.coin(7), () => {})];
const reader = store.__rowReader();
store.__observe(s, (x) => x.some(Array.from({ length: ${PAGE} }, (_, i) => i + 1)), undefined, reader).get();
s.setPrice(${ROWS}, -1);
print('live', before, __xtr.__rows.count(), rowsHeld() > 0);
done();
`;
    writeFileSync(first, linked([MARKET]) + live);
    writeFileSync(reload, `print('reload', rowsHeld());\n${linked([MARKET])}${live}`);
    const r = spawnSync(bin, [first, reload], { encoding: 'utf8', env: { ...process.env, ASAN_OPTIONS: 'detect_container_overflow=0' } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!/AddressSanitizer/.test(r.stderr), r.stderr);
    const line = `live ${ROWS} ${held} true\n`;
    assert.equal(r.stdout, `${line}=== runtime 2\nreload 0\n${line}`);
  });
}
