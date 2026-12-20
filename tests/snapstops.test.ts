// A real kernel: the original snapStops (JavaScript), its XTR port run as JavaScript, and the port compiled to Rust
// give bit-identical results on generated lines (tests/snapstops-data.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { snapStops } from './fixtures/snapstops.ts';
import { RUST_MAIN, bitsOf, encodeCases, fallbacks, generateCases, snapStopsOriginal } from './snapstops-data.ts';
import { RS_VAL, TARGET, emitFile } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/snapstops.ts', import.meta.url));
const cases = generateCases(40);

test('the port compiles without diagnostics; the double buffer is a std::mem::swap', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /::std::mem::swap\(&mut prev, &mut cur\)/);
  assert.match(code, /pub fn snapStops\(mut frame: Frame, mut x: &\[f64\]/);
});

test('original, JS port and Rust port give the same bits on lines of 200–2000 points and 10–60 stops', () => {
  const original = cases.map((c) => bitsOf(snapStopsOriginal(c.line, c.stops)));
  assert.ok(fallbacks.count >= 2, `the short cases must go through the unordered retry (${fallbacks.count})`);
  const l = (c: (typeof cases)[number]) => c.line;
  const js = cases.map((c) => bitsOf(snapStops({ lat0: l(c).lat0, lon0: l(c).lon0, kx: l(c).kx }, l(c).x, l(c).y, l(c).along, l(c).dx, l(c).dy, l(c).len2, c.stopLat, c.stopLon)));
  cases.forEach((c, i) => assert.equal(js[i], original[i], `JS: ${c.name}`));

  const dir = mkdtempSync(join(tmpdir(), 'tsn-snapstops-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), `[package]\nname = "snapstops${process.pid}"\nversion = "0.0.0"\nedition = "2021"\n`);
  writeFileSync(join(dir, 'src/main.rs'), emitFile(filePath).code + RS_VAL + RUST_MAIN);
  const data = join(dir, 'cases.bin');
  writeFileSync(data, encodeCases(cases));
  const r = spawnSync('cargo', ['run', '--quiet', '--', data], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: TARGET }, maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  const rust = r.stdout.split('\n').slice(0, cases.length);
  cases.forEach((c, i) => assert.equal(rust[i], original[i], `Rust: ${c.name}`));
});
