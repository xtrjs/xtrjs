// Map and Set hashing on the host: `node benchmarks/hash/bench.ts [prepared keys = 100000]`. Each row is the time in ms
// to add every key and look each one up (best of 7 runs; prepared keys, one run).
import '../../packages/xtrjs/types/runtime.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from './crate.ts';

const dir = mkdtempSync(join(tmpdir(), 'xtr-hashbench-'));
try {
  const r = spawnSync(build(dir), [process.argv[2] ?? '100000', '7'], { stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
