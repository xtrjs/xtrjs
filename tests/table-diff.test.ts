// Debug and Release give the same tables: random sequences with fixed seeds over tests/fixtures/table-diff.xtr.ts, in
// Hermes 0.5 and 0.9, through the real bridge (tests/bridge.ts). Each step (an action, a read, a subscription that
// starts or stops, a check of what JavaScript holds) runs in Debug, the file's JavaScript with the twin of the tables,
// and in Release, the native code, each with its own copy of xtrjs/store; tests/table-diff.script.js compares, step by
// step:
// - results, errors (class and message) and warnings;
// - notices: which subscriptions, how many times, in what order, with which values and previous values;
// - notices against an oracle: after each step, every live selector runs again without a subscription, and its value
//   must equal (by the comparison of docs/store.md) the last one its subscription saw; a notice whose value equals its
//   previous one is an error too;
// - rows: an object a build has shown never shows other content; within a subscription, in Release, a row that was not
//   set or patched since the previous value is the same object, one that was is a new object, and a list taken
//   straight from a member is the same array exactly when its rows are (Debug's table, which replaces a row's object on
//   every set and patch, says which rows changed);
// - values JavaScript holds across later actions keep what they had; no rows stay in the bridge after every
//   subscription stops.
// Sorts are compared in order too, also with NaN, infinities, ties and inconsistent comparators: the twin and Rust use
// the same merge sort (store/index.cjs, tsn_sort_try), and a sort of Rows in JavaScript is the core's in both builds.
//
// XTR_TABLE_DIFF_SEEDS=7 or =1-2000 or =3,9 runs other seeds; XTR_TABLE_DIFF_STEPS=n, other lengths;
// XTR_TABLE_DIFF_BATCHES=n, that many processes per version. The sequences of a process share state (the clock of row
// versions, reader ids, the once-per-process warning), so a failure prints the command that runs its process again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';
import { linked, runner } from './bridge.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/table-diff.xtr.ts', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./table-diff.script.js', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

function seeds(spec = '1-200'): number[] {
  return spec.split(',').flatMap((part) => {
    const [a, b] = part.split('-').map(Number);
    return b === undefined ? [a] : Array.from({ length: b - a + 1 }, (_, i) => a + i);
  });
}
const SEEDS = seeds(process.env.XTR_TABLE_DIFF_SEEDS);
const STEPS = Number(process.env.XTR_TABLE_DIFF_STEPS ?? 100);

type Line = { seed?: number; ok?: boolean; step?: number; op?: string; what?: string; stats?: Record<string, any>; ms?: number; [k: string]: unknown };

/** Runs `script` with the harness `bin`, asynchronously (the batches of a version run side by side). */
function launch(bin: string, script: string): Promise<Line[]> {
  const f = join(mkdtempSync(join(tmpdir(), 'xtr-table-diff-')), 'script.js');
  writeFileSync(f, script);
  return new Promise((resolve, reject) => {
    const p = spawn(bin, [f], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out.trim().split('\n').map((l) => JSON.parse(l))) : reject(new Error(`exit ${code}\n${out}\n${err}`))));
  });
}

for (const v of VERSIONS) {
  const skip = hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)`;
  test(`table diff in Hermes ${v}: ${SEEDS.length} random sequences of ${STEPS} steps give the same results, notices and rows in Debug and Release`, { skip }, async () => {
    const bin = runner([FIXTURE], v, { defines: ['XTR_TEST_HOOKS'] });
    const modules = linked([FIXTURE], {}, { ownCores: true });
    const body = readFileSync(SCRIPT, 'utf8');
    const batches = Number(process.env.XTR_TABLE_DIFF_BATCHES ?? Math.max(1, Math.min(Math.ceil(SEEDS.length / 25), availableParallelism() - 1, 8)));
    const size = Math.ceil(SEEDS.length / batches);
    const parts = Array.from({ length: batches }, (_, i) => SEEDS.slice(i * size, (i + 1) * size)).filter((p) => p.length > 0);
    const runs = await Promise.all(parts.map((p) => launch(bin, `${modules}const SEEDS = ${JSON.stringify(p)}, STEPS = ${STEPS};\n${body}`)));
    const lines = runs.flat();
    // The seeds of the failure's process up to it, in one process: the same state when it starts.
    const replay = (f: Line) => {
      const p = parts[runs.findIndex((ls) => ls.includes(f))];
      const upTo = p.slice(0, p.indexOf(f.seed!) + 1);
      const list = upTo.length > 1 && upTo.every((x, i) => x === upTo[0] + i) ? `${upTo[0]}-${upTo[upTo.length - 1]}` : upTo.join(',');
      return `XTR_TABLE_DIFF_BATCHES=1 XTR_TABLE_DIFF_SEEDS=${list} XTR_TABLE_DIFF_STEPS=${STEPS} node scripts/test.mjs --test-name-pattern="Hermes ${v}" tests/table-diff.test.ts`;
    };
    const results = lines.filter((l) => l.seed !== undefined);
    const failed = results.filter((l) => l.ok !== true);
    const report = failed.slice(0, 5).map((f) => `seed ${f.seed}, step ${f.step}, operation ${f.op}: ${f.what}\n${JSON.stringify(f, null, 1)}\nreplay: ${replay(f)}`);
    assert.equal(failed.length, 0, `${failed.length} of ${results.length} sequences failed in Hermes ${v}:\n${report.join('\n\n')}`);
    assert.equal(results.filter((l) => l.ok === true).length, SEEDS.length);
    // The checks ran: notices, rows and lists compared within subscriptions, tables of a useful size.
    const total = (k: string) => lines.reduce((s, l) => s + (l.stats ? Number(l.stats[k]) : 0), 0);
    const steps = total('steps');
    assert.equal(steps, SEEDS.length * (STEPS + 1));
    assert.ok(total('notices') > steps / 10, `notices: ${total('notices')}`);
    assert.ok(total('rows') > steps / 5 && total('lists') > steps / 20, `rows ${total('rows')}, lists ${total('lists')}`);
    assert.ok(total('sizes') / steps > 3, `rows per table: ${total('sizes') / steps}`);
  });
}
