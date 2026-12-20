import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGET } from './support.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'packages/xtrjs/src/cli.ts');
const ema = join(root, 'examples/kernels/ema.ts');

const bits = (xs: number[]) =>
  xs.map((x) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0'));

test('compile generates the crate, builds it with cargo and the binary computes ema', () => {
  const out = mkdtempSync(join(tmpdir(), 'tsn-out-'));
  const c = spawnSync('node', [cli, 'compile', ema, '--out', out], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  for (const f of ['Cargo.toml', 'src/lib.rs', 'src/main.rs']) assert.ok(existsSync(join(out, f)), f);

  const env = { ...process.env, CARGO_TARGET_DIR: TARGET };
  const b = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: out, encoding: 'utf8', env });
  assert.equal(b.status, 0, b.stderr);

  const input = `ema 3\n${bits([1, 2, 4]).join(' ')}\n`;
  const r = spawnSync(join(TARGET, 'release/xtr_out'), { input, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), bits([1, 1.5, 2.75]));
  assert.match(r.stderr, /^ns \d+/);
});

test('compile with a subset error exits with code 1 and a diagnostic with line and column', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, 'export function f(x: any): f64 { return 1; }\n');
  const c = spawnSync('node', [cli, 'compile', file, '--out', join(dir, 'out')], { encoding: 'utf8' });
  assert.equal(c.status, 1);
  assert.match(c.stderr, /prog\.ts:1:22 TSN001 /);
  assert.match(c.stderr, /\n  help: see \/\S*\/docs\/errors\/TSN001\.md\n/);
});

test('compile with a tsc type error exits with code 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, 'export function f(): f64 { return "a"; }\n');
  const c = spawnSync('node', [cli, 'compile', file, '--out', join(dir, 'out')], { encoding: 'utf8' });
  assert.equal(c.status, 1);
  assert.match(c.stderr, /prog\.ts:1:\d+ TS2322/);
});

// `compile --out <dir>` only touches what it wrote: the folder's own files are kept.
const compile = (out: string, ...extra: string[]) => spawnSync('node', [cli, 'compile', ema, '--out', out, ...extra], { encoding: 'utf8' });

test('compile --out keeps the user\'s files: their src/main.rs and other files', () => {
  const out = mkdtempSync(join(tmpdir(), 'tsn-out-'));
  assert.equal(compile(out).status, 0);
  writeFileSync(join(out, 'src/main.rs'), 'fn main() { println!("mine"); }\n');
  writeFileSync(join(out, 'src/bench.rs'), '// mine\n');
  writeFileSync(join(out, 'NOTES.md'), 'notes\n');
  const c = compile(out, '--jsi');
  assert.equal(c.status, 0, c.stderr);
  assert.equal(readFileSync(join(out, 'src/main.rs'), 'utf8'), 'fn main() { println!("mine"); }\n');
  assert.equal(readFileSync(join(out, 'src/bench.rs'), 'utf8'), '// mine\n');
  assert.equal(readFileSync(join(out, 'NOTES.md'), 'utf8'), 'notes\n');
  assert.ok(existsSync(join(out, 'src/ffi.rs')));
  // Without --jsi, leftover generated files (ffi.rs, xtr.h) are deleted; the user's are not.
  assert.equal(compile(out).status, 0);
  assert.ok(!existsSync(join(out, 'src/ffi.rs')));
  assert.ok(!existsSync(join(out, 'include/xtr.h')));
  assert.equal(readFileSync(join(out, 'src/bench.rs'), 'utf8'), '// mine\n');
  assert.equal(readFileSync(join(out, 'src/main.rs'), 'utf8'), 'fn main() { println!("mine"); }\n');
});

test('compile --out in a folder with a Cargo.toml or lib.rs it did not write: error, and it touches nothing', () => {
  const out = mkdtempSync(join(tmpdir(), 'tsn-out-'));
  mkdirSync(join(out, 'src'));
  writeFileSync(join(out, 'Cargo.toml'), '[package]\nname = "mio"\n');
  writeFileSync(join(out, 'src/lib.rs'), 'pub fn mio() {}\n');
  const c = compile(out);
  assert.equal(c.status, 1);
  assert.match(c.stderr, /Cargo\.toml/);
  assert.match(c.stderr, /not written by xtr/);
  assert.equal(readFileSync(join(out, 'Cargo.toml'), 'utf8'), '[package]\nname = "mio"\n');
  assert.equal(readFileSync(join(out, 'src/lib.rs'), 'utf8'), 'pub fn mio() {}\n');
  assert.ok(!existsSync(join(out, 'src/main.rs')));
});

test('compile --out adopts a crate from an earlier version (no manifest) without deleting foreign files', () => {
  const out = mkdtempSync(join(tmpdir(), 'tsn-out-'));
  assert.equal(compile(out, '--jsi').status, 0);
  rmSync(join(out, '.xtr-generated.json'));
  writeFileSync(join(out, 'src/extra.rs'), '// mine\n');
  writeFileSync(join(out, 'src/lib.rs'), '// old\n');
  const c = compile(out);
  assert.equal(c.status, 0, c.stderr);
  assert.match(readFileSync(join(out, 'src/lib.rs'), 'utf8'), /pub fn ema/);
  assert.equal(readFileSync(join(out, 'src/extra.rs'), 'utf8'), '// mine\n');
  assert.ok(existsSync(join(out, '.xtr-generated.json')));
});
