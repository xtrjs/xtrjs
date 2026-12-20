// Stores through the real bridge (packages/xtrjs/cpp/xtr_jsi.cpp) in Hermes 0.5 and 0.9 (tests/bridge.ts): the same
// scenario in Debug (`J`, the JavaScript of tests/fixtures/store.xtr.ts with its stores connected) and in Release (`N`, the
// wrapper over the crate's native code), with the same `xtrjs/store`, gives the same notices, errors and values. Also a
// store from another *.xtr.ts file taken by an exported function, and a Release build from another version of the file.
// And the text of the module: a file without stores does not change, and a store keeps the lines of its file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';
import { linked, runner, runScript } from './bridge.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';

const STORE = fileURLToPath(new URL('./fixtures/store.xtr.ts', import.meta.url));
const USES = fileURLToPath(new URL('./fixtures/store-uses.xtr.ts', import.meta.url));
const STATE = fileURLToPath(new URL('./fixtures/state.ts', import.meta.url));
const READS = fileURLToPath(new URL('./fixtures/store-reads.xtr.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

const EXPECTED = [
  'count 0>1', 'summary 2,1', 'count 1>3', 'summary 8,3', 'label y', 'count 3>4', 'summary 7,4', 'RangeError negative',
  'count 4>7', 'summary 10,7', 'summary 10,8', '[xtr] Cart.add changes the store: a selector only reads', 'TypeError', 0, true, 'add', 1, 7,
];

// Counts the calls to some registry functions: N calls them only when it uses the native code. And keeps the warnings.
const COUNT = `
const warnings = [];
globalThis.console = { warn: (m) => warnings.push(String(m)), log() {}, error() {} };
const calls = {};
// forEach, not for…of: Hermes shares one \`const\` binding between the iterations' closures.
['Cart__add', 'fill', 'addAll'].forEach((k) => {
  const f = globalThis.__xtr[k];
  calls[k] = 0;
  globalThis.__xtr[k] = function () { calls[k]++; return f.apply(this, arguments); };
});
`;

const SCENARIO = `
function scenario(m, store) {
  const out = [], c = new m.Cart('x');
  store.subscribe(c, (s) => s.count, (v, p) => out.push(\`count \${p}>\${v}\`));
  store.subscribe(c, (s) => s.summary(), (v) => out.push(\`summary \${v.join()}\`));
  store.subscribe(c, (s) => s.label, (v) => out.push(\`label \${v}\`));
  c.add(2); c.addTwo(3); c.label = 'x'; c.label = 'y';
  try { c.addOrFail(-1); } catch (e) { out.push(\`\${e.name} \${e.message}\`); }
  m.fill(c, 3);
  c.pad();
  try { store.subscribe(c, (s) => s.add(1), () => {}); } catch (e) { out.push(e.message); }
  try { const add = c.add; add(1); } catch (e) { out.push(e.name); }
  out.push(Object.keys(c).length, c instanceof store.Store, c.add.name, c.add.length, c.count);
  return out;
}
// A store of store.xtr.ts taken by an exported function of store-uses.xtr.ts: one notice for the whole call.
function across(a, b, store) {
  const out = [], c = new a.Cart('x');
  store.subscribe(c, (s) => s.count, (v, p) => out.push(\`count \${p}>\${v}\`));
  b.addAll(c, new Float64Array([1, 2, 3]));
  out.push(c.count, c.total());
  return out;
}
// A JavaScript subclass of the store: inherited members still notify, and its own method that calls two of them is not
// one action (two notices).
function subclass(m, store) {
  class Sub extends m.Cart { twice(p) { this.add(p); this.add(p); } }
  const out = [], c = new Sub('s');
  store.subscribe(c, (s) => s.count, (v, p) => out.push(\`count \${p}>\${v}\`));
  c.add(1); c.twice(2); c.label = 't';
  out.push(c.count, c.total(), c.label, c.summary().join(), c instanceof m.Cart, c instanceof store.Store);
  return out;
}
function wrongArray(b) {
  const c = new N.store.Cart('x');
  try { b.addAll(c, [1, 2]); return 'no error'; } catch (e) { return e.message; }
}
const before = Object.assign({}, calls);
print(JSON.stringify({
  J: scenario(J.store, store),
  Jcalls: [calls.Cart__add - before.Cart__add, calls.fill - before.fill],
  N: scenario(N.store, store),
  Ncalls: [calls.Cart__add - before.Cart__add, calls.fill - before.fill],
  acrossJ: across(J.store, J['store-uses'], store),
  acrossN: across(N.store, N['store-uses'], store),
  addAll: calls.addAll,
  subJ: subclass(J.store, store),
  subN: subclass(N.store, store),
  wrongArray: wrongArray(N['store-uses']),
  // The bridge's cache of typed-array constructors (made by addAll's Float64Array) hides from enumeration.
  arrayCache: [typeof globalThis.__xtrArrayCache, Object.keys(globalThis).includes('__xtrArrayCache')],
  warnings,
}));
done();
`;

type Result = { J: unknown[]; Jcalls: number[]; N: unknown[]; Ncalls: number[]; acrossJ: unknown[]; acrossN: unknown[]; subJ: unknown[]; subN: unknown[]; addAll: number; wrongArray: string; arrayCache: unknown[]; warnings: string[] };

function play(version: string, release: Record<string, string> = {}): Result {
  const out = runScript(runner([STORE, USES], version), COUNT + linked([STORE, USES], release) + SCENARIO);
  return JSON.parse(out.trim().split('\n').pop()!) as Result;
}

for (const v of VERSIONS) {
  const skip = hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)`;

  test(`stores in Hermes ${v}: Debug and Release give the same notices, errors and values; Release runs natively`, { skip }, () => {
    const r = play(v);
    assert.deepEqual(r.J, EXPECTED);
    assert.deepEqual(r.N, EXPECTED);
    // Debug never calls the native code. Release calls Cart__add from the class's prototype (`c.add(2)`, and the
    // detached `add(1)`, which the bridge rejects; addTwo, addOrFail and fill call it inside Rust) and `fill`.
    assert.deepEqual(r.Jcalls, [0, 0]);
    assert.deepEqual(r.Ncalls, [2, 1]);
    assert.deepEqual(r.warnings, []);
  });

  test(`stores in Hermes ${v}: an exported function that takes a store of another file notifies once, in both builds`, { skip }, () => {
    const r = play(v);
    assert.deepEqual(r.acrossJ, ['count 0>3', 3, 6]);
    assert.deepEqual(r.acrossN, ['count 0>3', 3, 6]);
    assert.equal(r.addAll, 1); // the native addAll (counted before the wrong array)
    // A wrong typed array (readArray in cpp/xtr_jsi.cpp).
    assert.equal(r.wrongArray, '__xtr.addAll: "xs" must be a Float64Array');
    assert.deepEqual(r.arrayCache, ['object', false]);
  });

  test(`stores in Hermes ${v}: a JavaScript subclass of a store notifies and inherits its members, in both builds`, { skip }, () => {
    const r = play(v);
    const expected = ['count 0>1', 'count 1>2', 'count 2>3', 3, 5, 't', '5,3', true, true];
    assert.deepEqual(r.subJ, expected);
    assert.deepEqual(r.subN, expected);
  });

  test(`stores in Hermes ${v}: a Release build from another version of the file uses JavaScript, with the same results`, { skip }, () => {
    const r = play(v, { [STORE]: readFileSync(STORE, 'utf8') + '// another version\n' });
    assert.deepEqual(r.N, EXPECTED);
    assert.deepEqual(r.Ncalls, [0, 0]);
    assert.deepEqual(r.acrossN, ['count 0>3', 3, 6]);
    // store-uses.xtr.ts imports the changed file: its fingerprint changes too, so its addAll is JavaScript as well.
    assert.equal(r.addAll, 0);
    assert.ok(r.warnings.some((w) => w.includes('store.xtr.ts') && w.includes('another version')), r.warnings.join('\n'));
  });
}

// Reads that notify nobody, and what a selector may call (tests/fixtures/store-reads.xtr.ts).
const READS_SCENARIO = `
globalThis.console = { warn: (m) => print('WARN ' + m), log() {}, error() {} };
// A listener that reads a getter over records (total) and a member whose reads stay in doubt (cheapest), with a selector
// that returns new records each time: one call per real change, and reading them alone notifies nobody.
function shop(m) {
  const out = [], s = new m.Shop();
  let calls = 0;
  store.subscribe(s, (x) => x.items(), (v) => { calls++; out.push('items ' + v.length + ' total ' + s.total + ' cheapest ' + s.cheapest); });
  s.add(1, 2);
  s.add(2, 3);
  out.push('calls ' + calls);
  calls = 0;
  out.push('total ' + s.total, 'cheapest ' + s.cheapest, 'calls ' + calls);
  return out;
}
// In a selector: a function that surely writes the store (also through another) throws before it runs; a member or a
// function whose writes are not sure runs and notifies nobody. Outside selectors, nested calls give one notice.
function counter(m) {
  const out = [], c = new m.Counter();
  store.subscribe(c, (x) => x.n, (v, p) => out.push('n ' + p + '>' + v));
  [['bump', (x) => m.bump(x)], ['twice', (x) => m.twice(x)], ['later', (x) => x.later()], ['viaLater', (x) => m.viaLater(x)]].forEach(([name, sel]) => {
    try { store.subscribe(c, sel, () => {})(); out.push(name + ' ok ' + c.n); } catch (e) { out.push(name + ' ' + e.message + ' ' + c.n); }
  });
  m.twice(c);
  out.push('n ' + c.n);
  return out;
}
print(JSON.stringify({ J: shop(J['store-reads']), N: shop(N['store-reads']), cJ: counter(J['store-reads']), cN: counter(N['store-reads']) }));
done();
`;

for (const v of VERSIONS) {
  const skip = hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)`;

  test(`stores in Hermes ${v}: reads notify nobody, and selectors check only the outermost call, the same in both builds`, { skip }, () => {
    const out = runScript(runner([READS], v), linked([READS]) + READS_SCENARIO).trim().split('\n');
    const r = JSON.parse(out.pop()!) as { J: string[]; N: string[]; cJ: string[]; cN: string[] };
    assert.deepEqual(out, []); // no warnings
    const shop = ['items 1 total 2 cheapest 2', 'items 2 total 5 cheapest 2', 'calls 2', 'total 5', 'cheapest 2', 'calls 0'];
    assert.deepEqual(r.J, shop);
    assert.deepEqual(r.N, shop);
    const counter = [
      'bump [xtr] bump changes the store: a selector only reads 0',
      'twice [xtr] twice changes the store: a selector only reads 0',
      'later ok 1',
      'viaLater ok 2',
      // The selectors' writes notified nobody: the subscriber last saw 0.
      'n 0>4',
      'n 4',
    ];
    assert.deepEqual(r.cJ, counter);
    assert.deepEqual(r.cN, counter);
  });
}

test('the text: a file without stores gives the same module as before, in both modes', () => {
  const src = readFileSync(STATE, 'utf8');
  for (const [dev, name] of [[true, 'debug'], [false, 'release']] as const) {
    const before = readFileSync(fileURLToPath(new URL(`./fixtures/transformed/state.${name}.txt`, import.meta.url)), 'utf8');
    assert.equal(transformSource('/app/state.xtr.ts', src, { dev }), before, name);
  }
});

test('the text: a file with a store keeps its lines, in both modes', () => {
  const src = readFileSync(STORE, 'utf8');
  const lines = src.split('\n');
  for (const dev of [true, false]) {
    const out = transformSource(STORE, src, { dev })!.split('\n');
    for (let i = 0; i < lines.length - 1; i++) {
      // The line that opens a store ends with the store's accessor (tests/store-shape.test.ts); nothing else changes.
      const line = out[i].replace(/ static \[Symbol\.for\('xtr\.io'\)\]\(.*$/, '');
      assert.equal(line !== out[i], /^export class \w+ extends Store \{$/.test(lines[i]), `line ${i + 1}`);
      assert.equal(line.length, lines[i].length, `line ${i + 1}`);
      assert.equal(line.replace(/^ {6}(?= (function|class) )/, 'export'), lines[i], `line ${i + 1}`);
    }
  }
});
