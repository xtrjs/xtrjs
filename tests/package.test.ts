// The single package: its name, version, CLI name and exported subpaths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'packages/xtrjs/package.json'), 'utf8'));

test('a single package named xtrjs with the xtr CLI', () => {
  assert.equal(pkg.name, 'xtrjs');
  assert.match(pkg.version, /^\d+\.\d+\.\d+(-beta\.\d+)?$/);
  assert.equal(pkg.engines.node, '>=22.18');
  assert.deepEqual(Object.keys(pkg.bin), ['xtr']);
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.deepEqual(rootPkg.workspaces, ['packages/xtrjs']);
});

test('package subpaths: babel, metro, types, runtime and the compiler API', () => {
  for (const sub of ['.', './babel', './metro', './metro/transformer', './types', './runtime', './store', './store/persist', './store/lifecycle', './react', './package.json']) {
    assert.ok(pkg.exports[sub], `missing export ${sub}`);
  }
});

test('xtrjs/react: React is an optional peer, and the hook loads the same core file as xtrjs/store', () => {
  assert.ok(pkg.files.includes('react'));
  assert.equal(pkg.peerDependencies.react, '>=19');
  assert.equal(pkg.peerDependenciesMeta.react.optional, true);
  const core = createRequire(join(root, 'packages/xtrjs/react/index.cjs')).resolve('xtrjs/store');
  assert.equal(core, join(root, 'packages/xtrjs/store/index.cjs'));
});

test('xtrjs/store/lifecycle: the React Native file only under the react-native condition, and both files are packed', () => {
  assert.deepEqual(pkg.exports['./store/lifecycle'], { 'react-native': './store/lifecycle.native.cjs', default: './store/lifecycle.cjs' });
  const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: join(root, 'packages/xtrjs'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const packed = (JSON.parse(r.stdout)[0].files as { path: string }[]).map((f) => f.path);
  for (const f of ['store/index.cjs', 'store/persist.cjs', 'store/persist.d.cts', 'store/files.cjs', 'store/format.cjs', 'store/bytes.cjs', 'store/lifecycle.cjs', 'store/lifecycle.native.cjs']) assert.ok(packed.includes(f), f);
});
