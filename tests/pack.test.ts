// The tarball `npm run pack:local` makes (what release.yml publishes), installed in a fresh project: React Native
// autolinking reads its react-native.config with the community CLI's sync and async loaders and with Expo's, and
// TypeScript reads the types of xtrjs/store, xtrjs/store/persist and xtrjs/react as `bundler`, and as `node16` from an
// ES module and from a CommonJS one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const RN = join(root, 'examples/rn-bench');
const reqRN = createRequire(join(RN, 'package.json'));
const reqRoot = createRequire(join(root, 'package.json'));
const hasCli = existsSync(join(RN, 'node_modules/@react-native-community/cli-config/package.json'));

const work = mkdtempSync(join(tmpdir(), 'xtr-pack-'));
after(() => rmSync(work, { recursive: true, force: true }));

let installed: string | undefined;
/** The packed package, extracted as node_modules/xtrjs of a fresh project (packed once for the whole file). */
function app(): string {
  if (installed) return installed;
  const r = spawnSync(process.execPath, [join(root, 'scripts/pack-local.ts')], { cwd: root, encoding: 'utf8', env: { ...process.env, XTR_PACK_OUT: join(work, 'out') } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tgz = readdirSync(join(work, 'out/dist')).find((f) => f.endsWith('.tgz'))!;
  const dir = join(work, 'app');
  mkdirSync(join(dir, 'node_modules/xtrjs'), { recursive: true });
  const x = spawnSync('tar', ['-xzf', join(work, 'out/dist', tgz), '-C', join(dir, 'node_modules/xtrjs'), '--strip-components', '1'], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stderr);
  writeFileSync(join(dir, 'package.json'), '{ "name": "app", "private": true }');
  return (installed = dir);
}

test('the tarball: autolinking reads react-native.config with the CLI\'s sync and async loaders, and with Expo\'s', { skip: !hasCli, timeout: 300_000 }, async () => {
  const pkg = join(app(), 'node_modules/xtrjs');
  const { readDependencyConfigFromDisk, readDependencyConfigFromDiskAsync } = reqRN('@react-native-community/cli-config/build/readConfigFromDisk.js');
  const want = 'new XtrPackage(getApplicationContext())';
  assert.equal(readDependencyConfigFromDisk(pkg, 'xtrjs').dependency.platforms.android?.packageInstance, want, 'sync loader');
  assert.equal((await readDependencyConfigFromDiskAsync(pkg, 'xtrjs')).dependency.platforms.android?.packageInstance, want, 'async loader');
  const { loadConfigAsync } = reqRoot('expo-modules-autolinking/build/reactNativeConfig/config.js');
  assert.equal((await loadConfigAsync(pkg))?.dependency?.platforms?.android?.packageInstance, want, "Expo's loader");
});

test('the tarball: the types of the three entries, as bundler, and as node16 from ESM and from CommonJS', { timeout: 300_000 }, () => {
  const dir = app();
  const use = (imp: (m: string, names: string) => string) => [
    imp('xtrjs/store', 'Store, subscribe, type Transient'),
    imp('xtrjs/store/persist', 'persist, flush, erase, type PersistProblem'),
    imp('xtrjs/react', 'useStore'),
    'class Notes extends Store { text = "" }',
    'const n = new Notes();',
    "persist(n, { name: 'notes', onMismatch: (p: PersistProblem) => void p.keptAs });",
    'flush(n);',
    'erase(n);',
    'subscribe(n, (s) => s.text, () => {});',
    'const t: Transient<string> = "x";',
    'void t;',
    'void useStore;',
  ].join('\n');
  const esm = (m: string, names: string) => `import { ${names} } from '${m}';`;
  writeFileSync(join(dir, 'a.ts'), use(esm));
  writeFileSync(join(dir, 'b.mts'), use(esm));
  writeFileSync(join(dir, 'c.cts'), use(esm)); // a .cts compiles its imports to require()
  const check = (file: string, module: ts.ModuleKind, moduleResolution: ts.ModuleResolutionKind) => {
    const program = ts.createProgram([join(dir, file)], { strict: true, noEmit: true, module, moduleResolution, types: [], skipLibCheck: false, target: ts.ScriptTarget.ES2022 });
    return ts.getPreEmitDiagnostics(program).map((d) => `${d.file ? d.file.fileName.slice(dir.length) : ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
  };
  assert.deepEqual(check('a.ts', ts.ModuleKind.ESNext, ts.ModuleResolutionKind.Bundler), [], 'bundler');
  assert.deepEqual(check('b.mts', ts.ModuleKind.Node16, ts.ModuleResolutionKind.Node16), [], 'node16, ESM');
  assert.deepEqual(check('c.cts', ts.ModuleKind.Node16, ts.ModuleResolutionKind.Node16), [], 'node16, CommonJS');
  assert.deepEqual(check('c.cts', ts.ModuleKind.NodeNext, ts.ModuleResolutionKind.NodeNext), [], 'nodenext, CommonJS');
});
