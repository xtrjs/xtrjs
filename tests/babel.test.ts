// Babel plugin `xtrjs/babel` (the default integration) with real Babel, the React Native preset and Metro
// (those in examples/rn-bench/node_modules): in development and in Jest the .xtr.ts runs as JS; in
// production it carries the wrapper that picks global.__xtr.<fn> if the fingerprint matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { sourceHash } from '../packages/xtrjs/src/transform.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const RN = join(root, 'examples/rn-bench');
const FIX = join(root, 'tests/fixtures/metro');
const PLUGIN = join(root, 'packages/xtrjs/src/babel.cjs');
const hasRN = existsSync(join(RN, 'node_modules/metro/package.json')) && existsSync(join(RN, 'node_modules/@babel/core/package.json'));
const req = createRequire(join(RN, 'package.json'));
const EMA_SRC = readFileSync(join(FIX, 'calc.xtr.ts'), 'utf8');
const BAD_SRC = readFileSync(join(FIX, 'bad.xtr.ts'), 'utf8');

type Caller = { name: string; [k: string]: unknown };
function transform(src: string, filename: string, opts: { caller: Caller; envName: string; pluginOpts?: Record<string, unknown> }): string {
  const babel = req('@babel/core');
  const r = babel.transformSync(src, {
    filename,
    babelrc: false,
    configFile: false,
    caller: opts.caller,
    envName: opts.envName,
    presets: [req.resolve('@react-native/babel-preset')],
    plugins: [[PLUGIN, opts.pluginOpts ?? {}]],
  });
  return r.code as string;
}

/** Runs a transformed CommonJS module and returns its exports (with or without global.__xtr). */
function load(code: string, xtr?: unknown): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  const warnings: string[] = [];
  const ctx: Record<string, unknown> = { module, exports: module.exports, require: () => ({}), console: { warn: (m: string) => warnings.push(m), log() {} } };
  vm.createContext(ctx);
  (vm.runInContext('globalThis', ctx) as Record<string, unknown>).__xtr = xtr;
  vm.runInContext(code, ctx);
  return { ...module.exports, __warnings: warnings };
}

const METRO = { name: 'metro', bundler: 'metro', platform: 'ios' };
const native = { ema: () => 'native', __hashes: { ema: sourceHash(EMA_SRC) } };

test('Babel, Metro in development (envName development): the wrapper; native only if the build includes it (XTR_BUILD=always), otherwise JS', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: METRO, envName: 'development' });
  assert.ok(code.includes('__xtrPick'));
  assert.equal(load(code, native).ema, native.ema);
  const m = load(code);
  assert.deepEqual(Array.from((m.ema as (v: Float64Array, p: number) => Float64Array)(new Float64Array([4, 8]), 3)), [4, 6]);
  assert.deepEqual(m.__warnings, []);
});

test('Babel, Metro in production (envName production): native if the fingerprint matches; otherwise JS with a warning', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: METRO, envName: 'production' });
  assert.ok(code.includes('__xtrPick'));
  assert.equal(load(code, native).ema, native.ema);
  const other = load(code, { ema: () => 'old', __hashes: { ema: '0000000000000000' } });
  assert.notEqual(other.ema, 'old');
  assert.equal(typeof other.ema, 'function');
  assert.match((other.__warnings as string[])[0], /\[xtr\].*ema/);
  const plainLoad = load(code);
  assert.deepEqual(Array.from((plainLoad.ema as (v: Float64Array, p: number) => Float64Array)(new Float64Array([4]), 3)), [4]);
  assert.deepEqual(plainLoad.__warnings, [], 'without native (Android, XTRDisabled) there is no warning');
});

/** Runs the module with a global prepared by `prep` (TurboModule proxies, global.__xtr…). */
function loadWith(code: string, prep: (g: Record<string, unknown>) => void): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  const warnings: string[] = [];
  const ctx: Record<string, unknown> = { module, exports: module.exports, require: () => ({}), console: { warn: (m: string) => warnings.push(String(m)), log() {} } };
  vm.createContext(ctx);
  prep(vm.runInContext('globalThis', ctx) as Record<string, unknown>);
  vm.runInContext(code, ctx);
  return { ...module.exports, __warnings: warnings };
}

/** A native «Xtr» module like Android's: install() publishes global.__xtr. */
function moduloXtr(g: Record<string, unknown>, calls: string[], install = true) {
  return {
    install() {
      calls.push('install');
      if (install) g.__xtr = native;
      return install;
    },
  };
}

test('Babel in production: without global.__xtr it calls install() on the native Xtr module (__turboModuleProxy) before picking', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: METRO, envName: 'production' });
  const calls: string[] = [];
  const orders: string[] = [];
  const m = loadWith(code, (g) => {
    g.__turboModuleProxy = (n: string) => (orders.push(n), n === 'Xtr' ? moduloXtr(g, calls) : null);
  });
  assert.deepEqual(orders, ['Xtr']);
  assert.deepEqual(calls, ['install']);
  assert.equal(m.ema, native.ema);
});

test('Babel in production: in bridgeless the module comes from nativeModuleProxy (like TurboModuleRegistry)', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: METRO, envName: 'production' });
  const calls: string[] = [];
  const m = loadWith(code, (g) => {
    g.nativeModuleProxy = new Proxy({}, { get: (_t, n) => (n === 'Xtr' ? moduloXtr(g, calls) : undefined) });
  });
  assert.deepEqual(calls, ['install']);
  assert.equal(m.ema, native.ema);
});

test('Babel in production: with global.__xtr already installed (iOS) it does not request the module; with no module or install() = false, JS without warnings', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: METRO, envName: 'production' });
  const orders: string[] = [];
  const cached = loadWith(code, (g) => {
    g.__xtr = native;
    g.__turboModuleProxy = (n: string) => (orders.push(n), null);
  });
  assert.deepEqual(orders, []);
  assert.equal(cached.ema, native.ema);

  const noModule = loadWith(code, (g) => {
    g.__turboModuleProxy = () => null;
  });
  assert.notEqual(noModule.ema, native.ema);
  assert.deepEqual(noModule.__warnings, []);

  const calls: string[] = [];
  const disabled = loadWith(code, (g) => {
    g.__turboModuleProxy = () => moduloXtr(g, calls, false);
  });
  assert.deepEqual(calls, ['install']);
  assert.notEqual(disabled.ema, native.ema);
  assert.deepEqual(disabled.__warnings, []);
});

test('Babel in production: install() is requested only once per runtime even if it returns false (one native warning, not one per module)', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: METRO, envName: 'production' });
  const calls: string[] = [];
  const module = { exports: {} as Record<string, unknown> };
  const ctx: Record<string, unknown> = { module, exports: module.exports, require: () => ({}), console: { warn() {}, log() {} } };
  vm.createContext(ctx);
  const g = vm.runInContext('globalThis', ctx) as Record<string, unknown>;
  g.__turboModuleProxy = () => moduloXtr(g, calls, false);
  vm.runInContext(code, ctx);
  vm.runInContext(code, ctx);
  assert.deepEqual(calls, ['install']);
});

test('Babel in production: if install() throws, the module still loads with JS and warns', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: METRO, envName: 'production' });
  const m = loadWith(code, (g) => {
    g.__turboModuleProxy = () => ({
      install() {
        throw new Error('boom');
      },
    });
  });
  assert.equal(typeof m.ema, 'function');
  assert.notEqual(m.ema, native.ema);
  assert.match((m.__warnings as string[]).join('\n'), /\[xtr\].*boom/);
});

test('Babel with a custom BABEL_ENV in production (envName staging): still the wrapper', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: METRO, envName: 'staging' });
  assert.ok(code.includes('__xtrPick'));
});

test('Babel with caller.isDev (Expo): a bundler, so the wrapper in both cases', { skip: !hasRN }, () => {
  assert.ok(transform(EMA_SRC, '/a/calc.xtr.ts', { caller: { name: 'other', isDev: true }, envName: 'development' }).includes('__xtrPick'));
  assert.ok(transform(EMA_SRC, '/a/calc.xtr.ts', { caller: { name: 'other', isDev: false }, envName: 'development' }).includes('__xtrPick'));
});

// The @expo/metro-config caller (SDK 59): name 'metro', bundler 'metro', isDev and more fields of its own.
const EXPO_CALLER = { name: 'metro', bundler: 'metro', platform: 'ios', isDev: true, isServer: false, isHMREnabled: true, engine: 'hermes', routerRoot: 'app' };

test('Babel in Expo Go (no Xtr module: nativeModuleProxy without Xtr, no __turboModuleProxy): JS, no warnings and no breakage', { skip: !hasRN }, () => {
  for (const isDev of [true, false]) {
    const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: { ...EXPO_CALLER, isDev }, envName: isDev ? 'development' : 'production' });
    assert.ok(code.includes('__xtrPick'));
    const m = loadWith(code, (g) => {
      g.nativeModuleProxy = new Proxy({}, { get: () => undefined });
    });
    assert.deepEqual(Array.from((m.ema as (v: Float64Array, p: number) => Float64Array)(new Float64Array([4, 8]), 3)), [4, 6]);
    assert.deepEqual(m.__warnings, []);
    // Without any React Native global (for example, another runtime): JS too.
    const nothing = loadWith(code, () => {});
    assert.equal(typeof nothing.ema, 'function');
  }
});

test('Babel in Jest (babel-jest caller, envName test): JS with local f64()/i32(), no setupFiles', { skip: !hasRN }, () => {
  const code = transform(EMA_SRC, '/app/src/calc.xtr.ts', { caller: { name: 'babel-jest' }, envName: 'test' });
  assert.ok(!code.includes('__xtrPick'));
  const m = load(code);
  assert.deepEqual(Array.from((m.ema as (v: Float64Array, p: number) => Float64Array)(new Float64Array([4, 8]), 3)), [4, 6]);
});

test('Babel: the mode option forces js or native', { skip: !hasRN }, () => {
  assert.ok(transform(EMA_SRC, '/a/calc.xtr.ts', { caller: METRO, envName: 'development', pluginOpts: { mode: 'native' } }).includes('__xtrPick'));
  assert.ok(!transform(EMA_SRC, '/a/calc.xtr.ts', { caller: METRO, envName: 'production', pluginOpts: { mode: 'js' } }).includes('__xtrPick'));
  assert.throws(() => transform(EMA_SRC, '/a/calc.xtr.ts', { caller: METRO, envName: 'production', pluginOpts: { mode: 'x' } }), /mode/);
});

test('Babel: files that are not .xtr.ts do not change', { skip: !hasRN }, () => {
  const src = 'export const x: string = "hola";\n';
  const babel = req('@babel/core');
  const plainOut = babel.transformSync(src, { filename: '/a/flat.ts', babelrc: false, configFile: false, caller: METRO, envName: 'production', presets: [req.resolve('@react-native/babel-preset')] }).code;
  assert.equal(transform(src, '/a/flat.ts', { caller: METRO, envName: 'production' }), plainOut);
});

test('Babel: a subset error carries file, line, column, TSN code and the help line', { skip: !hasRN }, () => {
  for (const envName of ['development', 'production', 'test']) {
    assert.throws(
      () => transform(BAD_SRC, '/app/src/bad.xtr.ts', { caller: METRO, envName }),
      (e: { message: string; codeFrame?: string; loc?: { line: number; column: number }; code?: string }) => {
        // With Metro, the message carries the header and the annotated errors; no separate snippet.
        assert.match(e.message, /bad\.xtr\.ts: the file is outside the XTR subset \(1 error\)\n> 2 \|/);
        assert.match(e.message, /\^ TSN008/);
        assert.match(e.message, /help: not supported yet/);
        assert.ok(!e.codeFrame);
        assert.deepEqual(e.loc, { line: 2, column: 12 });
        return true;
      },
    );
  }
  // Without a bundler (Jest, the Babel CLI), the message carries the full list, without Babel's snippet.
  assert.throws(
    () => transform(BAD_SRC, '/app/src/bad.xtr.ts', { caller: { name: 'babel-jest' }, envName: 'test' }),
    (e: { message: string }) => {
      assert.match(e.message, /bad\.xtr\.ts:2:13 TSN008/);
      assert.match(e.message, /help: not supported yet/);
      assert.doesNotMatch(e.message, /^> \d+ \|/m);
      return true;
    },
  );
});

test('Babel: a file already transformed by xtrjs/metro is not transformed twice', { skip: !hasRN }, async () => {
  const { transformSource } = await import('../packages/xtrjs/src/transform.ts');
  const cached = transformSource('/a/calc.xtr.ts', EMA_SRC, { dev: false })!;
  const code = transform(cached, '/a/calc.xtr.ts', { caller: METRO, envName: 'production' });
  assert.equal(code.match(/function __xtrPick/g)?.length, 1);
});

// ---- real Metro with babel.config.js (without withXtr) ----

async function bundle(entry: string, dev: boolean): Promise<string> {
  const project = mkdtempSync(join(tmpdir(), 'xtr-babel-app-'));
  cpSync(FIX, project, { recursive: true });
  writeFileSync(
    join(project, 'babel.config.js'),
    `module.exports = { presets: [${JSON.stringify(req.resolve('@react-native/babel-preset'))}], plugins: [${JSON.stringify(PLUGIN)}] };\n`,
  );
  const Metro = req('metro');
  const { getDefaultConfig, mergeConfig } = req('@react-native/metro-config');
  const config = mergeConfig(getDefaultConfig(RN), {
    projectRoot: project,
    watchFolders: [project],
    cacheStores: [],
    resetCache: true,
    maxWorkers: 2,
    reporter: { update() {} },
    resolver: { useWatchman: false },
    serializer: { getModulesRunBeforeMainModule: () => [], getPolyfills: () => [] },
    transformer: { babelTransformerPath: req.resolve('@react-native/metro-babel-transformer') },
  });
  const out = join(project, 'bundle.js');
  await Metro.runBuild(config, { entry: join(project, entry), dev, minify: false, platform: 'ios', out });
  return readFileSync(out, 'utf8');
}

function execute(code: string, xtr?: unknown) {
  const ctx: Record<string, unknown> = { console: { warn() {}, log() {}, error() {} } };
  vm.createContext(ctx);
  (vm.runInContext('globalThis', ctx) as Record<string, unknown>).__xtr = xtr;
  vm.runInContext(code, ctx);
  return vm.runInContext('globalThis.result', ctx) as { ema: unknown; greeting: string };
}

test('real Metro + babel.config.js: dev and production use the native if present and fall back to JS without it', { skip: !hasRN, timeout: 180_000 }, async () => {
  const dev = await bundle('entry.ts', true);
  assert.ok(dev.includes('__xtrPick'));
  assert.equal(execute(dev, native).ema, native.ema);
  assert.notEqual(execute(dev).ema, native.ema);
  const prod = await bundle('entry.ts', false);
  assert.ok(prod.includes('__xtrPick'));
  assert.equal(execute(prod, native).ema, native.ema);
  const js = execute(prod).ema as (v: Float64Array, p: number) => Float64Array;
  assert.deepEqual(Array.from(js(new Float64Array([4]), 3)), [4]);
  assert.equal(execute(prod).greeting, 'hola from flat.ts');
});

// The regex with which the red screen (LogBox) recognizes a Babel error with a snippet, read from the
// React Native code: if the message does not match, the phone does not show the errors.
function regexLogBox(): RegExp {
  const src = readFileSync(join(RN, 'node_modules/react-native/Libraries/LogBox/Data/parseLogBoxLog.js'), 'utf8');
  const m = src.match(/const RE_BABEL_CODE_FRAME_ERROR_FORMAT =(?:\s*\/\/[^\n]*)*\s*\/(.+)\/([a-z]*);/);
  assert.ok(m, 'RE_BABEL_CODE_FRAME_ERROR_FORMAT in parseLogBoxLog.js');
  return new RegExp(m[1], m[2]);
}

test('real Metro + babel.config.js: a subset error shows up once, annotated, in the terminal and on the phone', { skip: !hasRN, timeout: 180_000 }, async () => {
  for (const dev of [true, false]) {
    await assert.rejects(bundle('entry-bad.ts', dev), (e: { message: string; snippet?: string; lineNumber?: number; column?: number; filename?: string }) => {
      // The terminal shows message and snippet; the phone, the message: each error only once, in the
      // message, with its line, its code and the absolute path of its page.
      const everything = `${e.message}\n${e.snippet ?? ''}`;
      assert.equal(everything.match(/\^ TSN008/g)?.length, 1, everything);
      assert.equal(everything.match(/TSN008 regular expressions/g)?.length, 1, everything);
      assert.ok(!e.snippet, 'no separate snippet');
      assert.match(e.message, /bad\.xtr\.ts: the file is outside the XTR subset \(1 error\)\n/);
      assert.match(e.message, /> 2 \| +const s = \/regexes are not supported\//);
      assert.match(e.message, /help: not supported yet — contributions welcome, see \/\S*\/docs\/errors\/TSN008\.md/);
      const logbox = e.message.match(regexLogBox());
      assert.ok(logbox, `LogBox does not recognize the message:\n${e.message}`);
      const [filePath, content, fragment] = logbox.slice(1);
      assert.match(filePath, /\/bad\.xtr\.ts$/);
      assert.equal(content, 'the file is outside the XTR subset (1 error)');
      assert.match(fragment, /\^ TSN008/);
      assert.equal(e.lineNumber, 2);
      assert.match(e.filename ?? '', /bad\.xtr\.ts$/);
      return true;
    });
  }
});

test('Babel in production: a function with a rest parameter receives the Array in its place from native (same name and length)', { skip: !hasRN }, () => {
  const src = 'export function sum(a: f64, b: f64 = 2, ...xs: f64[]): f64 {\n  let s = a + b;\n  for (const x of xs) s += x;\n  return s;\n}\n';
  const code = transform(src, '/app/src/rest.xtr.ts', { caller: METRO, envName: 'production' });
  const gotArgs: unknown[][] = [];
  const m = load(code, { sum: (...a: unknown[]) => (gotArgs.push(a), 7), __hashes: { sum: sourceHash(src) } });
  const f = m.sum as ((...a: number[]) => number) & { length: number; name: string };
  assert.equal(f(1, 5, 3, 4), 7);
  assert.equal(f(1), 7);
  assert.deepEqual(JSON.parse(JSON.stringify(gotArgs)), [[1, 5, [3, 4]], [1, null, []]]);
  assert.equal(gotArgs[1][1], undefined);
  assert.deepEqual([f.name, f.length], ['sum', 1]);
  const js = load(code).sum as (...a: number[]) => number;
  assert.equal(js(1, 5, 3, 4), 13);
});

test('Babel in production: an exported enum is still the JS object (also a const enum) next to the wrapper', { skip: !hasRN }, () => {
  const src = 'export enum Dir { Up, Down = 5 }\nexport const enum Color { Red = "red" }\nexport function step(d: Dir, c: Color): f64 {\n  return d === Dir.Down && c === Color.Red ? 1 : 0;\n}\n';
  const code = transform(src, '/app/src/enum.xtr.ts', { caller: METRO, envName: 'production' });
  const m = load(code, { step: () => 7, __hashes: { step: sourceHash(src) } });
  assert.deepEqual(Object.entries(m.Dir as object), [['0', 'Up'], ['5', 'Down'], ['Up', 0], ['Down', 5]]);
  assert.deepEqual(Object.entries(m.Color as object), [['Red', 'red']]);
  assert.equal((m.step as () => number)(), 7);
  const js = load(code).step as (d: number, c: string) => number;
  assert.equal(js(5, 'red'), 1);
});

// ---- stores (`export class X extends Store`) with Babel's CommonJS ----

const STORE_FILE = join(root, 'tests/fixtures/store.xtr.ts');
const STORE_SRC = readFileSync(STORE_FILE, 'utf8');
const STORE_CORE = createRequire(import.meta.url)('../packages/xtrjs/store/index.cjs');

/** Like `load`, with `require('xtrjs/store')` (the real core), the modules in `modules` and the app's (Babel's helpers). */
function loadWithStore(code: string, modules: Record<string, unknown> = {}): Record<string, any> {
  const module = { exports: {} as Record<string, unknown> };
  const ctx: Record<string, unknown> = { module, exports: module.exports, require: (s: string) => (s === 'xtrjs/store' ? STORE_CORE : (modules[s] ?? req(s))), console: { warn() {}, log() {} } };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return module.exports;
}

function countNotices(m: Record<string, any>, act: (c: any) => void): string[] {
  const out: string[] = [];
  const c = new m.Cart('x');
  STORE_CORE.subscribe(c, (s: any) => s.count, (v: number, p: number) => out.push(`${p}>${v}`));
  act(c);
  return out;
}

test('Babel in Jest: a store notifies once per call to its members and to the exported function (the export is the wrapper)', { skip: !hasRN }, () => {
  const m = loadWithStore(transform(STORE_SRC, STORE_FILE, { caller: { name: 'babel-jest' }, envName: 'test' }));
  assert.deepEqual(countNotices(m, (c) => m.fill(c, 3)), ['0>3']);
  assert.deepEqual(countNotices(m, (c) => c.addTwo(1)), ['0>2']);
  assert.deepEqual([m.fill.name, m.fill.length], ['fill', 2]);
  // A re-export from another file is the same binding: the wrapper too.
  const again = loadWithStore(transform("export { fill as fillAll } from './store.xtr';\n", join(root, 'tests/fixtures/again.xtr.ts'), { caller: { name: 'babel-jest' }, envName: 'test' }), { './store.xtr': m });
  assert.equal(again.fillAll, m.fill);
});

test('Babel in production: without native code, the JavaScript store class is wrapped and `fill` notifies once', { skip: !hasRN }, () => {
  const m = loadWithStore(transform(STORE_SRC, STORE_FILE, { caller: METRO, envName: 'production' }));
  assert.deepEqual(countNotices(m, (c) => { m.fill(c, 2); c.add(1); }), ['0>2', '2>3']);
  assert.ok(new m.Cart('x') instanceof STORE_CORE.Store);
});
