// Runs `node --test 'tests/*.test.ts'` (a glob, not the folder: Node 24 does not accept a folder) with its own TMPDIR and deletes it at the end.
// The tests create temporary folders and compile Rust crates (CARGO_TARGET_DIR also lives
// under os.tmpdir()); without this they piled up in the system TMPDIR on every run.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = mkdtempSync(join(tmpdir(), 'xtr-tests-'));
let status = 1;
try {
  const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...(process.argv.length > 2 ? [] : ['tests/*.test.ts'])], {
    stdio: 'inherit',
    // No debug information in the debug crates of the tests: they build faster (release profiles are not affected).
    env: { ...process.env, TMPDIR: root, CARGO_INCREMENTAL: '0', CARGO_PROFILE_DEV_DEBUG: '0' },
  });
  status = r.status ?? 1;
} finally {
  rmSync(root, { recursive: true, force: true });
}
process.exit(status);
