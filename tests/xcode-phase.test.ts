// The Xcode build phase (packages/xtrjs/ios/xtr-build-phase.sh) with the environment Xcode gives it:
// Debug without Rust (stub), Release with Rust, XTR_BUILD and the error when Rust is missing in Release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const PHASE = join(root, 'packages/xtrjs/ios/xtr-build-phase.sh');
const EMA = readFileSync(join(root, 'examples/kernels/ema.ts'), 'utf8');

/** An app with a .xtr.ts and the ios/ folder (with Pods/ if it is CocoaPods). */
function app(fileMap: Record<string, string> = {}): string {
  const p = mkdtempSync(join(tmpdir(), 'xtr-xcode-'));
  for (const [f, t] of Object.entries({ 'package.json': '{"name":"app"}\n', 'src/ema.xtr.ts': EMA, 'ios/Pods/.keep': '', ...fileMap })) {
    mkdirSync(dirname(join(p, f)), { recursive: true });
    writeFileSync(join(p, f), t);
  }
  return p;
}

/** Minimal Xcode environment: no cargo or node on the PATH (only /usr/bin and /bin) and an empty HOME. */
function phase(p: string, env: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), 'xtr-home-'));
  const r = spawnSync('/bin/bash', [PHASE], {
    encoding: 'utf8',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: home,
      CONFIGURATION: 'Debug',
      PLATFORM_NAME: 'iphonesimulator',
      ARCHS: 'arm64',
      IPHONEOS_DEPLOYMENT_TARGET: '15.1',
      CONFIGURATION_BUILD_DIR: join(p, 'ios/build/Products'),
      PODS_ROOT: join(p, 'ios/Pods'),
      ...env,
    },
  });
  return { ...r, output: r.stdout + r.stderr, lib: join(env.CONFIGURATION_BUILD_DIR ?? join(p, 'ios/build/Products'), 'libxtr_app.a') };
}

const symbols = (lib: string) => spawnSync('nm', ['-gU', lib], { encoding: 'utf8' }).stdout;
const archs = (lib: string) => spawnSync('lipo', ['-archs', lib], { encoding: 'utf8' }).stdout.trim().split(' ').sort();

test('Debug: stub without Rust or Node (the app uses JS); a second build does not rewrite the lib', () => {
  const p = app();
  const r = phase(p, {});
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /without native code/);
  assert.match(symbols(r.lib), /_xtr_registry/);
  assert.doesNotMatch(symbols(r.lib), /xtr_ema/);
  assert.deepEqual(archs(r.lib), ['arm64']);
  const old = new Date(Date.now() - 60_000);
  utimesSync(r.lib, old, old);
  const before = statSync(r.lib).mtimeMs;
  assert.equal(phase(p, {}).status, 0);
  assert.equal(statSync(r.lib).mtimeMs, before, 'without changes it is not relinked');
});

test('Debug with ARCHS="arm64 x86_64": stub with both architectures', () => {
  const r = phase(app(), { ARCHS: 'arm64 x86_64' });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(archs(r.lib), ['arm64', 'x86_64']);
});

test('Release without Rust fails with a message that says what to do (npx xtr doctor, XTR_BUILD=never)', () => {
  const r = phase(app(), { CONFIGURATION: 'Release', NODE_BINARY: process.execPath });
  assert.equal(r.status, 1);
  assert.match(r.output, /error: XTR: Rust \(cargo\) was not found/);
  assert.match(r.output, /npx xtr doctor/);
  assert.match(r.output, /XTR_BUILD=never/);
});

test('Release without any .xtr.ts (and without Rust): successful build with the stub, installs nothing', () => {
  const p = app();
  rmSync(join(p, 'src/ema.xtr.ts'));
  const r = phase(p, { CONFIGURATION: 'Release', NODE_BINARY: process.execPath });
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /no \*\.xtr\.ts files/);
  assert.match(symbols(r.lib), /_xtr_registry/);
  assert.doesNotMatch(symbols(r.lib), /xtr_ema/);
  assert.deepEqual(archs(r.lib), ['arm64']);
  // With the ARCHS of a simulator Release (arm64 x86_64), both slices.
  const r2 = phase(p, { CONFIGURATION: 'Release', NODE_BINARY: process.execPath, ARCHS: 'arm64 x86_64' });
  assert.equal(r2.status, 0, r2.output);
  assert.deepEqual(archs(r2.lib), ['arm64', 'x86_64']);
});

test('Release with XTR_BUILD=never (environment or ios/.xcode.env.local): stub, without Rust', () => {
  const r = phase(app(), { CONFIGURATION: 'Release', XTR_BUILD: 'never' });
  assert.equal(r.status, 0, r.output);
  assert.doesNotMatch(symbols(r.lib), /xtr_ema/);
  const p = app({ 'ios/.xcode.env.local': 'export XTR_BUILD=never\n' });
  const r2 = phase(p, { CONFIGURATION: 'Release' });
  assert.equal(r2.status, 0, r2.output);
  assert.match(r2.output, /XTR_BUILD=never/);
});

test('XTR_BUILD with an unknown value is an error', () => {
  const r = phase(app(), { XTR_BUILD: 'often' });
  assert.equal(r.status, 1);
  assert.match(r.output, /XTR_BUILD must be always, never or auto/);
});

test('Release without Node: an error that says how to set NODE_BINARY', () => {
  const r = phase(app(), { CONFIGURATION: 'Release' });
  assert.equal(r.status, 1);
  assert.match(r.output, /Node\.js was not found.*NODE_BINARY/);
});

/** HOME with ~/.cargo/bin/cargo (the real one), as rustup leaves it: the phase must find it there. */
function homeWithCargo(): string {
  const home = mkdtempSync(join(tmpdir(), 'xtr-home-'));
  const cargo = spawnSync('/bin/sh', ['-c', 'command -v cargo'], { encoding: 'utf8' }).stdout.trim();
  const rustc = spawnSync('/bin/sh', ['-c', 'command -v rustc'], { encoding: 'utf8' }).stdout.trim();
  mkdirSync(join(home, '.cargo/bin'), { recursive: true });
  for (const [n, real] of [['cargo', cargo], ['rustc', rustc]]) {
    // rustup looks for its toolchains in the real HOME.
    const rustup = process.env.RUSTUP_HOME ?? join(process.env.HOME ?? '', '.rustup');
    writeFileSync(join(home, '.cargo/bin', n), `#!/bin/sh\nRUSTUP_HOME="${rustup}" exec "${real}" "$@"\n`);
    chmodSync(join(home, '.cargo/bin', n), 0o755);
  }
  return home;
}
const hasCargo = spawnSync('/bin/sh', ['-c', 'command -v cargo'], { encoding: 'utf8' }).status === 0;

test('Release (SwiftPM: SRCROOT, no Pods): compiles the .xtr.ts files for the arm64 simulator with the cargo from ~/.cargo/bin', { skip: !hasCargo, timeout: 300_000 }, () => {
  const p = app();
  const r = phase(p, { CONFIGURATION: 'Release', NODE_BINARY: process.execPath, HOME: homeWithCargo(), PODS_ROOT: '', SRCROOT: join(p, 'ios') });
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /exports in global\.__xtr: ema/);
  assert.match(symbols(r.lib), /_xtr_registry/);
  assert.match(symbols(r.lib), /_xtr_ema/);
  assert.deepEqual(archs(r.lib), ['arm64']);
});

test('XTR_BUILD=always in Debug compiles; a subset error breaks the build with file:line:col', { skip: !hasCargo, timeout: 300_000 }, () => {
  const p = app();
  const home = homeWithCargo();
  const ok = phase(p, { XTR_BUILD: 'always', NODE_BINARY: process.execPath, HOME: home });
  assert.equal(ok.status, 0, ok.output);
  assert.match(symbols(ok.lib), /_xtr_ema/);
  writeFileSync(join(p, 'src/bad.xtr.ts'), 'export function f(x: f64): f64 {\n  const s = /x/;\n  return x;\n}\n');
  const bad = phase(p, { CONFIGURATION: 'Release', NODE_BINARY: process.execPath, HOME: home });
  assert.equal(bad.status, 1);
  assert.match(bad.output, /bad\.xtr\.ts:2:13: error: TSN008 /);
});
