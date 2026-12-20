// Keys prepared to collide must not make Map and Set quadratic (the hasher takes a secret seed). Unseeded, the 50 000
// keys below took seconds (f64) and tens of seconds (strings); seeded, milliseconds: the limit leaves a wide margin.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from '../benchmarks/hash/crate.ts';

test('keys prepared against an unseeded hasher do not collide', () => {
  const bin = build(mkdtempSync(join(tmpdir(), 'xtr-hash-flood-')));
  const r = spawnSync(bin, ['50000', '0'], { encoding: 'utf8', timeout: 300_000 });
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout.trim().split('\n').map((l) => l.split(' '));
  assert.deepEqual(rows.map((x) => x[0]), ['prepared-f64', 'prepared-str']);
  for (const [name, , ms] of rows) assert.ok(Number(ms) < 1000, `${name}: ${ms} ms`);
});
