// persist in Jest and Vitest: the save scheduled 1 s after a change never runs or prints after its test file ended (the
// next file in the same worker would see `You are trying to import a file after the Jest environment has been torn
// down` and a persist error), nothing keeps the process alive, and tests with fake timers still see the 1 s and 5 s
// saves. Real Jest and Vitest, on a project whose node_modules/xtrjs links to packages/xtrjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

// node_modules/xtrjs is a link: Vite keeps its path (preserveSymlinks), so the package is external as when installed.
const root = fileURLToPath(new URL('..', import.meta.url));
const PKG = join(root, 'packages/xtrjs');
const STORE = join(PKG, 'store');
const req = createRequire(join(root, 'package.json'));

const TODOS = `import { Store } from 'xtrjs/store';
export type Todo = { id: i32; text: string };
export class Todos extends Store {
  #todos: Todo[] = [];
  #next: i32 = 1;
  add(text: string): void { this.#todos.push({ id: this.#next, text }); this.#next = (this.#next + 1) | 0; }
  get size(): i32 { return this.#todos.length; }
}
`;
const STORES = `const { persist } = require('xtrjs/store/persist');
const { Todos } = require('./todos.xtr');
const todos = new Todos();
persist(todos, { name: 'todos' });
module.exports = { todos };
`;
// The guide's test: a change, and the file ends before the save 1 s later.
const GUIDE = (it: string) => `beforeEach(() => ${it}.resetModules());
test('a new todo', () => {
  const { todos } = require('./stores');
  todos.add('milk');
  expect(todos.size).toBe(1);
});
test('a new todo again, empty files', () => {
  const { todos } = require('./stores');
  expect(todos.size).toBe(0);
});
`;
// Fake timers: the save 1 s after the last change, and at most 5 s after the first one.
const TIMED = (it: string, files: string) => `const saved = () => require(${JSON.stringify(files)}).files().read('todos') !== null;
test('fake timers see the saves', () => {
  ${it === 'jest' ? 'jest.useFakeTimers()' : 'vi.useFakeTimers()'};
  const { todos } = require('./stores');
  todos.add('a');
  ${it}.advanceTimersByTime(999);
  expect(saved()).toBe(false);
  ${it}.advanceTimersByTime(1);
  expect(saved()).toBe(true);
  // Changes every 800 ms: never 1 s without one, so the save comes 5 s after the first (at the 7th, 5.6 s).
  require(${JSON.stringify(files)}).files().remove('todos');
  for (let i = 0; i < 7; i++) { todos.add('b'); ${it}.advanceTimersByTime(800); }
  expect(saved()).toBe(true);
  ${it === 'jest' ? 'jest.useRealTimers()' : 'vi.useRealTimers()'};
});
`;
// Vitest: ESM, one store per file (Node's require in a test file does not go through Vite).
// Each file its own store module: with isolate: false the files share one module graph.
const STORES_ESM = (name: string) => `import { persist } from 'xtrjs/store/persist';
import { Todos } from './todos.xtr';
export const todos = new Todos();
persist(todos, { name: '${name}' });
`;
const GUIDE_ESM = `import { todos } from './stores-a.mjs';
test('a new todo', () => {
  todos.add('milk');
  expect(todos.size).toBe(1);
});
`;
const TIMED_ESM = (files: string) => `import { createRequire } from 'node:module';
import { todos } from './stores-b.mjs';
const files = createRequire(import.meta.url)(${JSON.stringify(files)}).files();
const saved = () => files.read('todos') !== null;
test('fake timers see the saves', () => {
  vi.useFakeTimers();
  todos.add('a');
  vi.advanceTimersByTime(999);
  expect(saved()).toBe(false);
  vi.advanceTimersByTime(1);
  expect(saved()).toBe(true);
  files.remove('todos');
  for (let i = 0; i < 7; i++) { todos.add('b'); vi.advanceTimersByTime(800); }
  expect(saved()).toBe(true);
  vi.useRealTimers();
});
test('one more change, and the file ends before its save', () => { todos.add('c'); });
`;
const SLOW = `test('another file in the same worker, longer than the save', async () => { await new Promise((r) => setTimeout(r, 2000)); });\n`;

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-runners-'));
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(PKG, join(dir, 'node_modules/xtrjs'));
  writeFileSync(join(dir, 'package.json'), '{ "name": "app", "private": true }');
  writeFileSync(join(dir, 'todos.xtr.ts'), TODOS);
  writeFileSync(join(dir, 'stores.js'), STORES);
  return dir;
}

function quiet(out: string): string[] {
  // What persist or the runner said about a file that had ended.
  return out.split('\n').filter((l) => /torn down|Cannot log after|\[xtr\]|encode is not a function|ReferenceError|open handle/i.test(l));
}

test('Jest: the save of a test file that ended does not run in the next one, and fake timers see the 1 s and 5 s saves', { timeout: 300_000 }, () => {
  const dir = project();
  try {
    writeFileSync(join(dir, 'babel.config.js'), `module.exports = { plugins: [${JSON.stringify(join(PKG, 'src/babel.cjs'))}, ${JSON.stringify(req.resolve('@babel/plugin-transform-modules-commonjs'))}], presets: [${JSON.stringify(req.resolve('@babel/preset-typescript'))}] };\n`);
    writeFileSync(join(dir, 'a-guide.test.js'), GUIDE('jest'));
    writeFileSync(join(dir, 'b-timed.test.js'), TIMED('jest', join(STORE, 'files.cjs')));
    writeFileSync(join(dir, 'z-slow.test.js'), SLOW);
    const r = spawnSync(process.execPath, [join(root, 'node_modules/jest/bin/jest.js'), '--rootDir', dir, '--runInBand', '--no-cache', '--detectOpenHandles', '--testMatch', '**/*.test.js'], { cwd: dir, encoding: 'utf8', timeout: 240_000 });
    const out = stripVTControlCharacters(r.stdout + r.stderr); // runners colour their output on GitHub Actions
    assert.equal(r.status, 0, out);
    assert.match(out, /Tests:\s+4 passed, 4 total/, out);
    assert.deepEqual(quiet(out), [], out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const isolate of [true, false]) {
  test(`Vitest (isolate: ${isolate}): the save of a test file that ended does not run in the next one, and fake timers see the saves`, { timeout: 300_000 }, () => {
    const dir = project();
    try {
      writeFileSync(join(dir, 'vitest.config.mjs'), `import xtr from ${JSON.stringify(join(PKG, 'src/vitest.ts'))};\nexport default { plugins: [xtr()], resolve: { preserveSymlinks: true }, test: { globals: true, isolate: ${isolate}, fileParallelism: false, include: ['*.test.js'] } };\n`);
      writeFileSync(join(dir, 'stores-a.mjs'), STORES_ESM('a'));
      writeFileSync(join(dir, 'stores-b.mjs'), STORES_ESM('todos'));
      writeFileSync(join(dir, 'a-guide.test.js'), GUIDE_ESM);
      writeFileSync(join(dir, 'b-timed.test.js'), TIMED_ESM(join(STORE, 'files.cjs')));
      writeFileSync(join(dir, 'z-slow.test.js'), SLOW);
      const r = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--root', dir], { cwd: dir, encoding: 'utf8', timeout: 240_000, env: { ...process.env, CI: '1' } });
      const out = stripVTControlCharacters(r.stdout + r.stderr); // runners colour their output on GitHub Actions
      assert.equal(r.status, 0, out);
      assert.match(out, /Tests\s+4 passed \(4\)/, out);
      assert.deepEqual(quiet(out), [], out);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
