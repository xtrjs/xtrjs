// Every example app compiles the way its Release build does (`xtr build`, project.ts): all the *.xtr.ts files of the
// app together, as one program, into the crate with the JSI bridge, which rustc then checks. Compiling each file alone
// is not the same: what one file adds to the program (a function type that a recursive function has, a class name) can
// change how another compiles (a regression of this kind once reached the device round: m7memory.xtr.ts alone was
// fine, the whole rn-bench app was TSN118).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findXtr, compileCrate } from '../packages/xtrjs/src/compiler/project.ts';

const EXAMPLES = fileURLToPath(new URL('../examples/', import.meta.url));
const apps = readdirSync(EXAMPLES, { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(EXAMPLES, e.name, 'package.json')))
  .map((e) => e.name);

test('there are example apps with *.xtr.ts', () => {
  assert.ok(apps.includes('rn-bench'), apps.join(', '));
});

for (const app of apps) {
  test(`examples/${app}: all its *.xtr.ts together, as in the Release build, without diagnostics and the crate compiles`, () => {
    const files = findXtr(join(EXAMPLES, app));
    assert.ok(files.length > 0);
    const out = mkdtempSync(join(tmpdir(), `xtr-example-${app}-`));
    const r = compileCrate(files, out, { jsi: true });
    assert.deepEqual(r.diagnostics.map((d) => `${d.file.split('/').pop()}:${d.line}:${d.col} ${d.code} ${d.message}`), []);
    const c = spawnSync('cargo', ['check', '--lib', '--release', '--quiet'], { cwd: out, encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
  });
}
