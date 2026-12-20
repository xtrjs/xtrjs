// Dates: the generated Rust gives the same lines as Hermes in several time zones (tests/fixtures/dates.ts),
// with both Hermes local-time rules: React Native 0.88's (hermes-v260318099.0.5) and 0.89's (0.9).
// With Hermes on the host (tests/hermes.ts) it compares live, also in unusual zones; without it, against what Hermes
// gave, stored in tests/fixtures/dates-hermes/<version>/<zone>.txt (XTR_UPDATE_GOLDEN=1 regenerates it).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emit, emitFile, TARGET } from './support.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/dates.ts', import.meta.url));
const GOLDEN = fileURLToPath(new URL('./fixtures/dates-hermes/', import.meta.url));
const FNS = ['getters', 'formats', 'locales', 'utc', 'setters', 'text', 'identity', 'now'] as const;
/** React Native 0.88 (old rule: current standard offset + 1 h with tm_isdst) and 0.89 (full offset from localtime_r). */
const VERSIONS = ['260318099.0.5', '260318099.0.9'];
/** Stored zones: no daylight saving, west and east, half-hour, with a 30 min daylight shift (Lord Howe). */
const ZONES = ['UTC', 'America/New_York', 'Europe/Lisbon', 'Australia/Lord_Howe', 'Asia/Kolkata'];
/** Live only: historical zone changes, :45, southern-hemisphere summer, Casablanca's Ramadan… */
const OTHERS = ['America/Sao_Paulo', 'Pacific/Chatham', 'Asia/Tehran', 'Africa/Casablanca', 'America/St_Johns', 'Pacific/Kiritimati', 'Europe/Moscow', 'Pacific/Apia'];
const filePath = (v: string, z: string) => join(GOLDEN, v, `${z.replace(/\//g, '_')}.txt`);

let binary: string | undefined;
/**
 * The native binary: prints the lines of each fixture function. The zone comes from the process TZ, as in Hermes; the
 * Hermes version (the local-time rule), from XTR_HERMES_VERSION, as the bridge would pass it with set_engine.
 */
function native(): string {
  if (binary) return binary;
  const r = emitFile(FIXTURE);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), 'tsn-dates-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), `[package]\nname = "dates${process.pid}"\nversion = "0.0.0"\nedition = "2021"\n`);
  const main = `
trait Lines { fn lines(self) -> Vec<TsnStr>; }
impl Lines for Vec<TsnStr> { fn lines(self) -> Vec<TsnStr> { self } }
impl Lines for Result<Vec<TsnStr>, TsnErr> { fn lines(self) -> Vec<TsnStr> { self.unwrap() } }
fn main() {
    tsn_dates_engine(&::std::env::var("XTR_HERMES_VERSION").unwrap_or_default());
    ${FNS.map((f) => `for l in Lines::lines(${f}()) { println!("{}", l.to_lossy()); }`).join('\n    ')}
}
`;
  writeFileSync(join(dir, 'src/main.rs'), r.code + main);
  const b = spawnSync('cargo', ['build', '--quiet'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: TARGET } });
  assert.equal(b.status, 0, b.stderr);
  binary = join(TARGET, 'debug', `dates${process.pid}`);
  return binary;
}
function inRust(tz: string, version: string): string {
  const r = spawnSync(native(), { encoding: 'utf8', env: { ...process.env, TZ: tz, XTR_HERMES_VERSION: version } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
const script = () => `${scriptOf(FIXTURE)}\n${FNS.map((f) => `for (const l of ${f}()) print(l);`).join('\n')}\n`;

function differences(a: string, b: string): string[] {
  const x = a.split('\n');
  const y = b.split('\n');
  const d: string[] = [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) d.push(`line ${i + 1}:\n  hermes: ${x[i]}\n  rust:   ${y[i]}`);
  return d;
}

for (const v of VERSIONS) {
  test(`dates (Hermes ${v}): the generated Rust gives the same as Hermes (stored Hermes values)`, () => {
    const alive = hermes(v) !== undefined;
    for (const z of ZONES) {
      if (alive && process.env.XTR_UPDATE_GOLDEN === '1') {
        mkdirSync(join(GOLDEN, v), { recursive: true });
        writeFileSync(filePath(v, z), inHermes(script(), { TZ: z }, v));
      }
      assert.ok(existsSync(filePath(v, z)), `missing ${filePath(v, z)}: XTR_UPDATE_GOLDEN=1 with Hermes on the host creates it`);
      assert.deepEqual(differences(readFileSync(filePath(v, z), 'utf8'), inRust(z, v)), [], z);
    }
  });

  test(`dates (Hermes ${v}): the same as live Hermes, in more zones`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    for (const z of [...ZONES, ...OTHERS]) assert.deepEqual(differences(inHermes(script(), { TZ: z }, v), inRust(z, v)), [], z);
  });
}

test('dates: the two Hermes local-time rules differ where expected (and 0.89\'s follows the zone history)', () => {
  const [old, updated] = VERSIONS.map((v) => readFileSync(filePath(v, 'America/New_York'), 'utf8'));
  // Year 1: New York local mean time (−4:56:02) with the new rule; −5:00 with the old one.
  assert.match(old, /^-62135596800000: .* tz=300 \|/m);
  assert.match(updated, /^-62135596800000: .* tz=296\.03333333333336 \|/m);
  // In UTC they are equal.
  assert.equal(readFileSync(filePath(VERSIONS[0], 'UTC'), 'utf8'), readFileSync(filePath(VERSIONS[1], 'UTC'), 'utf8'));
});

test('dates: the stored values are Hermes\'s, not V8\'s (Node), where the two differ', () => {
  // UTC only. They differ in: V8's zone name in parentheses in toString, the RangeError message and the
  // `text` and `utc` lines marked with "H:" (formats Hermes parses differently). The rest matches: this way
  // the stored file is not a copy of what the Rust itself gives.
  const codeOf = `import ${JSON.stringify(new URL('../packages/xtrjs/types/runtime.ts', import.meta.url).href)}; const m = await import(${JSON.stringify(new URL('./fixtures/dates.ts', import.meta.url).href)}); for (const f of ${JSON.stringify(FNS)}) for (const l of m[f]()) console.log(l);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', codeOf], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } });
  assert.equal(r.status, 0, r.stderr);
  const node = r.stdout.trimEnd().split('\n');
  const h = readFileSync(filePath(VERSIONS[1], 'UTC'), 'utf8').trimEnd().split('\n');
  assert.equal(node.length, h.length);
  const mismatches = node.map((l, i) => [l, h[i]]).filter(([a, b]) => a !== b);
  for (const [n, x] of mismatches) assert.ok(/^H: |GMT\+0000 \(|Invalid time value/.test(n), `unexplained difference:\n  node:   ${n}\n  hermes: ${x}`);
  assert.ok(mismatches.length > 10);
});

test('dates: Hermes versus V8, the documented cases (docs/language.md#dates)', () => {
  const h = readFileSync(filePath(VERSIONS[1], 'UTC'), 'utf8');
  // Date.UTC with a single argument: Hermes does not add 1900 to years 0–99.
  assert.match(h, /^H: -60589296000000 -59042995200000 -59011459200000 1577836800000$/m);
  // Month 13: Hermes overflows it into the next year (V8: NaN); both overflow February 30.
  assert.match(h, /^H: 2020-13-01 => 1609459200000 1609459200000$/m);
  assert.match(h, /^H: 2020-02-30 => 1583020800000 1583020800000$/m);
  // toString without the zone name; toISOString of an invalid date.
  assert.match(h, /^Thu Jan 01 1970 00:00:00 GMT\+0000 \| /m);
  assert.match(h, /RangeError: Date value out of bounds/);
});

test('dates: the Hermes version picks the local-time rule', () => {
  const r = emit('export function f(): f64 { return new Date(0).getTimezoneOffset(); }');
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /pub fn tsn_dates_engine\(version: &str\)/);
});

test('Date: what is not exact or not there yet is rejected with its code', () => {
  const cases: [string, string][] = [
    // toLocale*String are Intl (tests/intl-jsi.test.ts): a list of locales is not supported yet.
    ["export function f(): string { return new Date(0).toLocaleString(['en', 'es']); }", 'TSN081'],
    ["export function f(): string { return new Date(0).toLocaleDateString(['en', 'es']); }", 'TSN081'],
    ['export function f(): string { return new Date(0).toJSON(); }', 'TSN071'],
    ['export function f(d: Date): boolean { return d < 5; }', 'TSN013'],
    ['export function f(d: Date): i32 { const m = new Map<Date, i32>(); m.set(d, 1); return m.size; }', 'TSN011'],
  ];
  for (const [src, code] of cases) {
    const r = emit(src);
    assert.ok(r.diagnostics.some((d) => d.code === code), `${src}\n→ ${JSON.stringify(r.diagnostics)}`);
  }
});
