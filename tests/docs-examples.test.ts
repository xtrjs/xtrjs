// The examples of the documentation website (docs-site/examples) are real *.xtr.ts files, shown on the pages with
// VitePress's `<<<` includes. This test keeps them from rotting:
//
// 1. All of them together compile like an app's Release build (one program, the JSI crate, `cargo check`).
// 2. The "what to write instead" gallery (docs-site/examples/rejections): each `tsnXXX-before.xtr.ts` is rejected with
//    TSNXXX, and each `-after` file (and every other file there) compiles.
// 3. Through the real bridge in Hermes (skipped without Hermes in React Native's cache, see tests/hermes.ts): every case
//    gives the same result natively (the Release wrapper over global.__xtr) and as JavaScript (the file as the Babel
//    plugin gives it in Debug) in the same Hermes,
//    every export really is native, and each result shown on a page after a `<!-- check: <id> -->` marker is the one
//    the native code gives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { findXtr, compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { analyze, hashesWithImports, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { hermes } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const SITE = join(root, 'docs-site');
const EXAMPLES = join(SITE, 'examples');
const REJECTIONS = join(EXAMPLES, 'rejections');
const PAGES = join(SITE, 'pages');

const files = findXtr(EXAMPLES).filter((f) => !f.startsWith(REJECTIONS + '/'));
const name = (f: string) => relative(EXAMPLES, f).replace(/\.xtr\.ts$/, '');

test('docs examples: every file together compiles like a Release build, and the crate builds', () => {
  assert.ok(files.length >= 9, files.join(', '));
  const out = mkdtempSync(join(tmpdir(), 'xtr-docs-examples-'));
  const r = compileCrate(files, out, { jsi: true, root: SITE });
  assert.deepEqual(r.diagnostics.map((d) => `${relative(SITE, d.file)}:${d.line}:${d.col} ${d.code} ${d.message}`), []);
  const c = spawnSync('cargo', ['check', '--lib', '--release', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
});

test('docs gallery: each "before" file is rejected with its code, each "after" file compiles', () => {
  const all = readdirSync(REJECTIONS).filter((f) => f.endsWith('.xtr.ts')).sort();
  const before = all.filter((f) => f.endsWith('-before.xtr.ts'));
  assert.ok(before.length >= 12, before.join(', '));
  for (const f of all) {
    const p = join(REJECTIONS, f);
    const codes = analyze(p, readFileSync(p, 'utf8')).diagnostics.map((d) => d.code);
    if (f.endsWith('-before.xtr.ts')) {
      const code = f.slice(0, 6).toUpperCase();
      assert.ok(codes.includes(code), `${f}: expected ${code}, got ${codes.join(', ') || 'no diagnostics'}`);
      const after = f.replace('-before', '-after');
      assert.ok(all.includes(after), `${f} has no ${after}`);
    } else {
      assert.deepEqual(codes, [], f);
    }
  }
});

// ---- the real bridge ----

const VERSIONS = ['260318099.0.5', '260318099.0.9'];

/** The cases: an id, the module (path under examples/, without .xtr.ts) and a JavaScript expression of `M`. */
const CASES: [string, string, string][] = [
  ['word-count.count', 'word-count', 'M.wordCount(TEXT)'],
  ['word-count.top', 'word-count', 'M.topWords(TEXT, 3)'],
  ['geometry.length', 'geometry', 'M.polylineLength(LAT, LON)'],
  ['geometry.nearest', 'geometry', 'M.nearestPoint(LAT, LON, 0.9, 0.2)'],
  ['geometry.into', 'geometry', '(() => { const out = new Float64Array(2); M.distancesInto(new Float64Array([0, 0]), new Float64Array([0, 0]), new Float64Array([0, 1]), new Float64Array([1, 1]), out); return out; })()'],
  ['geometry.mismatch', 'geometry', 'M.polylineLength(new Float64Array(2), new Float64Array(3))'],
  ['stops.size', 'stop-index', 'stops(M).size'],
  ['stops.nearest', 'stop-index', 'stops(M).nearest(40.0123, -8.0456)'],
  ['stops.within', 'stop-index', 'stops(M).within(40.0123, -8.0456, 250)'],
  ['stops.keys', 'stop-index', '[Object.keys(stops(M)), JSON.stringify(stops(M)), stops(M) instanceof M.StopIndex]'],
  ['stops.bad', 'stop-index', 'new M.StopIndex(new Float64Array(1), new Float64Array(1), 0)'],
  ['trips.summary', 'trips-json', 'M.summarizeTrips(TRIPS)'],
  ['trips.syntax', 'trips-json', "M.checkTrips('[{\"id\": \"a\",]')"],
  ['trips.shape', 'trips-json', 'M.checkTrips(\'[{"id": "a", "departure": 0, "legs": [{"kind": "train", "meters": 3}]}]\')'],
  ['trips.ok', 'trips-json', 'M.checkTrips(TRIPS)'],
  ['trips.priority', 'trips-json', 'M.checkTrips(\'[{"id": "a", "departure": 0, "legs": [], "priority": 7}]\')'],
  ['trips.delay', 'trips-json', 'M.delayTrips(\'[{"note": "late", "legs": [{"meters": 50, "kind": "walk"}], "id": "a", "departure": 480, "priority": 2, "seats": 3}, {"departure": -0, "id": "b", "legs": []}]\', 15)'],
  ['gap.one', 'closest-pair', 'M.closestGap(VALUES)'],
  ['gap.parallel', 'closest-pair', 'M.closestGapParallel(VALUES)'],
  ['imports.route', 'imports/index', 'M.routeMeters(LAT, LON)'],
  ['imports.between', 'imports/index', 'M.metersBetween({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })'],
  ['imports.circumference', 'imports/route', 'M.earthCircumference()'],
  ['fares.leg', 'fares', 'M.legPrice(M.Mode.Bus, 12.5, M.Zone.Suburb, true)'],
  ['fares.trip', 'fares', 'M.tripPrice(1.2, 2.35, 0.8)'],
  ['fares.dearest', 'fares', 'M.dearestLeg(1.2, 2.35, 0.8)'],
  ['fares.label', 'fares', 'M.modeLabel(M.Mode.Train)'],
  ['fares.enum', 'fares', '[M.Mode.Bus, M.Mode[1], M.Zone.Suburb]'],
  ['fares.unknown', 'fares', 'M.modeLabel(7)'],
  ['errors.area', 'geometry-errors', 'M.circleArea(2)'],
  ['errors.throw', 'geometry-errors', 'M.circleArea(-1)'],
  ['errors.zero', 'geometry-errors', 'M.areaOrZero(-1)'],
  ['errors.name', 'geometry-errors', "M.stopName(['Central', 'Market'], 1)"],
  ['errors.custom', 'geometry-errors', "(() => { try { return M.stopName(['Central'], 5); } catch (e) { return [e instanceof M.UnknownStopError, e instanceof Error, e.name, e.message, e.stopId]; } })()"],
  ['errors.finally', 'geometry-errors', 'M.totalArea(new Float64Array([1, 2]))'],
  ['errors.stopped', 'geometry-errors', 'M.totalArea(new Float64Array([1, -1, 2]))'],
];

/**
 * The script for the harness: the example modules twice (the Release wrapper, and the JavaScript version the Babel plugin
 * gives in Debug, which is also the Release fallback), then the cases.
 */
function script(): string {
  const cjs = (s: string) => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const defs = (native: boolean) =>
    files
      .map((f) => {
        const src = readFileSync(f, 'utf8');
        const js = cjs(transformSource(f, src, { dev: !native })!);
        return `${JSON.stringify(name(f))}: function (module, exports, require) {${js}\n}`;
      })
      .join(',\n');
  return `
globalThis.f64 = (x) => x;
globalThis.i32 = (x) => Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))) + 0;
const warnings = [];
let logs = [];
console = { log: (...a) => logs.push(a.join(' ')), info: print, debug: print, error: print, warn: (...a) => warnings.push(a.join(' ')) };
function registry(defs) {
  const cache = {};
  function load(key) {
    if (cache[key]) return cache[key].exports;
    const module = { exports: {} };
    cache[key] = module;
    const dir = key.includes('/') ? key.slice(0, key.lastIndexOf('/') + 1) : '';
    defs[key](module, module.exports, (spec) => {
      const parts = (dir + spec.replace(/^\\.\\//, '')).replace(/\\.xtr(\\.ts)?$/, '').split('/');
      const out = [];
      for (const p of parts) p === '..' ? out.pop() : out.push(p);
      return load(out.join('/'));
    });
    return module.exports;
  }
  return load;
}
const N = registry({ ${defs(true)} });
const J = registry({ ${defs(false)} });

// Data shared by the cases.
var TEXT = 'The cat and the hat. The END, and the café: café!';
var LAT = new Float64Array([0, 0, 1]);
var LON = new Float64Array([0, 1, 1]);
var seed = 7;
var rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) | 0) >>> 0) / 4294967296;
var SLAT = new Float64Array(2000), SLON = new Float64Array(2000);
for (let i = 0; i < 2000; i++) { SLAT[i] = 40 + rnd() * 0.05; SLON[i] = -8.07 + rnd() * 0.05; }
var VALUES = new Float64Array(1500);
for (let i = 0; i < VALUES.length; i++) VALUES[i] = rnd() * 1e6;
var TRIPS = JSON.stringify([
  { id: 'r1', departure: 480, legs: [{ kind: 'walk', meters: 320 }, { kind: 'bus', line: '7', stops: 5 }, { kind: 'walk', meters: 90 }] },
  { id: 'r2', departure: 495, legs: [{ kind: 'bus', line: '3', stops: 2 }, { kind: 'bus', line: '12', stops: 9 }], note: 'one change' },
]);
var indexes = new Map();
function stops(M) {
  if (!indexes.has(M)) indexes.set(M, new M.StopIndex(SLAT, SLON, 0.005));
  return indexes.get(M);
}

function show(x) {
  if (x instanceof Error) return x.name + ': ' + x.message;
  if (ArrayBuffer.isView(x)) return Object.getPrototypeOf(x).constructor.name + ' [' + Array.from(x).join(', ') + ']';
  return JSON.stringify(x);
}
async function run(M, expr) {
  logs = [];
  let v;
  try {
    v = new Function('M', 'return (' + expr + ');')(M);
    if (v instanceof Promise) v = await v;
  } catch (e) {
    v = e;
  }
  return { value: show(v), logs };
}
const CASES = ${JSON.stringify(CASES)};
(async () => {
  for (const [id, mod, expr] of CASES) {
    const n = await run(N(mod), expr);
    const j = await run(J(mod), expr);
    print('CASE ' + JSON.stringify({ id, n, j }));
  }
  // Every export is the native function (or, for rest parameters, the wrapper that calls it), from the same build.
  const natives = [];
  for (const key of ${JSON.stringify(files.map(name))}) {
    for (const [k, v] of Object.entries(N(key))) {
      // Custom error classes stay JavaScript classes: native code throws, the module recreates the error.
      if (typeof v !== 'function' || k.startsWith('__') || v.prototype instanceof Error) continue;
      const t = globalThis.__xtr;
      natives.push(key + '.' + k + ':' + (v === t[k] ? 'native' : typeof t[k] === 'function' ? 'wrapper' : typeof t[k + '__constructor'] === 'function' && v !== J(key)[k] ? 'class' : 'js'));
    }
  }
  print('NATIVES ' + JSON.stringify(natives));
  try { N('geometry-errors').circleArea(-1); } catch (e) {
    print('STACK ' + JSON.stringify(String(e.stack).split('\\n').filter((l, i) => i === 0 || l.includes('.xtr.ts:')).join('\\n')));
  }
  print('WARNINGS ' + JSON.stringify(warnings));
  done();
})();
`;
}

/** The blocks after `<!-- check: <id> -->` in the example pages: id → the text of the next fenced block. */
function pageChecks(): Map<string, string> {
  const out = new Map<string, string>();
  const dir = join(PAGES, 'examples');
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
    const md = readFileSync(join(dir, f), 'utf8');
    for (const m of md.matchAll(/<!-- check: ([\w.-]+) -->\s*\n```[^\n]*\n([\s\S]*?)\n```/g)) out.set(m[1], m[2]);
  }
  return out;
}

const available = VERSIONS.filter((v) => hermes(v));

test('docs examples through the real bridge: native equals JavaScript, every export is native, the pages show the native results', { skip: available.length === 0 && 'no Hermes in the React Native cache (see tests/hermes.ts)' }, () => {
  const { program, emitted } = validate(files, { jsi: true, root: SITE });
  assert.ok(emitted);
  const hashOf = hashesWithImports(program);
  const out = mkdtempSync(join(tmpdir(), 'xtr-docs-jsi-'));
  const r = compileCrate(files, out, { jsi: true, root: SITE, hashes: Object.fromEntries(emitted.exports.map((f) => [f.name, hashOf.get(f.loc.file) ?? ''])) });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const scriptFile = join(out, 'script.js');
  writeFileSync(scriptFile, script());
  const checks = pageChecks();
  for (const version of available) {
    const h = hermes(version)!;
    const d = join(h.dir, 'destroot');
    const fw = join(d, 'Library/Frameworks/macosx');
    const bin = join(out, `docs_jsi_${version}`);
    const cpp = join(root, 'packages/xtrjs/cpp');
    const cc = spawnSync('clang++', ['-std=c++20', '-O1', join(root, 'tests/c/state_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
    assert.equal(cc.status, 0, cc.stderr);
    const x = spawnSync(bin, [scriptFile], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(x.status, 0, x.stdout + x.stderr);
    const lines = x.stdout.trim().split('\n');
    if (process.env.XTR_DOCS_PRINT) console.log(x.stdout);
    const tagged = (tag: string) => lines.filter((l) => l.startsWith(tag + ' ')).map((l) => JSON.parse(l.slice(tag.length + 1)));
    const cases = tagged('CASE') as { id: string; n: { value: string; logs: string[] }; j: { value: string; logs: string[] } }[];
    assert.equal(cases.length, CASES.length, x.stdout);
    for (const c of cases) {
      assert.deepEqual(c.n, c.j, `${version} ${c.id}: native and JavaScript differ`);
      const shown = checks.get(c.id);
      if (shown !== undefined) assert.equal(shown, [c.n.value, ...c.n.logs.map((l) => `// console.log: ${l}`)].join('\n'), `${c.id}: the page shows another result`);
    }
    const natives = tagged('NATIVES')[0] as string[];
    assert.deepEqual(natives.filter((s) => s.endsWith(':js')), [], `${version}: exports that run as JavaScript`);
    // Only rest-parameter exports get a wrapper (it gathers the arguments into an Array for the bridge).
    assert.deepEqual(natives.filter((s) => s.endsWith(':wrapper')).map((s) => s.split(':')[0].split('.').pop()).sort(), ['dearestLeg', 'tripPrice']);
    assert.ok(natives.includes('stop-index.StopIndex:class'), natives.join(' '));
    assert.ok(natives.length >= 20, natives.join(' '));
    const stack = tagged('STACK')[0] as string;
    assert.match(stack, /^RangeError: radius must be positive\n {4}at checkRadius \(examples\/geometry-errors\.xtr\.ts:\d+:\d+\)\n {4}at circleArea \(examples\/geometry-errors\.xtr\.ts:\d+:\d+\)$/);
    if (checks.has('errors.stack')) assert.equal(checks.get('errors.stack'), stack, 'the stack shown on the errors page');
    assert.deepEqual(tagged('WARNINGS')[0], [], `${version}: the wrapper warned`);
  }
  // Every check on a page is a case of this test (a typo in a marker would otherwise check nothing).
  for (const id of checks.keys()) assert.ok(id === 'errors.stack' || CASES.some((c) => c[0] === id), `unknown check id ${id} in docs-site/pages/examples`);
});

// docs/store.md: every block that names a `*.xtr.ts` file on its first line compiles on its own, without a diagnostic.
test('docs/store.md: every *.xtr.ts example compiles', () => {
  const page = readFileSync(join(root, 'docs/store.md'), 'utf8');
  const blocks = [...page.matchAll(/```ts\n(\/\/ (\w+\.xtr\.ts)[^\n]*\n[\s\S]*?)```/g)];
  assert.ok(blocks.length >= 5, `found ${blocks.length}`);
  for (const [, src, fileName] of blocks) {
    const dir = mkdtempSync(join(tmpdir(), 'xtr-docs-store-'));
    const file = join(dir, fileName!);
    writeFileSync(file, src!);
    const r = analyze(file, src!);
    assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), [], src!.split('\n')[0]);
    assert.ok(r.stores.length >= 1, `${src!.split('\n')[0]}: no store`);
  }
});

// docs/store.md: the store of "Declaring a store" compiles, and the `subscribe` example logs what the page says, in Debug.
test('docs/store.md: the example store compiles, and subscribe logs what the page shows', async () => {
  const page = readFileSync(join(root, 'docs/store.md'), 'utf8');
  const blocks = [...page.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]);
  const src = blocks.find((b) => b.startsWith('// cart.xtr.ts\n'))!;
  const dir = mkdtempSync(join(tmpdir(), 'xtr-docs-store-'));
  const file = join(dir, 'cart.xtr.ts');
  writeFileSync(file, src);
  const r = analyze(file, src);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), []);
  assert.deepEqual(r.stores.map((s) => s.name), ['Cart']);
  assert.deepEqual(r.storeFns, [{ name: 'addAll', params: [0], sure: [1] }]);
  // The module as Debug runs it, with this repository's `xtrjs/store`.
  const core = JSON.stringify(new URL('../packages/xtrjs/store/index.cjs', import.meta.url).href);
  const mod = join(dir, 'cart.mts');
  writeFileSync(mod, transformSource(file, src, { dev: true })!.replaceAll("'xtrjs/store'", core));
  const { Cart } = await import(pathToFileURL(mod).href);
  const { subscribe } = await import(core.slice(1, -1));
  const sub = blocks.find((b) => b.includes('const stop = subscribe('))!;
  const logged: string[] = [];
  const cart = new Cart('main');
  // The example as written, with `console.log` collected.
  new Function('subscribe', 'cart', 'console', sub.replace(/^import .*\n/m, ''))(subscribe, cart, { log: (s: string) => logged.push(s) });
  assert.deepEqual(logged, [sub.match(/logs "(.*)"/)![1]]);
});
