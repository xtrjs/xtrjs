// `xtr init` and `xtr doctor` with ESLint: the xtrjs/eslint plugin in eslint.config.* or .eslintrc.js, idempotent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { doctor } from '../packages/xtrjs/src/doctor.ts';
import { editEslintFlat, editEslintLegacy, init } from '../packages/xtrjs/src/init.ts';

function app(fileMap: Record<string, string>): string {
  const p = mkdtempSync(join(tmpdir(), 'xtr-init-eslint-'));
  for (const [f, t] of Object.entries({ 'package.json': '{"name":"ExampleApp"}\n', ...fileMap })) {
    mkdirSync(dirname(join(p, f)), { recursive: true });
    writeFileSync(join(p, f), t);
  }
  return p;
}

// The one from `npx @react-native-community/cli init --version 0.89.0` (ESLint 8.57, .eslintrc).
const RN_ESLINTRC = "module.exports = {\n  root: true,\n  extends: '@react-native',\n};\n";

/** Evaluates a .eslintrc.js: require.resolve returns the name, to see what ends up in extends. */
const eslintrcOf = (text: string) => {
  const module = { exports: {} as { extends?: unknown } };
  const req = Object.assign(() => ({}), { resolve: (x: string) => `resolved:${x}` });
  vm.runInNewContext(text, { module, require: req });
  return JSON.parse(JSON.stringify(module.exports));
};

test('init on the RN 0.89 template (.eslintrc.js): adds xtrjs/eslint/legacy to extends; the second time changes nothing', () => {
  const p = app({ '.eslintrc.js': RN_ESLINTRC, 'babel.config.js': "module.exports = {\n  presets: ['module:@react-native/babel-preset'],\n};\n" });
  const c = init({ project: p }).find((x) => x.file === '.eslintrc.js')!;
  assert.equal(c.status, 'updated');
  const text = readFileSync(join(p, '.eslintrc.js'), 'utf8');
  assert.equal(text, "module.exports = {\n  root: true,\n  extends: ['@react-native', require.resolve('xtrjs/eslint/legacy')],\n};\n");
  assert.deepEqual(eslintrcOf(text), { root: true, extends: ['@react-native', 'resolved:xtrjs/eslint/legacy'] });
  assert.equal(init({ project: p }).find((x) => x.file === '.eslintrc.js')!.status, 'unchanged');
  assert.equal(readFileSync(join(p, '.eslintrc.js'), 'utf8'), text);
});

test('editEslintLegacy: extends as a list (on one line or several), no extends, and an unknown shape', () => {
  assert.equal(
    editEslintLegacy("module.exports = { extends: ['a', 'b'] };\n"),
    "module.exports = { extends: ['a', 'b', require.resolve('xtrjs/eslint/legacy')] };\n",
  );
  assert.equal(
    editEslintLegacy("module.exports = {\n  extends: [\n    'a',\n    'b',\n  ],\n};\n"),
    "module.exports = {\n  extends: [\n    'a',\n    'b',\n    require.resolve('xtrjs/eslint/legacy'),\n  ],\n};\n",
  );
  assert.equal(editEslintLegacy('module.exports = {\n  root: true,\n};\n'), "module.exports = {\n  extends: [require.resolve('xtrjs/eslint/legacy')],\n  root: true,\n};\n");
  assert.equal(editEslintLegacy('const c = makeConfig();\nexport default c;\n'), null);
});

test('editEslintFlat: export default [ … ], defineConfig([ … ]), tseslint.config(…), CommonJS, and an unknown shape', () => {
  assert.equal(
    editEslintFlat("import js from '@eslint/js';\n\nexport default [\n  js.configs.recommended,\n];\n"),
    "import js from '@eslint/js';\nimport xtr from 'xtrjs/eslint';\n\nexport default [\n  ...xtr.configs.recommended,\n  js.configs.recommended,\n];\n",
  );
  assert.equal(
    editEslintFlat("import { defineConfig } from 'eslint/config';\nexport default defineConfig([{ rules: {} }]);\n"),
    "import { defineConfig } from 'eslint/config';\nimport xtr from 'xtrjs/eslint';\nexport default defineConfig([...xtr.configs.recommended, { rules: {} }]);\n",
  );
  assert.equal(
    editEslintFlat("import tseslint from 'typescript-eslint';\nexport default tseslint.config(\n  tseslint.configs.recommended,\n);\n"),
    "import tseslint from 'typescript-eslint';\nimport xtr from 'xtrjs/eslint';\nexport default tseslint.config(\n  xtr.configs.recommended,\n  tseslint.configs.recommended,\n);\n",
  );
  assert.equal(
    editEslintFlat("'use strict';\nmodule.exports = [{ rules: {} }];\n"),
    "'use strict';\nconst xtr = require('xtrjs/eslint');\nmodule.exports = [...xtr.configs.recommended, { rules: {} }];\n",
  );
  assert.equal(editEslintFlat('export default config;\n'), null);
  const ready = "import xtr from 'xtrjs/eslint';\nexport default [...xtr.configs.recommended];\n";
  assert.equal(editEslintFlat(ready), ready);
});

test('init edits eslint.config.mjs; with .eslintrc.json it asks for a manual change; without ESLint it says nothing', () => {
  const flat = app({ 'eslint.config.mjs': 'export default [\n  { rules: {} },\n];\n' });
  assert.equal(init({ project: flat }).find((x) => x.file === 'eslint.config.mjs')!.status, 'updated');
  assert.match(readFileSync(join(flat, 'eslint.config.mjs'), 'utf8'), /\.\.\.xtr\.configs\.recommended/);

  const json = app({ '.eslintrc.json': '{ "extends": "@react-native" }\n' });
  const c = init({ project: json }).find((x) => x.file === '.eslintrc.json')!;
  assert.equal(c.status, 'manual');
  assert.match(c.detail, /xtrjs\/eslint\/legacy/);

  const bareApp = app({});
  assert.ok(!init({ project: bareApp }).some((x) => /eslint/i.test(x.file)));

  const noFile = app({ 'package.json': '{"devDependencies":{"eslint":"^9.0.0"}}' });
  assert.equal(init({ project: noFile }).find((x) => x.file === 'eslint.config.js')!.status, 'manual');
});

test('init --dry-run does not touch the ESLint configuration', () => {
  const p = app({ '.eslintrc.js': RN_ESLINTRC });
  assert.equal(init({ project: p, dryRun: true }).find((x) => x.file === '.eslintrc.js')!.status, 'updated');
  assert.equal(readFileSync(join(p, '.eslintrc.js'), 'utf8'), RN_ESLINTRC);
});

const fakeEnv = { nodeVersion: 'v26.13.1', home: tmpdir(), vars: {}, run: () => null };

test('doctor: ESLint without the plugin → fix npx xtr init; with it, ok; without ESLint, not checked', () => {
  const p = app({ '.eslintrc.js': RN_ESLINTRC });
  const eslintCheck = doctor({ project: p, env: fakeEnv }).find((c) => c.name === 'ESLint')!;
  assert.equal(eslintCheck.ok, false);
  assert.equal(eslintCheck.fix, 'npx xtr init');
  init({ project: p });
  assert.equal(doctor({ project: p, env: fakeEnv }).find((c) => c.name === 'ESLint')!.ok, true);
  assert.equal(doctor({ project: app({}), env: fakeEnv }).find((c) => c.name === 'ESLint'), undefined);
});
