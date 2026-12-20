// `useStore` (xtrjs/react) in components compiled by React Compiler (babel-plugin-react-compiler), the way an app on
// React Native builds them: Babel with @react-native/babel-preset (examples/rn-bench/node_modules), React Compiler first
// and xtrjs/babel after it. tests/fixtures/store-compiler/screens.tsx holds components in ordinary style (inline
// selectors, no useMemo or useCallback) over the store of tests/fixtures/store-compiler.xtr.ts. Each scenario runs with
// and without the compiler, with and without StrictMode, and must show the same screens: the current value after every
// action. Where: in Node (Debug: the twin, React's development and production builds) and in Hermes 0.5 and 0.9 through
// the real bridge (tests/bridge.ts): Debug (the twin) and Release (the native class, from the module xtrjs/babel
// compiled for production), each with React's development build (StrictMode does something there) and its production
// build (what a Release app ships). React runs without act(), as in an app: a concurrent root, the real scheduler over a
// task queue of the script, and microtasks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { hermes } from './hermes.ts';
import { linked, runner } from './bridge.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const RN = join(root, 'examples/rn-bench');
const STORE = join(root, 'packages/xtrjs/store');
const FIXTURE = join(root, 'tests/fixtures/store-compiler.xtr.ts');
const SCREENS = join(root, 'tests/fixtures/store-compiler/screens.tsx');
const XTR_BABEL = join(root, 'packages/xtrjs/src/babel.cjs');
const VERSIONS = ['260318099.0.5', '260318099.0.9'];
const COMPONENTS = ['Count', 'Summary', 'Item', 'Top', 'Picker', 'Title', 'Header', 'AddButton', 'Panel', 'StaleSummary'];

const hasRN = existsSync(join(RN, 'node_modules/@babel/core/package.json')) && existsSync(join(RN, 'node_modules/@react-native/babel-preset/package.json'));
const rnRequire = createRequire(join(RN, 'package.json'));
const COMPILER = createRequire(join(root, 'package.json')).resolve('babel-plugin-react-compiler');

type Mode = 'development' | 'production';

/**
 * `file` as Metro gives it to Babel in an app: the React Native preset, and the plugins in the order React's
 * documentation asks for (React Compiler first in the pipeline), followed by xtrjs/babel. `compiler: false`: the same
 * app without React Compiler.
 */
function babel(file: string, mode: Mode, compiler: boolean): string {
  const core = rnRequire('@babel/core');
  return core.transformSync(readFileSync(file, 'utf8'), {
    filename: file,
    babelrc: false,
    configFile: false,
    caller: { name: 'metro', bundler: 'metro', platform: 'ios' },
    envName: mode,
    presets: [rnRequire.resolve('@react-native/babel-preset')],
    plugins: [...(compiler ? [[COMPILER, {}]] : []), XTR_BABEL],
  }).code as string;
}

// ---- A bundle for one runtime: React, react-test-renderer, xtrjs/react, xtrjs/store/persist and the screens ----

/** Modules whose require() names are not files: the store core and the module of `shop` live in the script. */
const SPECIAL = new Set(['@store', '@stores', '@lifecycle']);

function aliases(mode: Mode): Record<string, string> {
  const nm = (p: string) => join(root, 'node_modules', p);
  return {
    react: nm(`react/cjs/react.${mode}.js`),
    'react/jsx-runtime': nm(`react/cjs/react-jsx-runtime.${mode}.js`),
    'react/jsx-dev-runtime': nm(`react/cjs/react-jsx-dev-runtime.${mode}.js`),
    'react/compiler-runtime': nm(`react/cjs/react-compiler-runtime.${mode}.js`),
    'react-test-renderer': nm(`react-test-renderer/cjs/react-test-renderer.${mode}.js`),
    scheduler: nm(`scheduler/cjs/scheduler.${mode}.js`),
    'scheduler/unstable_mock': nm(`scheduler/cjs/scheduler-unstable_mock.${mode}.js`),
    'xtrjs/react': join(root, 'packages/xtrjs/react/index.cjs'),
    'xtrjs/store': '@store',
    'xtrjs/store/persist': join(STORE, 'persist.cjs'),
    'xtrjs/store/lifecycle': '@lifecycle',
    './stores': '@stores',
  };
}

/**
 * The modules of a runtime as one script: `R(id)` requires one. `sources`: modules given as text (the screens compiled
 * by Babel, with and without React Compiler; the .xtr.ts for production), by id; their file is `from`, for their requires.
 */
function bundle(mode: Mode, sources: Record<string, { code: string; from: string }>): string {
  const alias = aliases(mode);
  const defs = new Map<string, { code: string; deps: Record<string, string> }>();
  const resolveFrom = (from: string, request: string): string => {
    if (alias[request]) return alias[request];
    if (request === './index.cjs' && dirname(from) === STORE) return '@store'; // xtrjs/store/persist requires the core so
    if (request.startsWith('.')) {
      for (const ext of ['', '.js', '.cjs']) if (existsSync(resolve(dirname(from), request + ext))) return resolve(dirname(from), request + ext);
      throw new Error(`cannot resolve ${request} from ${from}`);
    }
    return rnRequire.resolve(request); // @babel/runtime helpers, as the app's Metro finds them
  };
  const add = (id: string, code: string, from: string) => {
    if (defs.has(id)) return;
    const deps: Record<string, string> = {};
    defs.set(id, { code, deps });
    for (const [, request] of code.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
      const dep = resolveFrom(from, request);
      deps[request] = dep;
      if (!SPECIAL.has(dep)) add(dep, readFileSync(dep, 'utf8'), dep);
    }
  };
  for (const [id, s] of Object.entries(sources)) add(id, s.code, s.from);
  // What the script requires by name (R('react')…), as the same module the others require.
  const names: Record<string, string> = { '@files': join(STORE, 'files.cjs') };
  for (const n of ['react', 'react-test-renderer', 'xtrjs/react', 'xtrjs/store/persist']) names[n] = alias[n];
  for (const f of Object.values(names)) add(f, readFileSync(f, 'utf8'), f);
  const text = [...defs].map(([id, d]) => `${JSON.stringify(id)}: { deps: ${JSON.stringify(d.deps)}, f: function (module, exports, require) {\n${d.code}\n} }`);
  // React Native defines `global`; react-test-renderer uses it.
  return `var global = globalThis;
var process = { env: { NODE_ENV: ${JSON.stringify(mode)} } };
const DEFS = {\n${text.join(',\n')}\n};
const NAMES = ${JSON.stringify(names)};
const LOADED = {};
function R(id) {
  if (NAMES[id] !== undefined) id = NAMES[id];
  if (id === '@store') return store;
  if (id === '@lifecycle') return function () {};
  if (id === '@stores') return STORES;
  if (LOADED[id]) return LOADED[id].exports;
  const d = DEFS[id];
  if (d === undefined) throw new Error('no module ' + id);
  const module = { exports: {} };
  LOADED[id] = module;
  d.f(module, module.exports, function (s) { return R(d.deps[s] === undefined ? s : d.deps[s]); });
  return module.exports;
}
`;
}

// ---- What every runtime runs ----

// The scenarios. Each mounts its components in a new root (a concurrent root, as React Native's) over a new store, and
// after each step records the screen as text: a host element shows its children, <button> its title, and the children
// of <view> and <list> are separated by " / ".
const SCENARIOS = String.raw`
const tasks = [], later = [];
// The scheduler's host callbacks (setImmediate) and short timers run when the script settles; persist's save timers
// (1 s and more) never run: flush() writes when a scenario needs the file.
globalThis.setImmediate = function (f) { const t = { f: f, a: [].slice.call(arguments, 1) }; tasks.push(t); return t; };
globalThis.clearImmediate = function (t) { const i = tasks.indexOf(t); if (i >= 0) tasks.splice(i, 1); };
globalThis.setTimeout = function (f, ms) { const t = { f: f, a: [].slice.call(arguments, 2) }; (ms >= 1000 ? later : tasks).push(t); return t; };
globalThis.clearTimeout = function (t) { for (const q of [tasks, later]) { const i = q.indexOf(t); if (i >= 0) q.splice(i, 1); } };
async function settle() {
  for (let i = 0; i < 100000; i++) {
    for (let k = 0; k < 10; k++) await null;
    const t = tasks.shift();
    if (t === undefined) return;
    t.f.apply(null, t.a);
  }
  throw new Error('React never settles');
}

const DEPRECATED = /react-test-renderer is deprecated/;
const logged = [];
const say = (kind) => function () { const m = [].map.call(arguments, String).join(' '); if (!DEPRECATED.test(m)) logged.push(kind + ' ' + m); };
globalThis.console = { log: say('log'), info: say('info'), warn: say('warn'), error: say('error'), debug: function () {} };

// The module of the app's store (import { shop } from './stores'): each scenario puts a new store there.
let current = null;
const STORES = { get shop() { return current; } };
// Loaded after the timers above: the scheduler keeps the setImmediate it finds.
const React = R('react'), TR = R('react-test-renderer'), h = React.createElement;
const SCREENS = { plain: R('screens-plain'), compiled: R('screens-compiled') };
// The files persist uses: native in Hermes (the harness's), in memory in Node.
const disk = R('@files').files();

function text(n) {
  if (n === null) return '';
  if (typeof n === 'string') return n;
  if (Array.isArray(n)) return n.map(text).join(' / ');
  if (n.type === 'button') return '[' + n.props.title + ']';
  const kids = (n.children || []).map(text);
  return n.type === 'text' ? kids.join('') : kids.join(' / ');
}

function seeded() {
  const s = new M.Shop();
  s.add('a', 1); s.add('b', 2); s.add('c', 3);
  return s;
}

// One run of a scenario: the screens of variant S (plain or compiled), inside StrictMode or not.
function runner(S, strict) {
  const shots = [];
  let r = null;
  return {
    S: S,
    shots: shots,
    async mount(element) {
      r = TR.create(strict ? h(React.StrictMode, null, element) : element, { unstable_isConcurrent: true });
      await settle();
      shots.push(text(r.toJSON()));
    },
    async act(f) { f(); await settle(); shots.push(text(r.toJSON())); },
    async press(title) {
      const b = r.root.findAll(function (n) { return n.type === 'button' && n.props.title === title; })[0];
      b.props.onPress();
      await settle();
      shots.push(text(r.toJSON()));
    },
    async unmount() { r.unmount(); await settle(); r = null; },
  };
}

const scenarios = {
  async scalar(t) {
    current = seeded();
    await t.mount(h(t.S.Count));
    await t.act(() => current.add('d', 4));
    await t.act(() => current.remove(1));
    await t.act(() => current.rename('x')); // another field
    await t.unmount();
  },
  async derived(t) {
    current = seeded();
    await t.mount(h(t.S.Summary));
    await t.act(() => current.setPrice(3, 9));
    await t.act(() => current.add('d', 0));
    await t.unmount();
  },
  async rowByKey(t) {
    current = seeded();
    await t.mount(h(t.S.Item, { id: 2 }));
    await t.act(() => current.setPrice(2, 5));
    await t.act(() => current.setPrice(1, 7)); // another row
    await t.act(() => current.remove(2));
    await t.act(() => current.add('e', 1));
    await t.unmount();
  },
  async top(t) {
    current = seeded();
    await t.mount(h(t.S.Top, { n: 2 }));
    await t.act(() => current.setPrice(1, 10));
    await t.act(() => current.add('d', 5));
    await t.act(() => current.remove(1));
    await t.unmount();
  },
  async propSelector(t) {
    current = seeded();
    await t.mount(h(t.S.Picker));
    await t.press('next');
    await t.press('more');
    await t.act(() => current.setPrice(2, 0.5));
    await t.press('next');
    await t.act(() => current.setPrice(3, 0.25));
    await t.unmount();
  },
  async twoComponents(t) {
    current = seeded();
    await t.mount(h(t.S.Header));
    await t.act(() => current.rename('market'));
    await t.act(() => current.add('d', 4));
    await t.act(() => { current.rename('bazaar'); current.remove(4); });
    await t.unmount();
  },
  async handler(t) {
    current = seeded();
    await t.mount([h(t.S.AddButton, { key: 'a' }), h(t.S.Summary, { key: 's' })]);
    await t.press('add');
    await t.press('add');
    await t.act(() => current.setPrice(5, 0));
    await t.unmount();
  },
  async remount(t) {
    current = seeded();
    await t.mount(h(t.S.Panel));
    await t.press('toggle');
    await t.act(() => current.add('d', 4)); // while Summary is not mounted
    await t.press('toggle');
    await t.act(() => current.setPrice(4, 0));
    await t.unmount();
    current.add('e', 2); // nobody mounted
    await t.mount(h(t.S.Summary));
    await t.act(() => current.remove(5));
    await t.unmount();
  },
  async persisted(t, k) {
    // A first store saves its file; a copy of that file under another name is what the app finds on disk at launch.
    const seed = new M.Shop();
    core.persist(seed, { name: RUN + '-seed-' + k });
    seed.add('saved', 7); seed.rename('saved shop');
    core.flush(seed);
    disk.write(RUN + '-shop-' + k, disk.read(RUN + '-seed-' + k));
    // As in an app: created and persisted at the top level of a module, before the first render.
    current = new M.Shop();
    core.persist(current, { name: RUN + '-shop-' + k });
    await t.mount([h(t.S.Header, { key: 'h' }), h(t.S.Summary, { key: 's' }), h(t.S.Item, { key: 'i', id: 1 })]);
    await t.act(() => current.add('fresh', 3));
    await t.act(() => current.setPrice(1, 1));
    await t.act(() => current.rename('loaded'));
    await t.unmount();
  },
  // The case docs/store.md shows as wrong (see the test that pins it).
  async stale(t) {
    current = seeded();
    await t.mount(h(t.S.StaleSummary));
    await t.act(() => current.setPrice(1, 10)); // only the total changes
    await t.act(() => current.add('d', 4)); // the count changes too: the component renders again
    await t.unmount();
  },
};

(async function () {
  const results = {};
  let k = 0;
  for (const name in scenarios) {
    results[name] = {};
    for (const variant of ['plain', 'compiled']) {
      for (const strict of [false, true]) {
        const t = runner(SCREENS[variant], strict);
        try { await scenarios[name](t, k++); } catch (e) { t.shots.push('threw ' + (e && e.stack || e)); }
        results[name][variant + (strict ? '+strict' : '')] = t.shots;
      }
    }
  }
  print(JSON.stringify({ native: M.__xtrN === true, files: disk.kind, react: React.version, results: results, logged: logged }));
  done();
})().catch(function (e) { print('ERROR ' + (e && e.stack || e)); done(); });
`;

/** The screens with and without React Compiler, for React's `mode` build. */
const screensCache = new Map<Mode, Record<string, { code: string; from: string }>>();
function screens(mode: Mode) {
  let s = screensCache.get(mode);
  if (!s) {
    s = { 'screens-plain': { code: babel(SCREENS, mode, false), from: SCREENS }, 'screens-compiled': { code: babel(SCREENS, mode, true), from: SCREENS } };
    screensCache.set(mode, s);
  }
  return s;
}

type Build = 'debug' | 'release';

/**
 * The script of one runtime. Debug: the store module as tests/bridge.ts's `linked` gives Debug (the twin). Release: the
 * module that Babel, with React Compiler and xtrjs/babel, makes for production (its wrapper picks the native class).
 */
function script(build: Build, mode: Mode, run: string): string {
  const sources = { ...screens(mode) } as Record<string, { code: string; from: string }>;
  if (build === 'release') sources['@xtr-release'] = { code: babel(FIXTURE, 'production', true), from: FIXTURE };
  return `${linked([FIXTURE])}
${bundle(mode, sources)}
const RUN = ${JSON.stringify(run)};
const M = ${build === 'debug' ? "J['store-compiler']" : "R('@xtr-release')"};
const core = Object.assign({}, store, R('xtrjs/store/persist'));
// In Hermes the harness's native files, as React Native's module Xtr gives them; in Node, none (files in memory).
if (globalThis.files !== undefined) globalThis.nativeModuleProxy = { Xtr: { files: function () { return globalThis.files; } } };
${SCENARIOS}`;
}

type Out = { native: boolean; files: string; react: string; results: Record<string, Record<string, string[]>>; logged: string[] };

/** Runs the Debug script in Node (a vm context: in-memory files, no bridge), once per mode. */
const nodeRuns = new Map<Mode, Promise<Out>>();
function inNode(mode: Mode): Promise<Out> {
  if (!nodeRuns.has(mode)) nodeRuns.set(mode, runInNode(mode));
  return nodeRuns.get(mode)!;
}
async function runInNode(mode: Mode): Promise<Out> {
  const lines: string[] = [];
  let finish = () => {};
  const finished = new Promise<void>((r) => { finish = r; });
  const ctx = vm.createContext({ print: (...a: unknown[]) => lines.push(a.map(String).join(' ')), done: () => finish() });
  vm.runInContext(script('debug', mode, `node-${mode}`), ctx);
  await finished;
  return parse(lines.join('\n'));
}

function parse(out: string): Out {
  const line = out.split('\n').find((l) => l.startsWith('{'));
  assert.ok(line, out);
  return JSON.parse(line);
}

// What every scenario must show after each step: the current value of the store. The same with and without React
// Compiler and StrictMode, in every build.
const EXPECTED: Record<string, string[]> = {
  scalar: ['3 items', '4 items', '3 items', '3 items'],
  derived: ['3 items, 6.00, average 2.00', '3 items, 12.00, average 4.00', '4 items, 12.00, average 3.00'],
  rowByKey: ['b at 2', 'b at 5', 'b at 5', 'no item 2', 'no item 2'],
  top: ['c / b', 'a / c', 'a / d', 'd / c'],
  propSelector: [
    '[next] / [more] / a at 1 / c',
    '[next] / [more] / b at 2 / c',
    '[next] / [more] / b at 2 / c / b',
    '[next] / [more] / b at 0.5 / c / a',
    '[next] / [more] / c at 3 / c / a',
    '[next] / [more] / c at 0.25 / a / b',
  ],
  twoComponents: ['shop / 3 items', 'market / 3 items', 'market / 4 items', 'bazaar / 3 items'],
  handler: [
    '[add] / 3 items / 3 items, 6.00, average 2.00',
    '[add] / 4 items / 4 items, 10.00, average 2.50',
    '[add] / 5 items / 5 items, 15.00, average 3.00',
    '[add] / 5 items / 5 items, 10.00, average 2.00',
  ],
  remount: [
    '[toggle] / 3 items, 6.00, average 2.00',
    '[toggle] / closed',
    '[toggle] / closed',
    '[toggle] / 4 items, 10.00, average 2.50',
    '[toggle] / 4 items, 6.00, average 1.50',
    '5 items, 8.00, average 1.60',
    '4 items, 6.00, average 1.50',
  ],
  persisted: [
    'saved shop / 1 items / 1 items, 7.00, average 7.00 / saved at 7',
    'saved shop / 2 items / 2 items, 10.00, average 5.00 / saved at 7',
    'saved shop / 2 items / 2 items, 4.00, average 2.00 / saved at 1',
    'loaded / 2 items / 2 items, 4.00, average 2.00 / saved at 1',
  ],
};

// Why this exists: docs/store.md says that reading the store directly in a render (`cart.total()` next to a
// `useStore`) is wrong, and that with React Compiler its first result stays on the screen. This pins that behaviour of
// React Compiler 1.0.0 (babel-plugin-react-compiler, exact version in package.json). If it fails after an upgrade of
// React or of the compiler, the compiler changed what it memoises: check the section "useStore" of docs/store.md and
// correct it, then this expectation. Without the compiler the code is wrong too: the total only refreshes when the count
// changes, because nothing subscribes to it.
const STALE: Record<string, string[]> = {
  plain: ['3 items, 6.00', '3 items, 6.00', '4 items, 19.00'],
  compiled: ['3 items, 6.00', '3 items, 6.00', '4 items, 6.00'],
};

const VARIANTS = ['plain', 'compiled', 'plain+strict', 'compiled+strict'];

/** Every scenario of `out` shows what EXPECTED says, in every variant; `stale` shows what STALE pins. */
function check(out: Out, label: string) {
  assert.deepEqual(out.logged, [], `${label}: React or xtrjs logged something`);
  for (const [name, shots] of Object.entries(EXPECTED)) {
    for (const v of VARIANTS) assert.deepEqual(out.results[name][v], shots, `${label}, ${name}, ${v}`);
  }
}
function checkStale(out: Out, label: string) {
  for (const v of VARIANTS) assert.deepEqual(out.results.stale[v], STALE[v.replace('+strict', '')], `${label}, stale, ${v}`);
}

test('React Compiler really memoises every component of the screens, and leaves the plain build alone', { skip: !hasRN && 'examples/rn-bench has no node_modules' }, () => {
  for (const mode of ['development', 'production'] as const) {
    const compiled = babel(SCREENS, mode, true);
    const plain = babel(SCREENS, mode, false);
    assert.match(compiled, /require\("react\/compiler-runtime"\)/);
    // Each component starts by asking for its cache: `const $ = c(n)`.
    for (const name of COMPONENTS) {
      const body = new RegExp(`function ${name}\\([^)]*\\)\\{var \\$=\\(0,_compilerRuntime\\.c\\)\\(\\d+\\);`);
      assert.match(compiled, body, `${mode}: ${name} is not memoised`);
    }
    assert.doesNotMatch(plain, /compiler-runtime|_compilerRuntime/);
  }
});

test('xtrjs/babel after React Compiler: the .xtr.ts gets the same wrapper as without the compiler, and the screens compile', { skip: !hasRN && 'examples/rn-bench has no node_modules' }, () => {
  for (const mode of ['development', 'production'] as const) {
    const withCompiler = babel(FIXTURE, mode, true);
    assert.match(withCompiler, /__xtrPick/, `${mode}: no wrapper`);
    assert.equal(withCompiler, babel(FIXTURE, mode, false), `${mode}: React Compiler changed the .xtr.ts`);
    // In the screens, xtrjs/babel's check of i32/f64 ran without complaint, and React Compiler's output kept useStore.
    assert.match(babel(SCREENS, mode, true), /_react2\.useStore\)\(_stores\.shop,/);
  }
});

for (const mode of ['development', 'production'] as const) {
  test(`Node, Debug, React ${mode}: every scenario shows the current value, with and without the compiler and StrictMode`, { skip: !hasRN && 'examples/rn-bench has no node_modules' }, async () => {
    const out = await inNode(mode);
    assert.deepEqual([out.native, out.files], [false, 'memory']);
    check(out, `node ${mode}`);
  });
}

test('React Compiler keeps the first result of a store read directly in the render (docs/store.md, "useStore")', { skip: !hasRN && 'examples/rn-bench has no node_modules' }, async () => {
  for (const mode of ['development', 'production'] as const) checkStale(await inNode(mode), `node ${mode}`);
});

for (const v of VERSIONS) {
  test(`Hermes ${v}: Debug and Release, React development and production builds: the same screens, and the same stale read`, { skip: !hasRN ? 'examples/rn-bench has no node_modules' : hermes(v) ? false : `Hermes ${v} is not installed` }, () => {
    const bin = runner(FIXTURE, v, { files: true });
    const runs = (['debug', 'release'] as const).flatMap((b) => (['development', 'production'] as const).map((m) => [b, m] as const));
    const dir = mkdtempSync(join(tmpdir(), 'xtr-compiler-files-'));
    const sdir = mkdtempSync(join(tmpdir(), 'xtr-compiler-js-'));
    const paths = runs.map(([b, m]) => {
      const p = join(sdir, `${b}-${m}.js`);
      writeFileSync(p, script(b, m, `${b}-${m}`));
      return p;
    });
    const r = spawnSync(bin, paths, { encoding: 'utf8', env: { ...process.env, XTR_FILES_DIR: dir }, maxBuffer: 64 * 1024 * 1024 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const outs = r.stdout.split(/^=== runtime \d+\n/m);
    assert.equal(outs.length, runs.length, r.stdout);
    runs.forEach(([b, m], i) => {
      const out = parse(outs[i]);
      const label = `Hermes ${v}, ${b}, React ${m}`;
      assert.equal(out.native, b === 'release', `${label}: the store is ${out.native ? 'native' : 'the twin'}`);
      assert.equal(out.files, 'native', `${label}: persist does not use the harness's files`);
      assert.match(out.react, /^19\./);
      check(out, label);
      checkStale(out, label);
    });
  });
}
