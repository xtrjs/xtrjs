// The compiler sources (packages/xtrjs/src) run with Node's type stripping, which checks nothing: a type error
// only shows up with tsc. Here, tsc with the options of the root tsconfig.json over all of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const root = join(import.meta.dirname, '..');
const SRC = join(root, 'packages', 'xtrjs', 'src');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(c|m)?ts$/.test(e.name) ? [p] : [];
  });
}

test('tsc --noEmit over packages/xtrjs/src: no type errors', () => {
  const files = sources(SRC);
  assert.ok(files.length > 10);
  const cfg = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
  assert.equal(cfg.error, undefined);
  const { options } = ts.parseJsonConfigFileContent(cfg.config, ts.sys, root);
  const program = ts.createProgram(files, options);
  const errors = ts.getPreEmitDiagnostics(program).map((d) => {
    const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    if (!d.file || d.start === undefined) return `TS${d.code} ${msg}`;
    const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
    return `${d.file.fileName.slice(root.length + 1)}:${line + 1}:${character + 1} TS${d.code} ${msg}`;
  });
  assert.deepEqual(errors, []);
});
