// `xtrjs/store` and `xtrjs/store/persist` (store/persist.cjs): an app that only uses stores bundles none of the
// persistence code, and the two entries share one copy of every store's state, in Node (CommonJS and ESM) and in Metro
// with package exports on and off. With the real Metro of examples/rn-bench.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const RN = join(root, 'examples/rn-bench');
const PKG = process.env.XTR_ENTRY_PKG ?? join(root, 'packages/xtrjs');
const hasMetro = existsSync(join(RN, 'node_modules/metro/package.json'));
const req = createRequire(join(RN, 'package.json'));
const requireCjs = createRequire(import.meta.url);

const STORE_SRC = `import { Store } from 'xtrjs/store';
export class Notes extends Store {
  #text: string = '';
  write(t: string): void { this.#text = t; }
  get text(): string { return this.#text; }
}
`;
// The persistence code: none of it may reach an app that only imports xtrjs/store.
const PERSISTENCE = ['persist.cjs', 'format.cjs', 'files.cjs', 'bytes.cjs', 'lifecycle.cjs', 'lifecycle.native.cjs'];

async function bundle(dir: string, entry: string, exportsOn: boolean, minify: boolean): Promise<{ code: string; sources: string[] }> {
  const Metro = req('metro');
  const { getDefaultConfig, mergeConfig } = req('@react-native/metro-config');
  const { withXtr } = requireCjs(join(PKG, 'src/metro/index.cjs'));
  const config = withXtr(
    mergeConfig(getDefaultConfig(RN), {
      projectRoot: dir,
      watchFolders: [dir, PKG, join(RN, 'node_modules')],
      cacheStores: [],
      resetCache: true,
      maxWorkers: 1,
      reporter: { update() {} },
      resolver: { useWatchman: false, extraNodeModules: { xtrjs: PKG }, nodeModulesPaths: [join(RN, 'node_modules')], unstable_enablePackageExports: exportsOn,
        sourceExts: ['js', 'jsx', 'json', 'ts', 'tsx', 'cjs'],
        // React Native itself needs package exports: a stand-in with the AppState the lifecycle listener uses.
        resolveRequest: (ctx: any, name: string, platform: string) => (name === 'react-native' ? { type: 'sourceFile', filePath: join(dir, 'rn.js') } : ctx.resolveRequest(ctx, name, platform)),
      },
      serializer: { getModulesRunBeforeMainModule: () => [], getPolyfills: () => [] },
      transformer: { babelTransformerPath: req.resolve('@react-native/metro-babel-transformer') },
    }),
  );
  const out = join(mkdtempSync(join(tmpdir(), 'xtr-entries-out-')), 'bundle.js');
  await Metro.runBuild(config, { entry: join(dir, entry), dev: false, minify, platform: 'ios', out, sourceMap: true, sourceMapUrl: 'bundle.map' });
  const code = readFileSync(out, 'utf8');
  const map = JSON.parse(readFileSync(out.replace(/\.js$/, '.map'), 'utf8'));
  // An indexed map: one section per module.
  const sources = (map.sections ?? [{ map }]).flatMap((x: { map: { sources: string[] } }) => x.map.sources);
  rmSync(join(out, '..'), { recursive: true });
  return { code, sources };
}

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-entries-'));
  writeFileSync(join(dir, 'notes.xtr.ts'), STORE_SRC);
  writeFileSync(join(dir, 'rn.js'), 'exports.AppState = { addEventListener: function () { return { remove: function () {} }; } };\n');
  writeFileSync(join(dir, 'only-store.ts'), `import { subscribe } from 'xtrjs/store';\nimport { Notes } from './notes.xtr';\nconst n = new Notes();\nlet seen = '';\nsubscribe(n, (s) => s.text, (t) => { seen = t; });\nn.write('hi');\n(globalThis as any).result = seen;\n`);
  writeFileSync(join(dir, 'with-persist.ts'), `import * as core from 'xtrjs/store';\nimport { persist, flush } from 'xtrjs/store/persist';\nimport { Notes } from './notes.xtr';\nconst n = new Notes();\npersist(n, { name: 'notes' });\nn.write('saved');\nflush(n);\n(globalThis as any).result = [typeof (core as any).persist, n.text];\n`);
  return dir;
}

function run(code: string): unknown {
  const ctx: Record<string, unknown> = { console: { warn() {}, log() {}, error() {} }, setTimeout, clearTimeout };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return JSON.parse(JSON.stringify(vm.runInContext('globalThis.result', ctx)));
}

for (const exportsOn of [true, false]) {
  test(`real Metro, package exports ${exportsOn ? 'on' : 'off'}: an app that only uses xtrjs/store bundles none of the persistence code; with xtrjs/store/persist, one copy of the core`, { skip: !hasMetro, timeout: 300_000 }, async () => {
    const dir = project();
    const only = await bundle(dir, 'only-store.ts', exportsOn, false);
    const store = only.sources.filter((s) => s.includes('/store/'));
    assert.ok(store.some((s) => s.endsWith('/store/index.cjs')), store.join('\n'));
    for (const f of PERSISTENCE) assert.ok(!only.sources.some((s) => s.endsWith(`/store/${f}`)), `${f} is in the bundle`);
    assert.equal(run(only.code), 'hi');
    const both = await bundle(dir, 'with-persist.ts', exportsOn, false);
    assert.equal(both.sources.filter((s) => s.endsWith('/store/index.cjs')).length, 1);
    assert.ok(both.sources.some((s) => s.endsWith('/store/persist.cjs')));
    assert.deepEqual(run(both.code), ['undefined', 'saved']);
    rmSync(dir, { recursive: true });
  });
}

test('Node: xtrjs/store and xtrjs/store/persist share the core, from require and from import', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-entries-node-'));
  const body = (load: string) => `${load}
class Plain extends store.Store {}
let message;
try { persist.flush(new Plain()); } catch (e) { message = e.message; }
console.log(JSON.stringify([typeof store.persist, typeof persist.persist, message]));
`;
  writeFileSync(join(dir, 'a.cjs'), body("const store = require('xtrjs/store');\nconst persist = require('xtrjs/store/persist');"));
  writeFileSync(join(dir, 'b.mjs'), body("import * as store from 'xtrjs/store';\nimport * as persist from 'xtrjs/store/persist';"));
  // ESM and CommonJS in one program: an import of one entry and a require of the other.
  writeFileSync(join(dir, 'c.mjs'), body("import { createRequire } from 'node:module';\nconst store = await import('xtrjs/store');\nconst persist = createRequire(import.meta.url)('xtrjs/store/persist');"));
  // A self-reference to the package (its name) resolves from inside it: a link to it in node_modules does the same.
  const nm = join(dir, 'node_modules');
  requireCjs('node:fs').mkdirSync(nm);
  requireCjs('node:fs').symlinkSync(PKG, join(nm, 'xtrjs'));
  const expected = JSON.stringify(['undefined', 'function', '[xtr] flush: this store is not saved: call persist(store, { name }) first']);
  for (const f of ['a.cjs', 'b.mjs', 'c.mjs']) {
    const r = spawnSync(process.execPath, [join(dir, f)], { encoding: 'utf8', cwd: dir });
    assert.equal(r.stdout.trim(), expected, `${f}: ${r.stderr}`);
  }
  rmSync(dir, { recursive: true });
});

test('types: persist and flush come from xtrjs/store/persist; from xtrjs/store, an error that says where they are', async () => {
  const ts = (await import('typescript')).default;
  const dir = mkdtempSync(join(tmpdir(), 'xtr-entries-types-'));
  requireCjs('node:fs').mkdirSync(join(dir, 'node_modules'));
  requireCjs('node:fs').symlinkSync(PKG, join(dir, 'node_modules/xtrjs'));
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
  const good = join(dir, 'good.ts'), bad = join(dir, 'bad.ts');
  writeFileSync(good, [
    "import { Store } from 'xtrjs/store';",
    "import { persist, flush, erase, type PersistProblem } from 'xtrjs/store/persist';",
    'class Notes extends Store {}',
    'const n = new Notes();',
    "persist(n, { name: 'notes', onMismatch: (p: PersistProblem) => void p.keptAs });",
    'flush(n);',
    'erase(n);',
  ].join('\n'));
  writeFileSync(bad, ["import { Store, persist } from 'xtrjs/store';", 'class Notes extends Store {}', "persist(new Notes(), { name: 'notes' });"].join('\n'));
  const badErase = join(dir, 'bad-erase.ts');
  writeFileSync(badErase, ["import { Store, erase } from 'xtrjs/store';", 'class Notes extends Store {}', 'erase(new Notes());'].join('\n'));
  for (const resolution of [ts.ModuleResolutionKind.NodeNext, ts.ModuleResolutionKind.Bundler]) {
    const module = resolution === ts.ModuleResolutionKind.Bundler ? ts.ModuleKind.ESNext : ts.ModuleKind.NodeNext;
    const errors = (f: string) => ts.getPreEmitDiagnostics(ts.createProgram([f], { strict: true, noEmit: true, module, moduleResolution: resolution, types: [] })).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    assert.deepEqual(errors(good), []);
    assert.deepEqual(errors(bad), [`Argument of type 'Notes' is not assignable to parameter of type '"import { persist } from \\"xtrjs/store/persist\\""'.`]);
    assert.deepEqual(errors(badErase), [`Argument of type 'Notes' is not assignable to parameter of type '"import { erase } from \\"xtrjs/store/persist\\""'.`]);
  }
  rmSync(dir, { recursive: true });
});
