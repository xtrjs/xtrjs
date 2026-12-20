import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceHash, transformSource } from '../packages/xtrjs/src/transform.ts';
import { buildProject, findXtr, IOS_TARGETS } from '../packages/xtrjs/src/compiler/project.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'packages/xtrjs/src/cli.ts');

/** Test project: two .xtr.ts files in different folders plus files that must not be picked up. */
function project(extra: Record<string, string> = {}): string {
  const p = mkdtempSync(join(tmpdir(), 'xtr-app-'));
  const fileMap: Record<string, string> = {
    'src/calc/ema.xtr.ts': readFileSync(join(root, 'examples/kernels/ema.ts'), 'utf8'),
    'src/rsi.xtr.ts': readFileSync(join(root, 'examples/kernels/rsi.ts'), 'utf8'),
    'src/App.ts': 'export const x: string = "not in the subset";\n',
    'node_modules/lib/a.xtr.ts': 'broken',
    'ios/Pods/b.xtr.ts': 'broken',
    'android/c.xtr.ts': 'broken',
    'build/d.xtr.ts': 'broken',
    '.hidden/e.xtr.ts': 'broken',
    '.xtr/crate/f.xtr.ts': 'broken',
    ...extra,
  };
  for (const [f, t] of Object.entries(fileMap)) {
    mkdirSync(join(p, f, '..'), { recursive: true });
    writeFileSync(join(p, f), t);
  }
  return p;
}

type Call = { cmd: string; args: string[]; env?: Record<string, string | undefined> };
const recorder = () => {
  const calls: Call[] = [];
  return { calls, run: (cmd: string, args: string[], env?: Record<string, string | undefined>) => void calls.push({ cmd, args, env }) };
};

test('findXtr finds the project .xtr.ts files and skips node_modules, ios, android, build and hidden folders', () => {
  const p = project();
  assert.deepEqual(findXtr(p).map((f) => relative(p, f)), ['src/calc/ema.xtr.ts', 'src/rsi.xtr.ts']);
});

/**
 * Monorepo (pnpm, npm/yarn workspaces): the app depends on packages of the same repository, linked in node_modules
 * with a symlink to their folder. Metro compiles their sources like the app's, so their *.xtr.ts belong to the app too.
 */
function monorepo(): { root: string; app: string } {
  const root = mkdtempSync(join(tmpdir(), 'xtr-mono-'));
  const ema = readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), 'examples/kernels/ema.ts'), 'utf8');
  const rsi = readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), 'examples/kernels/rsi.ts'), 'utf8');
  const write = (f: string, t: string) => {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), t);
  };
  const symlink = (from: string, toPath: string) => {
    mkdirSync(join(root, from, '..'), { recursive: true });
    symlinkSync(relative(join(root, from, '..'), join(root, toPath)), join(root, from));
  };
  write('package.json', JSON.stringify({ private: true, workspaces: ['apps/*', 'packages/*'] }));
  // The app: depends on two packages of the repository and on one from the registry.
  write('apps/mobile/package.json', JSON.stringify({ name: 'mobile', dependencies: { '@x/core': 'workspace:*', '@x/hoisted': 'workspace:*', lib: '1.0.0' } }));
  write('apps/mobile/src/app.xtr.ts', ema);
  // pnpm: the link goes in the app's node_modules; the registry package is another link, to node_modules/.pnpm.
  symlink('apps/mobile/node_modules/@x/core', 'packages/core');
  write('node_modules/.pnpm/lib@1.0.0/node_modules/lib/package.json', JSON.stringify({ name: 'lib' }));
  write('node_modules/.pnpm/lib@1.0.0/node_modules/lib/x.xtr.ts', 'broken');
  symlink('apps/mobile/node_modules/lib', 'node_modules/.pnpm/lib@1.0.0/node_modules/lib');
  // npm/yarn: the link goes in the root node_modules (hoisting).
  symlink('node_modules/@x/hoisted', 'packages/hoisted');
  write('packages/hoisted/package.json', JSON.stringify({ name: '@x/hoisted' }));
  // core depends on another repository package (followed) and on the app itself (not walked twice).
  write('packages/core/package.json', JSON.stringify({ name: '@x/core', dependencies: { '@x/geo': 'workspace:*', mobile: 'workspace:*' }, devDependencies: { '@x/dev': 'workspace:*' } }));
  write('packages/core/src/core.xtr.ts', rsi.replace(/export function rsi\b/, 'export function rsiCore'));
  write('packages/core/node_modules/dep/y.xtr.ts', 'broken');
  symlink('packages/core/node_modules/@x/geo', 'packages/geo');
  symlink('packages/core/node_modules/@x/dev', 'packages/dev');
  symlink('packages/core/node_modules/mobile', 'apps/mobile');
  write('packages/geo/package.json', JSON.stringify({ name: '@x/geo' }));
  write('packages/geo/geo.xtr.ts', ema.replace(/export function ema\b/, 'export function emaGeo'));
  // devDependencies do not go into the bundle: they are not walked.
  write('packages/dev/package.json', JSON.stringify({ name: '@x/dev' }));
  write('packages/dev/d.xtr.ts', 'broken');
  // A repository package the app does not depend on.
  write('packages/other/package.json', JSON.stringify({ name: '@x/other' }));
  write('packages/other/o.xtr.ts', 'broken');
  return { root: realpathSync(root), app: join(realpathSync(root), 'apps/mobile') };
}

test('findXtr in a monorepo: also the *.xtr.ts of the repository packages the app depends on', () => {
  const { root, app } = monorepo();
  assert.deepEqual(
    findXtr(app).map((f) => relative(root, f)),
    ['apps/mobile/src/app.xtr.ts', 'packages/core/src/core.xtr.ts', 'packages/geo/geo.xtr.ts'],
  );
});

test('build in a monorepo compiles the *.xtr.ts of the app and of its packages, with the hash of each', () => {
  const { app } = monorepo();
  const r = buildProject({ project: app, ios: false, run: recorder().run });
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.exports.map((f) => f.name).sort(), ['ema', 'emaGeo', 'rsiCore']);
  const rs = readFileSync(join(app, '.xtr/crate/src/ffi.rs'), 'utf8');
  const h = sourceHash(readFileSync(join(app, '../../packages/core/src/core.xtr.ts'), 'utf8'));
  assert.ok(rs.includes(`name: b"rsiCore\\0".as_ptr() as *const c_char, hash: b"${h}\\0"`), 'rsiCore hash in the registry');
});

test('build without --ios generates the crate with the registry and the hash of each file, with no pod or cargo', () => {
  const p = project();
  const g = recorder();
  const r = buildProject({ project: p, ios: false, run: g.run });
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(g.calls, []);
  const crate = join(p, '.xtr/crate');
  for (const f of ['Cargo.toml', 'src/lib.rs', 'src/ffi.rs', 'include/xtr.h']) assert.ok(existsSync(join(crate, f)), f);
  assert.match(readFileSync(join(crate, 'Cargo.toml'), 'utf8'), /staticlib/);
  const rs = readFileSync(join(crate, 'src/ffi.rs'), 'utf8');
  const hEma = sourceHash(readFileSync(join(p, 'src/calc/ema.xtr.ts'), 'utf8'));
  const hRsi = sourceHash(readFileSync(join(p, 'src/rsi.xtr.ts'), 'utf8'));
  assert.ok(rs.includes(`name: b"ema\\0".as_ptr() as *const c_char, hash: b"${hEma}\\0"`), 'ema hash in the registry');
  assert.ok(rs.includes(`name: b"rsi\\0".as_ptr() as *const c_char, hash: b"${hRsi}\\0"`), 'rsi hash in the registry');
  // The native sources are fixed and live in the package: build no longer generates a pod.
  assert.ok(!existsSync(join(p, '.xtr/Xtr.podspec')));
  assert.ok(!existsSync(join(p, '.xtr/ios')));
});

test('build: a file with a store gets the fingerprint the bundle checks, which covers the shape of the store', () => {
  const cart = "import { Store } from 'xtrjs/store';\nexport type Line = { kind: 'b'; n: i32 } | { kind: 'a'; s: string };\nexport class Cart extends Store {\n  #lines: Line[] = [];\n  get size(): i32 { return this.#lines.length; }\n}\n";
  const p = project({ 'src/cart.xtr.ts': cart });
  const r = buildProject({ project: p, ios: false, run: recorder().run });
  assert.deepEqual(r.diagnostics, []);
  const own = /const __xtrH: string = "([0-9a-f]{16})";/.exec(transformSource(join(p, 'src/cart.xtr.ts'), cart, { dev: false })!)![1];
  assert.notEqual(own, sourceHash(cart));
  const rs = readFileSync(join(p, '.xtr/crate/src/ffi.rs'), 'utf8');
  assert.ok(rs.includes(`name: b"Cart__get__size\\0".as_ptr() as *const c_char, hash: b"${own}\\0"`), 'the store\'s hash in the registry');
  assert.ok(rs.includes(`hash: b"${sourceHash(readFileSync(join(p, 'src/rsi.xtr.ts'), 'utf8'))}\\0"`), 'a file without stores keeps its own');
});

test('build rewrites only what changes (cargo does not recompile if the .xtr.ts files do not change)', () => {
  const p = project();
  buildProject({ project: p, ios: false, run: recorder().run });
  const lib = join(p, '.xtr/crate/src/ffi.rs');
  const before = statSync(lib).mtimeMs;
  utimesSync(lib, new Date(before - 10_000), new Date(before - 10_000));
  const old = statSync(lib).mtimeMs;
  buildProject({ project: p, ios: false, run: recorder().run });
  assert.equal(statSync(lib).mtimeMs, old, 'ffi.rs was not touched');
  writeFileSync(join(p, 'src/rsi.xtr.ts'), readFileSync(join(p, 'src/rsi.xtr.ts'), 'utf8') + '\n');
  buildProject({ project: p, ios: false, run: recorder().run });
  assert.notEqual(statSync(lib).mtimeMs, old, 'the rsi hash changes: ffi.rs is rewritten');
});

const all = () => true;

test('build --ios without --sdk compiles both staticlibs (as a check), without merging anything', () => {
  const p = project();
  const g = recorder();
  const r = buildProject({ project: p, ios: true, run: g.run, installed: all });
  assert.deepEqual(r.diagnostics, []);
  const manifest = join(p, '.xtr/crate/Cargo.toml');
  assert.deepEqual(IOS_TARGETS, ['aarch64-apple-ios', 'aarch64-apple-ios-sim']);
  assert.deepEqual(g.calls.map((l) => [l.cmd, ...l.args]), IOS_TARGETS.map((t) => ['cargo', 'build', '--manifest-path', manifest, '--release', '--lib', '--target', t]));
  for (const l of g.calls) assert.equal(l.env?.IPHONEOS_DEPLOYMENT_TARGET, '15.1');
});

test('build --sdk iphonesimulator --archs arm64 --lib-out: only aarch64-apple-ios-sim, and the lib in lib-out', () => {
  const p = project();
  const g = recorder();
  const out = join(p, 'out/libxtr_app.a');
  buildProject({ project: p, ios: true, sdk: 'iphonesimulator', archs: ['arm64'], libOut: out, minIos: '16.0', run: g.run, installed: all });
  const manifest = join(p, '.xtr/crate/Cargo.toml');
  assert.deepEqual(g.calls.map((l) => [l.cmd, ...l.args]), [
    ['cargo', 'build', '--manifest-path', manifest, '--release', '--lib', '--target', 'aarch64-apple-ios-sim'],
    ['xcrun', 'lipo', '-create', join(p, '.xtr/crate/target/aarch64-apple-ios-sim/release/libxtr_out.a'), '-output', out],
  ]);
  assert.equal(g.calls[0].env?.IPHONEOS_DEPLOYMENT_TARGET, '16.0');
});

test('build --sdk iphoneos: aarch64-apple-ios', () => {
  const p = project();
  const g = recorder();
  buildProject({ project: p, ios: true, sdk: 'iphoneos', archs: ['arm64'], libOut: join(p, 'l.a'), run: g.run, installed: all });
  assert.deepEqual(g.calls[0].args.slice(-1), ['aarch64-apple-ios']);
});

test('build: simulator x86_64 without its Rust target uses the stub for that slice and warns; with the target, Rust', () => {
  const p = project();
  const g = recorder();
  const out = join(p, 'libxtr_app.a');
  const r = buildProject({ project: p, ios: true, sdk: 'iphonesimulator', archs: ['arm64', 'x86_64'], libOut: out, run: g.run, installed: (t) => t !== 'x86_64-apple-ios' });
  assert.deepEqual(g.calls.map((l) => l.cmd), ['cargo', 'bash', 'xcrun']);
  const stub = g.calls[1].args;
  assert.match(stub[0], /ios[\\/]xtr-stub\.sh$/);
  assert.deepEqual(stub.slice(2), ['iphonesimulator', '15.1', 'x86_64']);
  assert.deepEqual(g.calls[2].args.slice(0, 2), ['lipo', '-create']);
  assert.ok(g.calls[2].args.includes(stub[1]));
  assert.match(r.warnings.join('\n'), /x86_64-apple-ios.*rustup target add x86_64-apple-ios/);

  const g2 = recorder();
  buildProject({ project: p, ios: true, sdk: 'iphonesimulator', archs: ['arm64', 'x86_64'], libOut: out, run: g2.run, installed: all });
  assert.deepEqual(g2.calls.filter((l) => l.cmd === 'cargo').map((l) => l.args.at(-1)), ['aarch64-apple-ios-sim', 'x86_64-apple-ios']);
});

test('build: without the arm64 Rust target it fails with the command that fixes it', () => {
  const p = project();
  assert.throws(
    () => buildProject({ project: p, ios: true, sdk: 'iphonesimulator', archs: ['arm64'], libOut: join(p, 'l.a'), run: recorder().run, installed: () => false }),
    /rustup target add aarch64-apple-ios-sim/,
  );
});

test('build with a subset error returns the diagnostic and neither generates the pod nor calls cargo', () => {
  const p = project({ 'src/bad.xtr.ts': 'export function f(x: f64): f64 {\n  const s = /x/;\n  return x;\n}\n' });
  const g = recorder();
  const r = buildProject({ project: p, ios: true, run: g.run });
  assert.equal(r.diagnostics.length, 1);
  assert.equal(r.diagnostics[0].code, 'TSN008');
  assert.equal(r.diagnostics[0].file, join(p, 'src/bad.xtr.ts'));
  assert.equal(r.diagnostics[0].line, 2);
  assert.deepEqual(g.calls, []);
});

test('build detects the same export in two .xtr.ts files (TSN042)', () => {
  const p = project({ 'src/another/ema.xtr.ts': readFileSync(join(root, 'examples/kernels/ema.ts'), 'utf8') });
  const r = buildProject({ project: p, ios: false, run: recorder().run });
  assert.deepEqual(r.diagnostics.map((d) => d.code), ['TSN042']);
});

test('build without any .xtr.ts is a clear error', () => {
  const p = mkdtempSync(join(tmpdir(), 'xtr-empty-'));
  assert.throws(() => buildProject({ project: p, ios: false, run: recorder().run }), /no \*\.xtr\.ts files/);
});

test('cli build: exit code 0 and summary; with a subset error, exit code 1 and file:line:col', () => {
  const p = project();
  const ok = spawnSync('node', [cli, 'build', '--project', p], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /2 files/);
  assert.match(ok.stdout, /ema, rsi/);
  writeFileSync(join(p, 'src/bad.xtr.ts'), 'export function f(x: any): f64 {\n  return 1;\n}\n');
  const bad = spawnSync('node', [cli, 'build', '--project', p], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /bad\.xtr\.ts:1:22 TSN001/);
});

test('cli build --format xcode: errors come out as "file:line:col: error:" (Xcode marks them in the code)', () => {
  const p = project({ 'src/bad.xtr.ts': 'export function f(x: f64): f64 {\n  const s = /x/;\n  return x;\n}\n' });
  const r = spawnSync('node', [cli, 'build', '--project', p, '--format', 'xcode'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /bad\.xtr\.ts:2:13: error: TSN008 /);
  assert.match(r.stdout + r.stderr, /bad\.xtr\.ts:2:13: note: help: /);
});

test('the crate build generates compiles with cargo (host) and keeps the target folder between builds', () => {
  const p = project();
  buildProject({ project: p, ios: false, run: recorder().run });
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: join(p, '.xtr/crate'), encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  cpSync(join(root, 'examples/kernels/ema.ts'), join(p, 'src/calc/ema.xtr.ts'));
  buildProject({ project: p, ios: false, run: recorder().run });
  assert.ok(existsSync(join(p, '.xtr/crate/target')), 'the cargo target folder is kept');
});
