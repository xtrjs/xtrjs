import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { formatDiagnostic } from '../packages/xtrjs/src/compiler/diagnostics.ts';

function tmpFile(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, source);
  return file;
}

test('a type error is reported with line, column and TS code', () => {
  const { diagnostics } = loadProgram([tmpFile('const x: i32 = "a";\n')]);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].line, 1);
  assert.equal(diagnostics[0].col, 7);
  assert.match(diagnostics[0].code, /^TS\d+$/);
});

test('a valid program with aliases and conversions gives no diagnostics', () => {
  const src = 'export function f(a: Float64Array, n: i32): f64 { return a[0] + f64(n); }\n';
  const { diagnostics } = loadProgram([tmpFile(src)]);
  assert.deepEqual(diagnostics, []);
});

test('formatDiagnostic uses file:line:col CODE message and a help line with the code page', () => {
  const s = formatDiagnostic({ file: 'a.ts', line: 2, col: 3, code: 'TSN001', message: 'hola' });
  assert.match(s, /^a\.ts:2:3 TSN001 hola\n  help: see \/.*\/docs\/errors\/TSN001\.md$/);
});

test('formatDiagnostic: a pending code invites contributions', () => {
  const s = formatDiagnostic({ file: 'a.ts', line: 2, col: 3, code: 'TSN008', message: 'hola' });
  assert.match(s, /^a\.ts:2:3 TSN008 hola\n  help: not supported yet — contributions welcome, see \/.*\/docs\/errors\/TSN008\.md$/);
});

test('formatDiagnostic: TypeScript errors (TSxxxx) have no help line', () => {
  const s = formatDiagnostic({ file: 'a.ts', line: 2, col: 3, code: 'TS2322', message: 'hola' });
  assert.equal(s, 'a.ts:2:3 TS2322 hola');
});
