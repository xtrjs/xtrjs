// xtrjs/vitest: the Vite plugin for Vitest validates the *.xtr.ts files and adds f64()/i32() to them, like xtrjs/babel in Jest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import xtr from '../packages/xtrjs/src/vitest.ts';

const SRC = 'export function trunc(x: f64): i32 { return i32(x); }\nexport function twice(k: i32): f64 { return f64(k) * 2; }\n';

/** Runs the transformed module (without types, as esbuild would afterwards) without global i32/f64. */
function load(code: string): Record<string, (...a: number[]) => number> {
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} as Record<string, (...a: number[]) => number> };
  new Function('module', 'exports', js)(module, module.exports);
  return module.exports;
}

test('xtrjs/vitest: a *.xtr.ts runs without `import "xtrjs/runtime"` (f64/i32 local to the module)', () => {
  const p = xtr();
  assert.equal(p.enforce, 'pre');
  const r = p.transform(SRC, '/app/src/calc.xtr.ts?v=1');
  assert.ok(r);
  assert.ok(r.code.startsWith(SRC), 'the original text does not move');
  assert.equal((globalThis as Record<string, unknown>).i32, undefined);
  const m = load(r.code);
  assert.equal(m.trunc(-2.7), -2);
  assert.equal(m.trunc(1e12), 2147483647);
  assert.equal(m.twice(21), 42);
});

test('xtrjs/vitest: other files are not touched', () => {
  assert.equal(xtr().transform('export const x = 1;', '/app/src/calc.ts'), null);
  assert.equal(xtr().transform('export const x = 1;', '/app/src/calc.xtr.test.ts'), null);
});

test('xtrjs/vitest: a file outside the subset fails with its TSN code', () => {
  assert.throws(() => xtr().transform('export function f(x: any): f64 { return 1; }\n', '/app/src/bad.xtr.ts'), (e: Error) => /TSN001/.test(e.message));
});
