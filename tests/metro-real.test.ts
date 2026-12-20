// The transformer with Metro's real API (the one in examples/rn-bench/node_modules): development and
// production bundles of tests/fixtures/metro, run in a vm context with and without global.__xtr.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { sourceHash } from '../packages/xtrjs/src/transform.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const RN = join(root, 'examples/rn-bench');
const FIX = join(root, 'tests/fixtures/metro');
const hasMetro = existsSync(join(RN, 'node_modules/metro/package.json'));
const req = createRequire(join(RN, 'package.json'));
const requireCjs = createRequire(import.meta.url);

async function bundle(entry: string, dev: boolean): Promise<string> {
  const Metro = req('metro');
  const { getDefaultConfig, mergeConfig } = req('@react-native/metro-config');
  const { withXtr } = requireCjs('../packages/xtrjs/src/metro/index.cjs');
  const base = getDefaultConfig(RN);
  const config = withXtr(
    mergeConfig(base, {
      projectRoot: FIX,
      watchFolders: [FIX],
      cacheStores: [],
      resetCache: true,
      maxWorkers: 2,
      reporter: { update() {} }, // without Metro's logo or progress in the test output
      resolver: { useWatchman: false },
      // No InitializeCore or RN polyfills: only how the fixture's modules are transformed matters.
      serializer: { getModulesRunBeforeMainModule: () => [], getPolyfills: () => [] },
      transformer: { babelTransformerPath: req.resolve('@react-native/metro-babel-transformer') },
    }),
  );
  const out = join(mkdtempSync(join(tmpdir(), 'xtr-metro-')), 'bundle.js');
  await Metro.runBuild(config, { entry: join(FIX, entry), dev, minify: false, platform: 'ios', out });
  return readFileSync(out, 'utf8');
}

function execute(code: string, xtr?: unknown) {
  const ctx: Record<string, unknown> = { console: { warn() {}, log() {}, error() {} } };
  vm.createContext(ctx);
  (vm.runInContext('globalThis', ctx) as Record<string, unknown>).__xtr = xtr;
  vm.runInContext(code, ctx);
  return vm.runInContext('globalThis.result', ctx) as { ema: unknown; twice: (x: number) => number; greeting: string };
}

const EMA_SRC = readFileSync(join(FIX, 'calc.xtr.ts'), 'utf8');
const native = { ema: () => 'native', __hashes: { ema: sourceHash(EMA_SRC) } };

test('real Metro, dev: the same wrapper as in production (native in Debug only if the build compiled it); without native, JS; the plain file is untouched', { skip: !hasMetro, timeout: 120_000 }, async () => {
  const code = await bundle('entry.ts', true);
  assert.ok(code.includes('__xtrPick'), 'wrapper in development too');
  assert.equal(execute(code, native).ema, native.ema);
  const r = execute(code);
  assert.deepEqual(Array.from((r.ema as (v: Float64Array, p: number) => Float64Array)(new Float64Array([4]), 3)), [4]);
  assert.equal(r.greeting, 'hola from flat.ts');
  assert.equal(r.twice(21), 42);
});

test('real Metro, production: wrapper with the native if present and JS fallback if not', { skip: !hasMetro, timeout: 120_000 }, async () => {
  const code = await bundle('entry.ts', false);
  assert.ok(code.includes('__xtrPick'));
  assert.equal(execute(code, native).ema, native.ema);
  const js = execute(code).ema as (v: Float64Array, p: number) => Float64Array;
  assert.equal(typeof js, 'function');
  assert.deepEqual(Array.from(js(new Float64Array([4]), 3)), [4]);
  assert.equal(execute(code).greeting, 'hola from flat.ts');
});

test('real Metro: a *.xtr.ts that imports another (without the extension); native only with the fingerprint of both files', { skip: !hasMetro, timeout: 120_000 }, async () => {
  const { loadProgram } = await import('../packages/xtrjs/src/compiler/frontend.ts');
  const { hashesWithImports } = await import('../packages/xtrjs/src/compiler/xtr-file.ts');
  const uses = join(FIX, 'uses.xtr.ts');
  const h = hashesWithImports(loadProgram([uses]).program);
  for (const dev of [true, false]) {
    const code = await bundle('entry-imports.ts', dev);
    const js = execute(code) as unknown as { quadruple: (p: { x: number }) => number };
    assert.equal(js.quadruple({ x: 1.5 }), 6);
    const native = { quadruple: () => 'native', doubleIt: () => 'native', __hashes: { quadruple: h.get(uses), doubleIt: h.get(join(FIX, 'geo.xtr.ts')) } };
    assert.equal((execute(code, native) as unknown as { quadruple: unknown }).quadruple, native.quadruple);
    // A native compiled with another version of geo.xtr.ts: uses.xtr.ts uses JavaScript.
    const old = { ...native, __hashes: { quadruple: sourceHash(readFileSync(uses, 'utf8')), doubleIt: 'other' } };
    assert.equal((execute(code, old) as unknown as { quadruple: (p: { x: number }) => number }).quadruple({ x: 1 }), 4);
  }
});

test('real Metro: a subset error is a TransformError with file, line, column and TSN', { skip: !hasMetro, timeout: 120_000 }, async () => {
  for (const dev of [true, false]) {
    await assert.rejects(bundle('entry-bad.ts', dev), (e: { type?: string; message: string; lineNumber?: number; column?: number; filename?: string; snippet?: string }) => {
      assert.equal(e.type, 'TransformError');
      // Each error only once, annotated inside the message (the phone only shows the message).
      assert.match(e.message, /bad\.xtr\.ts.*outside the XTR subset \(1 error\)\n/);
      assert.equal(`${e.message}\n${e.snippet ?? ''}`.match(/\^ TSN008/g)?.length, 1);
      assert.match(e.message, /help: not supported yet — contributions welcome, see \/\S*\/docs\/errors\/TSN008\.md/);
      assert.match(e.message, /const s = \/regexes are not supported\//);
      assert.ok(!e.snippet);
      assert.equal(e.lineNumber, 2);
      assert.equal(e.column, 12);
      assert.match(e.filename ?? '', /bad\.xtr\.ts$/);
      return true;
    });
  }
});
