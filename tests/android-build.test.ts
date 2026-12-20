// Android build (launched by the Gradle task of the package's android/ library before CMake):
// decides whether there is native code (XTR_BUILD and the variant), compiles the *.xtr.ts with cargo-ndk for the ABIs in
// reactNativeArchitectures and leaves libxtr_app.a per ABI plus xtr-mode.txt, which the CMakeLists reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANDROID_TARGETS, buildAndroid, androidMode } from '../packages/xtrjs/src/compiler/android.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'packages/xtrjs/src/cli.ts');
const EMA = readFileSync(join(root, 'examples/kernels/ema.ts'), 'utf8');

function app(fileMap: Record<string, string> = { 'src/ema.xtr.ts': EMA }): string {
  const p = mkdtempSync(join(tmpdir(), 'xtr-android-'));
  for (const [f, t] of Object.entries({ 'package.json': '{"name":"app"}\n', ...fileMap })) {
    mkdirSync(dirname(join(p, f)), { recursive: true });
    writeFileSync(join(p, f), t);
  }
  return p;
}

type Call = { cmd: string; args: string[]; env?: Record<string, string | undefined> };
/** Fake runner: records the call and, like cargo-ndk, leaves a staticlib in target/<triple>/release. */
function recorder() {
  const calls: Call[] = [];
  const run = (cmd: string, args: string[], env?: Record<string, string | undefined>) => {
    calls.push({ cmd, args, env });
    const manifest = args[args.indexOf('--manifest-path') + 1];
    for (let i = 0; i < args.length; i++) {
      if (args[i] !== '-t') continue;
      const out = join(dirname(manifest), 'target', ANDROID_TARGETS[args[i + 1]], 'release', 'libxtr_out.a');
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `lib ${args[i + 1]}`);
    }
  };
  return { calls, run };
}
const tools = { cargo: '/fake/.cargo/bin/cargo', cargoNdk: true };
const all = () => true;

test('androidMode: auto gives native except in Debug variants; always and never win; any other value is an error', () => {
  assert.equal(androidMode(undefined, 'release'), 'native');
  assert.equal(androidMode('auto', 'release'), 'native');
  assert.equal(androidMode('', 'stagingRelease'), 'native');
  assert.equal(androidMode(undefined, 'debug'), 'stub');
  assert.equal(androidMode('auto', 'freeDebug'), 'stub');
  assert.equal(androidMode('always', 'debug'), 'native');
  assert.equal(androidMode('never', 'release'), 'stub');
  assert.throws(() => androidMode('often', 'release'), /XTR_BUILD must be always, never or auto/);
});

test('Android ABIs and their Rust targets', () => {
  assert.deepEqual(ANDROID_TARGETS, {
    'arm64-v8a': 'aarch64-linux-android',
    'armeabi-v7a': 'armv7-linux-androideabi',
    x86: 'i686-linux-android',
    x86_64: 'x86_64-linux-android',
  });
});

test('Debug: no Rust or cargo (xtr-mode.txt = stub) and nothing validated', () => {
  const p = app({ 'src/bad.xtr.ts': 'broken(' });
  const lib = join(p, 'out');
  const g = recorder();
  const r = buildAndroid({ project: p, abis: ['arm64-v8a'], libDir: lib, api: 24, variant: 'debug', run: g.run, tools: { cargo: null, cargoNdk: false } });
  assert.equal(r.mode, 'stub');
  assert.deepEqual(g.calls, []);
  assert.equal(readFileSync(join(lib, 'xtr-mode.txt'), 'utf8'), 'stub\n');
  assert.match(r.message, /debug build without native code/);
});

test('Release: cargo ndk with the requested ABIs and the minimum API; one libxtr_app.a per ABI and xtr-mode.txt = native', () => {
  const p = app();
  const lib = join(p, 'out');
  const g = recorder();
  const r = buildAndroid({ project: p, abis: ['arm64-v8a', 'x86_64'], libDir: lib, api: 24, variant: 'release', ndkHome: '/ndk/28', run: g.run, installed: all, tools });
  assert.equal(r.mode, 'native');
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.exports.map((f) => f.name), ['ema']);
  const manifest = join(p, '.xtr/crate/Cargo.toml');
  assert.deepEqual(g.calls.map((l) => [l.cmd, ...l.args]), [
    ['/fake/.cargo/bin/cargo', 'ndk', '-t', 'arm64-v8a', '-t', 'x86_64', '--platform', '24', '--manifest-path', manifest, 'build', '--release', '--lib'],
  ]);
  assert.equal(g.calls[0].env?.ANDROID_NDK_HOME, '/ndk/28');
  // panic = "unwind" whatever the environment says (the bridge turns panics into JavaScript errors).
  assert.equal(g.calls[0].env?.CARGO_PROFILE_RELEASE_PANIC, 'unwind');
  assert.equal(readFileSync(join(lib, 'arm64-v8a/libxtr_app.a'), 'utf8'), 'lib arm64-v8a');
  assert.equal(readFileSync(join(lib, 'x86_64/libxtr_app.a'), 'utf8'), 'lib x86_64');
  assert.equal(readFileSync(join(lib, 'xtr-mode.txt'), 'utf8'), 'native\n');
});

test('Release with no changes does not rewrite libxtr_app.a or xtr-mode.txt (CMake does not relink)', () => {
  const p = app();
  const lib = join(p, 'out');
  const opts = { project: p, abis: ['arm64-v8a'], libDir: lib, api: 24, variant: 'release', installed: all, tools };
  buildAndroid({ ...opts, run: recorder().run });
  const old = new Date(Date.now() - 60_000);
  for (const f of ['arm64-v8a/libxtr_app.a', 'xtr-mode.txt']) utimesSync(join(lib, f), old, old);
  const before = statSync(join(lib, 'arm64-v8a/libxtr_app.a')).mtimeMs;
  buildAndroid({ ...opts, run: recorder().run });
  assert.equal(statSync(join(lib, 'arm64-v8a/libxtr_app.a')).mtimeMs, before);
  assert.equal(statSync(join(lib, 'xtr-mode.txt')).mtimeMs, before);
});

test('Release: if the Rust target of some ABI is missing it fails before cargo, with rustup, doctor and XTR_BUILD=never', () => {
  const p = app();
  const g = recorder();
  assert.throws(
    () =>
      buildAndroid({
        project: p,
        abis: ['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64'],
        libDir: join(p, 'out'),
        api: 24,
        variant: 'release',
        run: g.run,
        installed: (t) => t === 'aarch64-linux-android',
        tools,
      }),
    (e: Error) => {
      assert.match(e.message, /armv7-linux-androideabi \(armeabi-v7a\), i686-linux-android \(x86\), x86_64-linux-android \(x86_64\)/);
      assert.match(e.message, /rustup target add armv7-linux-androideabi i686-linux-android x86_64-linux-android/);
      assert.match(e.message, /npx xtr doctor/);
      assert.match(e.message, /reactNativeArchitectures/);
      assert.match(e.message, /XTR_BUILD=never/);
      return true;
    },
  );
  assert.deepEqual(g.calls, []);
});

test('Release without cargo or cargo-ndk: an error that says how to install it and how to build without native code', () => {
  const p = app();
  const base = { project: p, abis: ['arm64-v8a'], libDir: join(p, 'out'), api: 24, variant: 'release', run: recorder().run, installed: all };
  assert.throws(() => buildAndroid({ ...base, tools: { cargo: null, cargoNdk: false } }), /Rust \(cargo\) was not found[\s\S]*rustup\.rs[\s\S]*XTR_BUILD=never/);
  assert.throws(() => buildAndroid({ ...base, tools: { cargo: '/c/cargo', cargoNdk: false } }), /cargo-ndk is not installed[\s\S]*cargo install cargo-ndk[\s\S]*XTR_BUILD=never/);
});

test('Release with a subset error: diagnostics and no cargo', () => {
  const p = app({ 'src/bad.xtr.ts': 'export function f(x: f64): f64 {\n  const s = /x/;\n  return x;\n}\n' });
  const g = recorder();
  const r = buildAndroid({ project: p, abis: ['arm64-v8a'], libDir: join(p, 'out'), api: 24, variant: 'release', run: g.run, installed: all, tools });
  assert.deepEqual(r.diagnostics.map((d) => [d.code, d.line, d.col]), [['TSN008', 2, 13]]);
  assert.deepEqual(g.calls, []);
});

test('Release with no .xtr.ts at all: no native code (stub) and no error', () => {
  const p = app({});
  const g = recorder();
  const r = buildAndroid({ project: p, abis: ['arm64-v8a'], libDir: join(p, 'out'), api: 24, variant: 'release', run: g.run, installed: () => false, tools: { cargo: null, cargoNdk: false } });
  assert.equal(r.mode, 'stub');
  assert.match(r.message, /no \*\.xtr\.ts files/);
  assert.deepEqual(g.calls, []);
});

test('cli build --android (Debug): exits with 0 without Rust; unknown XTR_BUILD and missing cargo, with «error: XTR:»', () => {
  const p = app();
  const lib = join(p, 'out');
  const env = { PATH: '/usr/bin:/bin', HOME: mkdtempSync(join(tmpdir(), 'xtr-home-')) };
  const args = (variant: string) => [cli, 'build', '--project', p, '--android', '--abis', 'arm64-v8a,x86_64', '--lib-dir', lib, '--android-api', '24', '--variant', variant, '--format', 'gradle'];
  const dbg = spawnSync(process.execPath, args('debug'), { encoding: 'utf8', env });
  assert.equal(dbg.status, 0, dbg.stderr);
  assert.match(dbg.stdout, /XTR: debug build without native code/);
  assert.equal(readFileSync(join(lib, 'xtr-mode.txt'), 'utf8'), 'stub\n');

  const bad = spawnSync(process.execPath, args('release'), { encoding: 'utf8', env: { ...env, XTR_BUILD: 'x' } });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout + bad.stderr, /error: XTR: XTR_BUILD must be always, never or auto/);

  const failed = spawnSync(process.execPath, args('release'), { encoding: 'utf8', env });
  assert.equal(failed.status, 1);
  const output = failed.stdout + failed.stderr;
  assert.match(output, /error: XTR: Rust \(cargo\) was not found/);
  for (const l of output.trim().split('\n')) assert.match(l, /^error: XTR: /);

  const never = spawnSync(process.execPath, args('release'), { encoding: 'utf8', env: { ...env, XTR_BUILD: 'never' } });
  assert.equal(never.status, 0, never.stderr);
  assert.match(never.stdout, /release build without native code \(XTR_BUILD=never\)/);
});

test('cli build --android --format gradle: a subset error comes out as «file:line:col: error:»', () => {
  const p = app({ 'src/bad.xtr.ts': 'export function f(x: f64): f64 {\n  const s = /x/;\n  return x;\n}\n' });
  const r = spawnSync(
    process.execPath,
    [cli, 'build', '--project', p, '--android', '--abis', 'arm64-v8a', '--lib-dir', join(p, 'out'), '--android-api', '24', '--variant', 'release', '--format', 'gradle'],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /bad\.xtr\.ts:2:13: error: TSN008 /);
});

// Real build with cargo-ndk and the installed NDK (only arm64-v8a, whose target is usually present).
const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk');
const ndks = existsSync(join(sdk, 'ndk')) ? readdirSync(join(sdk, 'ndk')).sort() : [];
const ndk = ndks.length ? join(sdk, 'ndk', ndks.at(-1)!) : '';
const sysroot = spawnSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' }).stdout?.trim() ?? '';
const hasAndroid =
  ndk !== '' &&
  existsSync(join(sysroot, 'lib/rustlib/aarch64-linux-android')) &&
  spawnSync('cargo', ['ndk', '--version'], { encoding: 'utf8' }).status === 0;

test('real build --android (cargo-ndk, arm64-v8a): the staticlib exports xtr_registry and the functions', { skip: !hasAndroid, timeout: 600_000 }, () => {
  const p = app();
  const lib = join(p, 'out');
  const r = spawnSync(
    process.execPath,
    [cli, 'build', '--project', p, '--android', '--abis', 'arm64-v8a', '--lib-dir', lib, '--android-api', '24', '--variant', 'release', '--format', 'gradle'],
    { encoding: 'utf8', env: { ...process.env, ANDROID_NDK_HOME: ndk } },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /exports in global\.__xtr: ema/);
  const nm = join(ndk, 'toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-nm');
  const symbols = spawnSync(nm, ['-g', '--defined-only', join(lib, 'arm64-v8a/libxtr_app.a')], { encoding: 'utf8' }).stdout;
  assert.match(symbols, /\bxtr_registry\b/);
  assert.match(symbols, /\bxtr_ema\b/);
});

// Transcendental Math: libxtr.so must import the 21 functions from bionic's libm, the same one Hermes uses.
// The real staticlib is linked with the target_link_libraries arguments from the CMakeLists, in their order.
test('real build --android: linked as in the CMakeLists, the 21 Math functions come from the bionic libm', { skip: !hasAndroid, timeout: 600_000 }, () => {
  const p = app({ 'src/trans.xtr.ts': readFileSync(join(root, 'tests/fixtures/transcendental.ts'), 'utf8') });
  const lib = join(p, 'out');
  const r = spawnSync(
    process.execPath,
    [cli, 'build', '--project', p, '--android', '--abis', 'arm64-v8a', '--lib-dir', lib, '--android-api', '24', '--variant', 'release', '--format', 'gradle'],
    { encoding: 'utf8', env: { ...process.env, ANDROID_NDK_HOME: ndk } },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cmake = readFileSync(join(root, 'packages/xtrjs/android/CMakeLists.txt'), 'utf8');
  const items = cmake.match(/target_link_libraries\(xtr PRIVATE ([^)]*xtr_app[^)]*)\)/)![1].trim().split(/\s+/);
  const args = items.map((x) => (x === 'xtr_app' ? join(lib, 'arm64-v8a/libxtr_app.a') : `-l${x}`));
  const bin = join(ndk, 'toolchains/llvm/prebuilt/darwin-x86_64/bin');
  writeFileSync(join(p, 'keep.c'), 'extern void *xtr_registry(void);\nvoid *keep(void) { return xtr_registry(); }\n');
  const so = join(p, 'libxtr.so');
  const l = spawnSync(join(bin, 'aarch64-linux-android24-clang'), ['-shared', '-o', so, join(p, 'keep.c'), ...args, '-llog'], { encoding: 'utf8' });
  assert.equal(l.status, 0, l.stderr);
  const imp = spawnSync(join(bin, 'llvm-nm'), ['-D', '--undefined-only', so], { encoding: 'utf8' }).stdout;
  const fns = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'exp', 'expm1', 'log', 'log1p', 'log2', 'log10', 'cbrt', 'pow'];
  const missingOnes = fns.filter((f) => !new RegExp(`\\bU ${f}@LIBC\\b`).test(imp));
  assert.deepEqual(missingOnes, [], 'not from bionic (resolved inside the staticlib)');
});
