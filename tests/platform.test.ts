// The platform functions Hermes calls, called directly from native code (docs/measurements/
// hermes-platform-2026-12-12.md): on Apple, toUpperCase/toLowerCase/normalize of non-ASCII text go to CoreFoundation
// (CFStringUppercase/CFStringLowercase with a NULL locale, CFStringNormalize), like Hermes's String.cpp with
// PlatformUnicodeCF.cpp. The native binary runs here without a host (no runtime to ask) and is compared with macOS
// Hermes (the hermesvm.framework from the React Native cache, which uses the Mac's same CoreFoundation): every code
// point, texts with context and the errors. What holds only on the device: that iOS CoreFoundation gives the same
// to Hermes and to native code (it is the same library in the same process), and the Android path (JNI).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitFile, TARGET } from './support.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/platform.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];
const apple = process.platform === 'darwin';

let binary: string | undefined;
/** The native binary (release: walks every code point), without a host: what code called from C would do. */
function native(): string {
  if (binary) return binary;
  const r = emitFile(FIXTURE);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), 'tsn-platform-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), `[package]\nname = "platform${process.pid}"\nversion = "0.0.0"\nedition = "2021"\n`);
  const main = `
trait Lines { fn lines(self) -> Vec<TsnStr>; }
impl Lines for Vec<TsnStr> { fn lines(self) -> Vec<TsnStr> { self } }
impl Lines for Result<Vec<TsnStr>, TsnErr> { fn lines(self) -> Vec<TsnStr> { self.unwrap() } }
impl Lines for TsnStr { fn lines(self) -> Vec<TsnStr> { vec![self] } }
impl Lines for Result<TsnStr, TsnErr> { fn lines(self) -> Vec<TsnStr> { vec![self.unwrap()] } }
fn main() {
    let a: Vec<String> = ::std::env::args().collect();
    tsn_dates_engine(&::std::env::var("XTR_TEST_ENGINE").unwrap_or_default());
    let lines: Vec<TsnStr> = match a[1].as_str() {
        "points" => points(a[2].parse().unwrap(), a[3].parse().unwrap()).lines(),
        "texts" => texts().lines(),
        "shape" => badShape(TsnStr::from_str(&a[2])).lines(),
        "inplace" => inPlace(TsnStr::from_str(&a[2])).lines(),
        "closures" => inClosures(TsnStr::from_str(&a[2]), a[3].parse().unwrap()).lines(),
        _ => unreachable!(),
    };
    for l in lines { println!("{}", l.to_lossy()); }
}
`;
  writeFileSync(join(dir, 'src/main.rs'), r.code + main);
  const b = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: TARGET } });
  assert.equal(b.status, 0, b.stderr);
  binary = join(TARGET, 'release', `platform${process.pid}`);
  return binary;
}
function inRust(...args: string[]): string {
  const r = spawnSync(native(), args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
function differences(a: string, b: string): string[] {
  const x = a.split('\n');
  const y = b.split('\n');
  const d: string[] = [];
  for (let i = 0; i < Math.max(x.length, y.length) && d.length < 20; i++) if (x[i] !== y[i]) d.push(`line ${i + 1}:\n  hermes: ${x[i]}\n  rust:   ${y[i]}`);
  return d;
}
const js = (callCode: string) => `${scriptOf(FIXTURE)}\nfor (const l of ${callCode}) print(l);\n`;

for (const v of VERSIONS) {
  const skipReason = !apple || hermes(v) === undefined ? 'needs macOS and Hermes in the React Native cache' : false;

  test(`uppercase, lowercase and normalize of every code point: same as Hermes ${v} (CoreFoundation, no host)`, { skip: skipReason }, () => {
    // In chunks: the Hermes script prints every line.
    for (const [from, upTo] of [[0, 0x10000], [0x10000, 0x110000]]) {
      const h = inHermes(js(`points(${from}, ${upTo})`), {}, v);
      assert.ok(h.split('\n').length > 1000, 'Hermes gave too few lines');
      assert.deepEqual(differences(h, inRust('points', String(from), String(upTo))), [], `${from.toString(16)}–${upTo.toString(16)}`);
    }
  });

  test(`texts with context (final sigma, combining marks, lone surrogates): same as Hermes ${v}`, { skip: skipReason }, () => {
    assert.deepEqual(differences(inHermes(js('texts()'), {}, v), inRust('texts')), []);
  });

  test(`normalize with a form that does not exist: RangeError with Hermes ${v}'s message`, { skip: skipReason }, () => {
    for (const f of ['X', 'nfc', '']) assert.deepEqual(differences(inHermes(js(`[badShape(${JSON.stringify(f)})]`), {}, v), inRust('shape', f)), [], f);
  });

  test(`in-place toUpperCase gives the same as Hermes ${v}`, { skip: skipReason }, () => {
    for (const t of ['abc', 'ñandú', 'x'.repeat(100)]) assert.deepEqual(differences(inHermes(js(`[inPlace(${JSON.stringify(t)})]`), {}, v), inRust('inplace', t)), [], t);
  });

  test(`with closures, shared cells and literal types ('bus' | 'train'): uppercase, normalize and local time same as Hermes ${v}`, { skip: skipReason }, () => {
    for (const [t, t0] of [['abc', 1.7e12], ['ñandú Σ', 1711846800000]] as const) {
      for (const tz of ['Europe/Lisbon', 'America/New_York']) {
        const env = { TZ: tz };
        const h = inHermes(js(`inClosures(${JSON.stringify(t)}, ${t0})`), env, v);
        const r = spawnSync(native(), ['closures', t, String(t0)], { encoding: 'utf8', env: { ...process.env, ...env, XTR_TEST_ENGINE: v } });
        assert.equal(r.status, 0, r.stderr);
        assert.ok(h.split('\n').length > 200);
        assert.deepEqual(differences(h, r.stdout), [], `${t} ${tz}`);
      }
    }
  });
}
