// `xtr init` on the React Native 0.89 template files (and variants): idempotent and with --dry-run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { editBabel, editTsconfig, init, PRELUDE } from '../packages/xtrjs/src/init.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'packages/xtrjs/src/cli.ts');

// The ones from `npx @react-native-community/cli init --version 0.89.0`.
const TEMPLATE = {
  'package.json': '{"name":"ExampleApp"}\n',
  'babel.config.js': "module.exports = {\n  presets: ['module:@react-native/babel-preset'],\n};\n",
  'tsconfig.json': '{\n  "extends": "@react-native/typescript-config",\n  "include": ["**/*.ts", "**/*.tsx"],\n  "exclude": ["**/node_modules", "**/Pods"]\n}\n',
  '.gitignore': '# OSX\n#\n.DS_Store\n\nnode_modules/\n',
  'ios/Podfile': "platform :ios, '15.1'\n",
};

function app(fileMap: Record<string, string> = TEMPLATE): string {
  const p = mkdtempSync(join(tmpdir(), 'xtr-init-'));
  for (const [f, t] of Object.entries(fileMap)) {
    mkdirSync(dirname(join(p, f)), { recursive: true });
    writeFileSync(join(p, f), t);
  }
  return p;
}

const babelOf = (text: string) => {
  const module = { exports: {} as { presets?: unknown[]; plugins?: unknown[] } };
  vm.runInNewContext(text, { module });
  return JSON.parse(JSON.stringify(module.exports)) as typeof module.exports; // objects of this context
};
const tsconfigOf = (text: string) => ts.parseConfigFileTextToJson('tsconfig.json', text).config;

test('init on the RN 0.89 template: Babel plugin, /.xtr/ in .gitignore and the prelude in "files"', () => {
  const p = app();
  const changes = init({ project: p });
  assert.deepEqual(changes.map((c) => [c.file, c.status]), [
    ['babel.config.js', 'updated'],
    ['.gitignore', 'updated'],
    ['tsconfig.json', 'updated'],
  ]);
  assert.deepEqual(babelOf(readFileSync(join(p, 'babel.config.js'), 'utf8')), { presets: ['module:@react-native/babel-preset'], plugins: ['xtrjs/babel'] });
  assert.match(readFileSync(join(p, '.gitignore'), 'utf8'), /^\/\.xtr\/$/m);
  const tsc = tsconfigOf(readFileSync(join(p, 'tsconfig.json'), 'utf8'));
  assert.deepEqual(tsc.files, [PRELUDE]);
  assert.equal(tsc.extends, '@react-native/typescript-config');
  assert.deepEqual(tsc.include, ['**/*.ts', '**/*.tsx']);
});

test('init is idempotent: the second run changes nothing', () => {
  const p = app();
  init({ project: p });
  const before = Object.keys(TEMPLATE).map((f) => readFileSync(join(p, f), 'utf8'));
  const changes = init({ project: p });
  assert.ok(changes.every((c) => c.status === 'unchanged'), JSON.stringify(changes));
  assert.deepEqual(Object.keys(TEMPLATE).map((f) => readFileSync(join(p, f), 'utf8')), before);
});

test('init --dry-run says what it would change and writes nothing', () => {
  const p = app();
  const changes = init({ project: p, dryRun: true });
  assert.deepEqual(changes.map((c) => c.status), ['updated', 'updated', 'updated']);
  for (const [f, t] of Object.entries(TEMPLATE)) assert.equal(readFileSync(join(p, f), 'utf8'), t, f);
});

test('init creates babel.config.js and .gitignore if missing; without tsconfig.json it does nothing about it', () => {
  const p = app({ 'package.json': '{}' });
  const changes = init({ project: p });
  assert.deepEqual(changes.map((c) => [c.file, c.status]), [
    ['babel.config.js', 'created'],
    ['.gitignore', 'created'],
    ['tsconfig.json', 'skipped'],
  ]);
  assert.deepEqual(babelOf(readFileSync(join(p, 'babel.config.js'), 'utf8')).plugins, ['xtrjs/babel']);
});

test('editBabel: existing plugins (inline, multi-line and empty) and a config it cannot edit', () => {
  assert.deepEqual(babelOf(editBabel("module.exports = {\n  presets: ['x'],\n  plugins: ['a'],\n};\n")!).plugins, ['xtrjs/babel', 'a']);
  assert.deepEqual(babelOf(editBabel("module.exports = {\n  plugins: [\n    'a',\n    ['b', {}],\n  ],\n};\n")!).plugins, ['xtrjs/babel', 'a', ['b', {}]]);
  assert.deepEqual(babelOf(editBabel("module.exports = { plugins: [] };\n")!).plugins, ['xtrjs/babel']);
  assert.deepEqual(babelOf(editBabel("module.exports = {\n  presets: ['x']\n};\n")!), { presets: ['x'], plugins: ['xtrjs/babel'] });
  assert.equal(editBabel('module.exports = function (api) { return {}; };\n'), null);
});

test('editBabel: after React Compiler\'s plugin, as a name or with options, inline or one per line; idempotent', () => {
  const cases: [string, unknown[]][] = [
    ["module.exports = { plugins: ['babel-plugin-react-compiler'] };\n", ['babel-plugin-react-compiler', 'xtrjs/babel']],
    ["module.exports = { plugins: ['a', 'babel-plugin-react-compiler', 'b'] };\n", ['a', 'babel-plugin-react-compiler', 'xtrjs/babel', 'b']],
    ['module.exports = { plugins: ["babel-plugin-react-compiler", "b"] };\n', ['babel-plugin-react-compiler', 'xtrjs/babel', 'b']],
    ["module.exports = {\n  plugins: [\n    ['babel-plugin-react-compiler', { target: '19', sources: (f) => !/[\\]\\[]/.test(f) }],\n    'b',\n  ],\n};\n", [['babel-plugin-react-compiler', { target: '19' }], 'xtrjs/babel', 'b']],
    ["module.exports = {\n  plugins: [\n    'a',\n    ['babel-plugin-react-compiler', {}]\n  ],\n};\n", ['a', ['babel-plugin-react-compiler', {}], 'xtrjs/babel']],
  ];
  for (const [text, want] of cases) {
    const once = editBabel(text)!;
    const plugins = babelOf(once).plugins.map((p: unknown) => (Array.isArray(p) ? [p[0], typeof p[1] === 'object' && p[1] !== null && 'target' in p[1] ? { target: (p[1] as { target: string }).target } : p[1]] : p));
    assert.deepEqual(plugins, want, once);
    assert.equal(editBabel(once), once, 'idempotent');
  }
});

test('init: a babel.config.js it cannot edit is left as a manual step (without breaking it)', () => {
  const text = 'module.exports = function (api) {\n  return { presets: [] };\n};\n';
  const p = app({ ...TEMPLATE, 'babel.config.js': text });
  const c = init({ project: p }).find((x) => x.file === 'babel.config.js')!;
  assert.equal(c.status, 'manual');
  assert.match(c.detail, /xtrjs\/babel/);
  assert.equal(readFileSync(join(p, 'babel.config.js'), 'utf8'), text);
});

test('editTsconfig: keeps comments and adds to an existing "files"', () => {
  const source = '{\n  // comment\n  "extends": "x",\n  "files": ["a.d.ts"]\n}\n';
  const r = editTsconfig(source)!;
  assert.match(r, /\/\/ comment/);
  assert.deepEqual(tsconfigOf(r).files, [PRELUDE, 'a.d.ts']);
  assert.deepEqual(tsconfigOf(editTsconfig('{}\n')!).files, [PRELUDE]);
  assert.equal(editTsconfig('{ not json'), null);
});

test('init in a SwiftPM app runs `npx react-native spm update` (and not with --dry-run)', () => {
  const p = app({ ...TEMPLATE, 'ios/ReactNativeSPM/ReactNativeSPM.xcconfig': '' });
  const calls: string[][] = [];
  const run = (cmd: string, args: string[]) => (calls.push([cmd, ...args]), { status: 0, output: '' });
  init({ project: p, dryRun: true, run });
  assert.deepEqual(calls, []);
  const c = init({ project: p, run }).at(-1)!;
  assert.deepEqual(calls, [['npx', 'react-native', 'spm', 'update']]);
  assert.equal(c.status, 'ran');
});

test('cli init: prints each file and what it did; --dry-run does not write', () => {
  const p = app();
  const dry = spawnSync('node', [cli, 'init', '--project', p, '--dry-run'], { encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry run/i);
  assert.match(dry.stdout, /babel\.config\.js: would update/);
  assert.equal(readFileSync(join(p, 'babel.config.js'), 'utf8'), TEMPLATE['babel.config.js']);
  const r = spawnSync('node', [cli, 'init', '--project', p], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /babel\.config\.js: updated/);
  assert.match(r.stdout, /tsconfig\.json: updated/);
  const another = spawnSync('node', [cli, 'init', '--project', p], { encoding: 'utf8' });
  assert.match(another.stdout, /babel\.config\.js: unchanged/);
});
