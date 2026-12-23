// Metro's cache and the *.xtr.ts files a transform was made from (src/metro/imports.cjs): with the real Metro of
// examples/rn-bench, a bundle built again with the same cache after only an imported file changed is the bundle of a
// clean build; and the wrapper of the cache stores, by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const RN = join(root, 'examples/rn-bench');
const PKG = join(root, 'packages/xtrjs');
const hasMetro = existsSync(join(RN, 'node_modules/metro/package.json'));
const req = createRequire(join(RN, 'package.json'));
const requireCjs = createRequire(import.meta.url);
const imports = requireCjs('../packages/xtrjs/src/metro/imports.cjs');
const { withXtr } = requireCjs('../packages/xtrjs/src/metro/index.cjs');

const SHOP = `import { Store } from 'xtrjs/store';
import { type Item } from './types.xtr';
export class Shop extends Store {
  #items: Item[] = [];
  add(text: string): void { const it = JSON.parse(text) as Item; this.#items.push(it); }
  count(): i32 { return this.#items.length; }
}
`;
const V1 = 'export type Item = { id: i32; name: string };\n';
const V2 = 'export type Item = { id: i32; name: string; price: f64 };\n';
const ENTRY = `import { Shop } from './shop.xtr';
import { __storePersist } from 'xtrjs/store';
(globalThis as any).result = { shape: __storePersist(new Shop()).shape, shop: new Shop() };
`;

// More exported functions: with experimentalImportSupport each `exports.X = X` goes to the end, after the record.
const MANY = Array.from({ length: 12 }, (_, i) => `export function helper${i}(x: i32): i32 { return (x + ${i}) | 0; }\n`).join('');

function project(many = false): string {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-metro-cache-'));
  writeFileSync(join(dir, 'shop.xtr.ts'), many ? SHOP + MANY : SHOP);
  writeFileSync(join(dir, 'types.xtr.ts'), V1);
  writeFileSync(join(dir, 'entry.ts'), ENTRY);
  return dir;
}

type How = { minify?: boolean; importSupport?: boolean; inlineRequires?: boolean };

async function bundle(dir: string, cache: string, how: How = {}): Promise<string> {
  const { minify = false, importSupport = false, inlineRequires = false } = how;
  // RN's Babel transformer keeps the first Babel config of the process, with experimentalImportSupport (as
  // disableImportExportTransform) in it: a fresh copy per bundle, as in a process of its own.
  delete requireCjs.cache[req.resolve('@react-native/metro-babel-transformer')];
  const Metro = req('metro');
  const { FileStore } = req('metro-cache');
  const { getDefaultConfig, mergeConfig } = req('@react-native/metro-config');
  const config = withXtr(
    mergeConfig(getDefaultConfig(RN), {
      projectRoot: dir,
      watchFolders: [dir, PKG, join(RN, 'node_modules')],
      cacheStores: [new FileStore({ root: cache })],
      resetCache: false,
      maxWorkers: 1,
      reporter: { update() {} },
      resolver: { useWatchman: false, extraNodeModules: { xtrjs: PKG }, nodeModulesPaths: [join(RN, 'node_modules')] },
      serializer: { getModulesRunBeforeMainModule: () => [], getPolyfills: () => [] },
      transformer: {
        babelTransformerPath: req.resolve('@react-native/metro-babel-transformer'),
        getTransformOptions: async () => ({ transform: { experimentalImportSupport: importSupport, inlineRequires } }),
      },
    }),
  );
  const out = join(mkdtempSync(join(tmpdir(), 'xtr-metro-out-')), 'bundle.js');
  await Metro.runBuild(config, { entry: join(dir, 'entry.ts'), dev: false, minify, platform: 'ios', out });
  return readFileSync(out, 'utf8');
}

function shapeOf(code: string): unknown {
  const ctx: Record<string, unknown> = { console: { warn() {}, log() {}, error() {} } };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return JSON.parse(JSON.stringify((vm.runInContext('globalThis.result', ctx) as { shape: unknown }).shape));
}

const fresh = () => mkdtempSync(join(tmpdir(), 'xtr-metro-store-'));
const RECORD = /xtr:imports types\.xtr\.ts=[0-9a-f]{16} #[0-9a-f]{16} :xtr/;

for (const minify of [false, true]) {
  test(`real Metro${minify ? ', minified' : ''}: after only an imported type changed, the same cache gives the bundle of a clean build`, { skip: !hasMetro, timeout: 300_000 }, async () => {
    const dir = project();
    const cache = fresh();
    const first = await bundle(dir, cache, { minify });
    assert.match(first, RECORD);
    writeFileSync(join(dir, 'types.xtr.ts'), V2);
    const warm = await bundle(dir, cache, { minify });
    const clean = await bundle(dir, fresh(), { minify });
    assert.equal(warm, clean);
    assert.notEqual(warm, first);
    assert.deepEqual(shapeOf(warm), shapeOf(clean));
    // Only a function of the imported file: the dependent is transformed again too (its fingerprint mixes that file's).
    writeFileSync(join(dir, 'types.xtr.ts'), V2 + 'export function cents(p: f64): i32 { return i32(p * 100); }\n');
    assert.equal(await bundle(dir, cache, { minify }), await bundle(dir, fresh(), { minify }));
    // The imported file removed: an error, as in a clean build, not the cached text.
    rmSync(join(dir, 'types.xtr.ts'));
    await assert.rejects(bundle(dir, cache, { minify }));
    rmSync(dir, { recursive: true });
    rmSync(cache, { recursive: true });
  });
}

// The transforms that move the record away from the end: experimentalImportSupport (on by default in Expo) puts every
// export after it, a minifier may move it, inlineRequires rewrites the requires around it. Source maps live beside the
// code in the cached value, and Metro caches no Hermes bytecode (hermesc runs on the bundle), so neither changes it.
const HOWS: [string, How, boolean][] = [];
for (const importSupport of [false, true]) {
  for (const minify of [false, true]) {
    for (const many of [false, true]) HOWS.push([`importSupport ${importSupport ? 'on' : 'off'}, ${minify ? 'minified' : 'not minified'}, ${many ? 'many' : 'few'} exports`, { importSupport, minify }, many]);
  }
}
HOWS.push(['importSupport on, inlineRequires, many exports', { importSupport: true, inlineRequires: true }, true]);
HOWS.push(['importSupport on, inlineRequires, minified, many exports', { importSupport: true, inlineRequires: true, minify: true }, true]);

for (const [name, how, many] of HOWS) {
  test(`real Metro, ${name}: a warm cache after an imported type changed gives the bundle of a clean build`, { skip: !hasMetro, timeout: 300_000 }, async () => {
    const dir = project(many);
    const cache = fresh();
    const first = await bundle(dir, cache, how);
    assert.match(first, RECORD);
    writeFileSync(join(dir, 'types.xtr.ts'), V2);
    const warm = await bundle(dir, cache, how);
    const clean = await bundle(dir, fresh(), how);
    assert.equal(warm, clean);
    assert.notEqual(warm, first);
    rmSync(dir, { recursive: true });
    rmSync(cache, { recursive: true });
  });
}

test('the record: relative paths, one hash per file; stale when a file changes or is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-imports-'));
  mkdirSync(join(dir, 'lib'));
  writeFileSync(join(dir, 'lib/a.xtr.ts'), 'a');
  writeFileSync(join(dir, 'b.xtr.ts'), '﻿b');
  const rec: string = imports.record(dir, [
    { file: join(dir, 'lib/a.xtr.ts'), text: 'a' },
    { file: join(dir, 'b.xtr.ts'), text: 'b' }, // TypeScript reads the text without its byte order mark
  ]);
  assert.match(rec, /^\n;export const __xtrI: string = "xtr:imports lib\/a\.xtr\.ts=[0-9a-f]{16} b\.xtr\.ts=[0-9a-f]{16} #[0-9a-f]{16} :xtr";\n$/);
  assert.ok(!rec.includes(dir), 'no absolute path');
  const code = `__d(function () {\nvar x = 1;${rec.replace(': string', '')}});`;
  assert.equal(imports.stale(dir, code), false);
  writeFileSync(join(dir, 'lib/a.xtr.ts'), 'a2');
  assert.equal(imports.stale(dir, code), true);
  writeFileSync(join(dir, 'lib/a.xtr.ts'), 'a');
  assert.equal(imports.stale(dir, code), false);
  // Anywhere in the text: the exports experimentalImportSupport moves after it, or what a minifier puts there.
  const moved = `${code.slice(0, -3)}\n${'exports.helper = helper;\n'.repeat(40)}});`;
  assert.equal(imports.stale(dir, moved), false);
  // A string of the user's code that looks like a record is not one, before or after the real record.
  const fake = JSON.stringify('xtr:imports lib/a.xtr.ts=0000000000000000 #0000000000000000 :xtr');
  assert.equal(imports.stale(dir, `var s = ${fake};${moved}`), false);
  assert.equal(imports.stale(dir, `${moved}\nvar s = ${fake};`), false);
  assert.equal(imports.stale(dir, `var s = ${fake};`), false, 'a fake record alone: not a module with imports');
  // The record lost (or unreadable) in a text that names __xtrI: a miss, never a hit.
  assert.equal(imports.stale(dir, 'exports.__xtrI = __xtrI;'), true);
  assert.equal(imports.stale(dir, `exports.__xtrI = ${fake};`), true);
  assert.equal(imports.stale(dir, code.replace(/#[0-9a-f]{16}/, '#ffffffffffffffff')), true);
  // A file edited in place is read again (the hashes are kept by size, times and inode).
  writeFileSync(join(dir, 'lib/a.xtr.ts'), 'b');
  assert.equal(imports.stale(dir, code), true);
  writeFileSync(join(dir, 'lib/a.xtr.ts'), 'a');
  assert.equal(imports.stale(dir, code), false);
  rmSync(join(dir, 'b.xtr.ts'));
  assert.equal(imports.stale(dir, code), true);
  rmSync(dir, { recursive: true });
});

test('the hashes of the files are read once while the files stay as they are', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-imports-'));
  writeFileSync(join(dir, 'a.xtr.ts'), 'a');
  const code = `x${imports.record(dir, [{ file: join(dir, 'a.xtr.ts'), text: 'a' }])}`;
  const fs = requireCjs('node:fs');
  const read = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = (...a: unknown[]) => (reads++, read(...(a as [string])));
  try {
    for (let i = 0; i < 5; i++) assert.equal(imports.stale(dir, code), false);
  } finally {
    fs.readFileSync = read;
  }
  assert.ok(reads <= 1, `${reads} reads`);
  rmSync(dir, { recursive: true });
});

test('the wrapped stores: a stale entry is a miss, any other value is returned as is, and the rest goes to the store', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-imports-'));
  writeFileSync(join(dir, 't.xtr.ts'), 't');
  const rec = imports.record(dir, [{ file: join(dir, 't.xtr.ts'), text: 't' }]);
  const fresh = { dependencies: [], output: [{ data: { code: `x${rec}});` }, type: 'js/module' }] };
  const plain = { dependencies: [], output: [{ data: { code: 'var y = 2;' }, type: 'js/module' }] };
  class Store {
    #m = new Map<string, unknown>();
    cleared = 0;
    get(k: Buffer) { return this.#m.get(k.toString('hex')) ?? null; }
    set(k: Buffer, v: unknown) { this.#m.set(k.toString('hex'), v); }
    clear() { this.cleared++; }
  }
  class Later extends Store {
    get(k: Buffer) { return Promise.resolve(super.get(k)) as any; }
  }
  const a = Buffer.from('a'), b = Buffer.from('b');
  const roots = { projectRoot: dir, transformer: {} };
  for (const S of [Store, Later]) {
    const s = new S();
    const [w] = withXtr({ ...roots, cacheStores: [s] }).cacheStores;
    w.set(a, fresh);
    w.set(b, plain);
    assert.equal(await w.get(a), fresh);
    assert.equal(await w.get(b), plain);
    assert.equal(await w.get(Buffer.from('c')), null);
    writeFileSync(join(dir, 't.xtr.ts'), 't2');
    assert.equal(await w.get(a), null);
    assert.equal(await w.get(b), plain);
    writeFileSync(join(dir, 't.xtr.ts'), 't');
    w.clear();
    assert.equal(s.cleared, 1);
    assert.equal(w.constructor, S); // Metro names a store by `name ?? constructor.name`
    assert.equal(withXtr({ ...roots, cacheStores: [w] }).cacheStores[0], w, 'wrapped once');
  }
  // The function form, and none (Metro's default FileStore, from the metro-cache the project resolves).
  const fn = withXtr({ ...roots, cacheStores: () => [new Store()] }).cacheStores;
  assert.equal(typeof fn, 'function');
  const [f] = fn({});
  f.set(a, fresh);
  assert.equal(await f.get(a), fresh);
  if (hasMetro) {
    const none = withXtr({ projectRoot: RN, transformer: {} }).cacheStores;
    assert.equal(none.length, 1);
    assert.equal(none[0].constructor, req('metro-cache').FileStore);
  }
  rmSync(dir, { recursive: true });
});

test('the wrapped stores cost a small part of reading the entry, with or without a record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-imports-'));
  writeFileSync(join(dir, 't.xtr.ts'), 't');
  const body = 'var a = 1;\n'.repeat(20_000);
  const rec = imports.record(dir, [{ file: join(dir, 't.xtr.ts'), text: 't' }]);
  const entry = (code: string) => ({ dependencies: [], output: [{ data: { code }, type: 'js/module' }] });
  // The best of ten rounds: a pause of a busy machine makes a round slower, never faster.
  const per = (f: () => void, n = 200) => {
    let best = Infinity;
    for (let round = 0; round < 10; round++) {
      const t = process.hrtime.bigint();
      for (let i = 0; i < n; i++) f();
      best = Math.min(best, Number(process.hrtime.bigint() - t) / n);
    }
    return best;
  };
  // Metro's FileStore parses the entry from JSON: the check must be a small part of that.
  const json = JSON.stringify(entry(body));
  const parse = per(() => JSON.parse(json), 20);
  for (const [what, code] of [['no record', body], ['a record at the end', body + rec], ['a record before 40 exports', body + rec + 'exports.h = h;\n'.repeat(40)]] as const) {
    const e = entry(code);
    const ns = per(() => imports.staleEntry(dir, e));
    assert.ok(ns < parse / 10, `${what}: ${ns.toFixed(0)} ns per entry of 220 KB, and parsing it takes ${parse.toFixed(0)} ns`);
  }
  rmSync(dir, { recursive: true });
});
