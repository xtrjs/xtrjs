// Hermes's local time offset cache (LocalTimeOffsetCache, lib/VM/JSLib/DateCache.cpp), copied into the native
// code with both versions, React Native 0.88 (hermes-v260318099.0.5) and 0.89 (0.9). A fixed sequence of
// local-time operations (tests/fixtures/dates-cache.ts) gives the same values in Hermes and in Rust and also asks
// localtime_r for the same instants in the same order (tests/c/localtime_log.c logs them): the cache is the same, not
// just equivalent. macOS only, with Hermes in the React Native cache (DYLD_INSERT_LIBRARIES).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitFile, TARGET } from './support.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/dates-cache.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];
const ZONES = ['Europe/Lisbon', 'America/New_York', 'Australia/Lord_Howe', 'America/Sao_Paulo', 'Africa/Casablanca', 'Asia/Kolkata', 'UTC'];
const SEEDS = [1, 7, 12345];
const N = 3000;

let things: { bin: string; dylib: string } | undefined;
function prepareAll(): { bin: string; dylib: string } {
  if (things) return things;
  const r = emitFile(FIXTURE);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), 'tsn-dates-cache-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), `[package]\nname = "fcache${process.pid}"\nversion = "0.0.0"\nedition = "2021"\n`);
  const main = `
fn main() {
    let a: Vec<String> = ::std::env::args().collect();
    tsn_dates_engine(&a[1]);
    for l in sequence(a[2].parse().unwrap(), a[3].parse().unwrap()) { println!("{}", l.to_lossy()); }
}
`;
  writeFileSync(join(dir, 'src/main.rs'), r.code + main);
  const b = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: TARGET } });
  assert.equal(b.status, 0, b.stderr);
  const dylib = join(dir, 'liblocaltime_log.dylib');
  const cc = spawnSync('cc', ['-dynamiclib', '-Wall', '-Werror', '-o', dylib, join(root, 'tests/c/localtime_log.c')], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  things = { bin: join(TARGET, 'release', `fcache${process.pid}`), dylib };
  return things;
}

/** The instants asked of localtime_r; those of "now" (the cache's reference, different in each process) become NOW. */
function readLog(f: string): string[] {
  if (!existsSync(f)) return [];
  const now = Date.now() / 1000;
  const l = readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((x) => (Math.abs(Number(x) - now) < 600 ? 'NOW' : x));
  rmSync(f);
  return l;
}

function firstDifference(a: string[], b: string[]): string | undefined {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return `#${i}: hermes ${a[i]} rust ${b[i]} (of ${a.length} / ${b.length})`;
  return undefined;
}

for (const v of VERSIONS) {
  const skipReason = process.platform !== 'darwin' || hermes(v) === undefined ? 'needs macOS and Hermes in the React Native cache' : false;
  test(`offset cache (Hermes ${v}): same values and same localtime_r calls, in order, as Hermes`, { skip: skipReason, timeout: 600_000 }, () => {
    const { bin, dylib } = prepareAll();
    const log = join(mkdtempSync(join(tmpdir(), 'tsn-lt-')), 'log.txt');
    for (const z of ZONES) {
      for (const s of SEEDS) {
        const env = { TZ: z, DYLD_INSERT_LIBRARIES: dylib, XTR_LOCALTIME_LOG: log };
        const h = inHermes(`${scriptOf(FIXTURE)}\nfor (const l of sequence(${s}, ${N})) print(l);\n`, env, v);
        const lh = readLog(log);
        const r = spawnSync(bin, [v, String(s), String(N)], { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
        assert.equal(r.status, 0, r.stderr);
        const lr = readLog(log);
        assert.equal(firstDifference(h.split('\n'), r.stdout.split('\n')), undefined, `${z} seed ${s}: values`);
        assert.ok(lh.length > 0, 'Hermes did not call localtime_r (was the library not inserted?)');
        assert.equal(firstDifference(lh, lr), undefined, `${z} seed ${s}: localtime_r calls`);
      }
    }
  });
}
