// examples/rn-bench/scripts/store-table.mjs reads the result of the store benchmark from a phone's log: the whole
// `STORE {json}` line, or its `STORE-PART i/n` pieces (examples/rn-bench/store/model.ts, storeParts) when the system log
// cut it. The sample is the moto g8 plus run of 2026-12-16 (tests/fixtures/store-bench-moto.json, its medians), written
// as run-emu.sh keeps logcat lines: the whole line cut at 4,010 characters, as logcat cut it, then the pieces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { storeParts } from '../examples/rn-bench/store/model.ts';

const SCRIPT = fileURLToPath(new URL('../examples/rn-bench/scripts/store-table.mjs', import.meta.url));
const MOTO = readFileSync(fileURLToPath(new URL('./fixtures/store-bench-moto.json', import.meta.url)), 'utf8').trim();

function table(log: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-store-table-'));
  const f = join(dir, 'bench.log');
  writeFileSync(f, log);
  const r = spawnSync(process.execPath, [SCRIPT, f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

// The rows of the Markdown table: [case, implementation, median, ÷ hand, budget].
const rowsOf = (out: string) =>
  out
    .split('\n')
    .filter((l) => l.startsWith('| ') && !l.startsWith('| case'))
    .map((l) => l.slice(2, -2).split(' | '));

test('pieces never end in whitespace and join to the line', () => {
  const line = `${'a'.repeat(699)} ${'b'.repeat(698)}  c`;
  const parts = storeParts(line);
  const pieces = parts.map((p) => / (?<piece>.*)$/s.exec(p.replace(/^STORE-PART \d+\/\d+/, ''))!.groups!.piece);
  assert.equal(pieces.join(''), line);
  assert.ok(pieces.slice(0, -1).every((p) => !/\s$/.test(p)), JSON.stringify(pieces.map((p) => p.slice(-3))));
  assert.ok(parts.every((p, i) => p.startsWith(`STORE-PART ${i + 1}/${parts.length} `)));
});

test('a logcat line cut at 4,010 characters: the table comes from the pieces', () => {
  const log = [
    "12-16 12:50:16.330 I/xtr     (21116): [xtr] global.__xtr installed (768 functions)",
    `'STORE ${MOTO.slice(0, 4010)}`,
    ...storeParts(MOTO).map((p) => `'${p}'`),
    "'END', 'store benchmark done'",
    '',
  ].join('\n');
  const out = table(log);
  assert.match(out, /^android, n = 100000, medians of 3 runs/);
  const want = JSON.parse(MOTO).rows as [string, string, number][];
  const got = rowsOf(out);
  // Every case and implementation, in order and unchanged (a piece that lost a space would rename a case).
  assert.deepEqual(got.map((r) => [r[0], r[1]]), want.map((r) => [r[0], r[1]]));
  const row = (op: string, impl: string) => got.find((r) => r[0] === op && r[1] === impl)!;
  assert.deepEqual(row('tick (1,000 prices + top 20)', 'table').slice(2), ['2138 µs', '0.95×', '≤ 2900 µs (1.26×)']);
  // The budget of a page of 50 read again applies to both ways the table reads it.
  assert.deepEqual(row('read a page of 50 again, unchanged', 'table (rows().slice)').slice(2), ['6.39 µs', '0.46×', '≤ 30.0 µs (2.04×)']);
  assert.deepEqual(row('read a page of 50 again, unchanged', 'table (pick of a view)').slice(2), ['8.26 µs', '0.60×', '≤ 30.0 µs (2.04×)']);
  assert.deepEqual(row('read a page of 50 again, unchanged', 'hand').slice(2), ['13.9 µs', '', '']);
});

test('the whole line when it was not cut, and iOS pieces', () => {
  const ios = MOTO.replace('"platform":"android"', '"platform":"ios"');
  const whole = table(`[XTR_BENCH] STORE ${ios}\n`);
  const pieces = table(['[XTR_BENCH] STORE ' + ios.slice(0, 1000), ...storeParts(ios).map((p) => `[XTR_BENCH] ${p}`), ''].join('\n'));
  assert.equal(pieces, whole);
  assert.match(whole, /^ios, /);
});

test('missing pieces and no whole line: an error that says so', () => {
  const parts = storeParts(MOTO);
  const dir = mkdtempSync(join(tmpdir(), 'xtr-store-table-'));
  const f = join(dir, 'bench.log');
  writeFileSync(f, [`'STORE ${MOTO.slice(0, 4010)}`, ...parts.slice(0, 2).map((p) => `'${p}'`), ''].join('\n'));
  const r = spawnSync(process.execPath, [SCRIPT, f], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`STORE-PART pieces 3 to ${parts.length} are missing`));
});
