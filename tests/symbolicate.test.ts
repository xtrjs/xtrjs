// Native frames back to the *.xtr.ts (docs/crash-reporting.md): the generated lib.rs marks the Rust of each line of a
// .xtr.ts (`/* xtr: areaOf @ src/geometry.xtr.ts:12 */`), and `xtr symbolicate` turns the `lib.rs:<line>` of a
// symbolicated native frame (Sentry, Crashlytics, atos, llvm-symbolizer) into the function and line of the .xtr.ts.
// The release profile keeps line tables (`debug = "line-tables-only"`), so the dSYM and the unstripped .so have them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { symbolicate } from '../packages/xtrjs/src/symbolicate.ts';
import { TARGET } from './support.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/stack.ts', import.meta.url));
const cli = join(root, 'packages/xtrjs/src/cli.ts');

/** The 1-based line of lib.rs that contains `text`. */
const lineOf = (librs: string, text: string) => librs.split('\n').findIndex((l) => l.includes(text)) + 1;

test('lib.rs marks the Rust of each .xtr.ts line, with the path relative to the app', () => {
  const v = validate([FIXTURE], { jsi: true, root: root });
  assert.deepEqual(v.diagnostics, []);
  const code = v.emitted!.code;
  assert.match(code, /\/\* xtr: checkRadius @ tests\/fixtures\/stack\.ts:5 \*\//);
  assert.match(code, /\/\* xtr: Counter\.add @ tests\/fixtures\/stack\.ts:50 \*\//);
  // A copy of a generic function: the original line and name.
  assert.match(code, /\/\* xtr: first @ tests\/fixtures\/stack\.ts:57 \*\//);
  assert.match(code, /TsnSite \{ f: "checkRadius", a: "tests\/fixtures\/stack\.ts", l: 5, c: 20 \}/);
  assert.doesNotMatch(code, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('symbolicate maps lib.rs lines of native frames to the .xtr.ts', () => {
  const librs = validate([FIXTURE], { jsi: true }).emitted!.code;
  const n = lineOf(librs, '"radius must be positive"');
  const m = lineOf(librs, '"too much"');
  const text = [
    `0   ExampleApp  0x0000000100f3c2a4 xtr_out::checkRadius (in ExampleApp) (lib.rs:${n})`,
    `1   ExampleApp  0x0000000100f3c3b0 xtr_out::tsn_k_Counter__m_add + 12 (/Users/ci/app/.xtr/crate/src/lib.rs:${m}:9)`,
    '2   ExampleApp  0x0000000100f3c3b0 main (main.m:3)',
  ].join('\n');
  const r = symbolicate(text, librs).split('\n');
  assert.equal(r[0], `${text.split('\n')[0]} → checkRadius (stack.ts:5)`);
  assert.equal(r[1], `${text.split('\n')[1]} → Counter.add (stack.ts:50)`);
  assert.equal(r[2], text.split('\n')[2]);
});

test('symbolicate also maps the Rust name of a frame without a line (no debug info, or a crash reporter that shows only the function)', () => {
  const librs = validate([FIXTURE], { jsi: true }).emitted!.code;
  const cases: [string, string][] = [
    // atos with a dSYM without line tables: the v0-mangled name (Rust's default), which atos does not demangle.
    ['_RNvCsjaaHmvytpgr_7xtr_out4deep (in app) + 44', 'deep (stack.ts:70)'],
    // A function that can recurse: its body is in `tsn_r_deep` (recursion.ts).
    ['_RNvCsjaaHmvytpgr_7xtr_out10tsn_r_deep (in app) + 12', 'deep (stack.ts:70)'],
    // Demangled (Sentry, llvm-symbolizer): a class method, a copy of a generic, the registry's wrapper.
    ['xtr_out::tsn_k_Counter__m_add + 12', 'Counter.add (stack.ts:50)'],
    ['xtr_out::first__str', 'first (stack.ts:57)'],
    // Legacy mangling, with its hash.
    ['_ZN7xtr_out6areaOf17h0123456789abcdefE + 8', 'areaOf (stack.ts:9)'],
    ['xtr_out::ffi::xtr_areaOf', 'areaOf (stack.ts:9)'],
  ];
  for (const [l, target] of cases) assert.equal(symbolicate(l, librs), `${l} → ${target}`);
  // The runtime of XTR (not a .xtr.ts function) and other code: unchanged.
  for (const l of ['xtr_out::tsn_with_site<f64> (lib.rs:98)', 'xtr_out::TsnStr::from_str', 'core::panicking::panic + 4']) assert.equal(symbolicate(l, librs), l);
});

test('xtr symbolicate reads the crate of the project and a stack from a file or stdin', () => {
  const app = mkdtempSync(join(tmpdir(), 'xtr-sym-'));
  const crate = join(app, '.xtr/crate');
  assert.deepEqual(compileCrate([FIXTURE], crate, { jsi: true }).diagnostics, []);
  const librs = readFileSync(join(crate, 'src/lib.rs'), 'utf8');
  const n = lineOf(librs, '"empty list"');
  const stack = join(app, 'stack.txt');
  writeFileSync(stack, `xtr_out::first__str at lib.rs:${n}\n`);
  const a = spawnSync('node', [cli, 'symbolicate', '--project', app, stack], { encoding: 'utf8' });
  assert.equal(a.status, 0, a.stderr);
  assert.equal(a.stdout, `xtr_out::first__str at lib.rs:${n} → first (stack.ts:57)\n`);
  const b = spawnSync('node', [cli, 'symbolicate', '--project', app], { encoding: 'utf8', input: `lib.rs:${n}` });
  assert.equal(b.status, 0, b.stderr);
  assert.equal(b.stdout, `lib.rs:${n} → first (stack.ts:57)\n`);
});

test('the release profile keeps line tables: a native crash symbolicated with the dSYM maps to the .xtr.ts line', { skip: process.platform !== 'darwin' && 'dsymutil and atos are macOS tools' }, () => {
  const out = mkdtempSync(join(tmpdir(), 'xtr-crash-'));
  const crate = join(out, 'crate');
  assert.deepEqual(compileCrate([FIXTURE], crate, { jsi: true }).diagnostics, []);
  assert.match(readFileSync(join(crate, 'Cargo.toml'), 'utf8'), /\[profile\.release\]\nopt-level = 3\npanic = "unwind"\ndebug = "line-tables-only"\n/);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: crate, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: join(TARGET, 'crash') } });
  assert.equal(b.status, 0, b.stderr);
  // Linked like an app (ld64 leaves the DWARF in the archive's objects), its dSYM made by dsymutil as Xcode does, and
  // the binary stripped: only the dSYM can name the frames.
  const bin = join(out, 'app');
  const cc = spawnSync('clang', ['-O2', join(root, 'tests/c/crash_test.c'), '-I', join(crate, 'include'), join(TARGET, 'crash/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  assert.equal(spawnSync('dsymutil', [bin, '-o', `${bin}.dSYM`], { encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync('strip', [bin]).status, 0);
  const r = spawnSync(bin, ['1e15'], { encoding: 'utf8' });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const load = /load (0x[0-9a-f]+)/.exec(r.stdout)![1];
  const frames = [...r.stdout.matchAll(/frame (0x[0-9a-f]+)/g)].map((m) => m[1]);
  const a = spawnSync('atos', ['-i', '-o', join(`${bin}.dSYM`, 'Contents/Resources/DWARF/app'), '-l', load, ...frames], { encoding: 'utf8' });
  assert.equal(a.status, 0, a.stderr);
  const librs = readFileSync(join(crate, 'src/lib.rs'), 'utf8');
  const s = symbolicate(a.stdout, librs);
  assert.match(s, /xtr_out\d+(?:tsn_r_)?down \(in app\) \(lib\.rs:\d+\) → down \(stack\.ts:8[01]\)/, s);
});
