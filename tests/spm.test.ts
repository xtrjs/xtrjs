// SwiftPM autolinking plugin (React Native ≥ 0.87, PREVIEW/UNSTABLE contract): adds to the app target
// the XTR build phase, which SwiftPM lacks (there is no script_phase).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const PKG = join(root, 'packages/xtrjs');
const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8'));
const require = createRequire(import.meta.url);

test('package.json declares the plugin in swiftpmConfig.autolinkingPlugin (CommonJS: RN loads it with require)', () => {
  const rel = pkg.swiftpmConfig?.autolinkingPlugin;
  assert.equal(rel, './spm/plugin.cjs');
  assert.ok(existsSync(join(PKG, rel)));
  assert.ok(pkg.files.includes('spm'));
});

test('the plugin returns a before-compile phase that runs xtr-build-phase.sh relative to $SRCROOT', () => {
  const plugin = require(join(PKG, 'spm/plugin.cjs'));
  assert.equal(typeof plugin, 'function');
  // appRoot is the ios/ folder (where build/generated/autolinking lives); projectRoot, the package.json one.
  const app = mkdtempSync(join(tmpdir(), 'xtr-spm-'));
  const r = plugin({ appRoot: `${app}/ios`, projectRoot: app, outputDir: `${app}/ios/build/generated/autolinking`, autolinking: {}, react: null });
  assert.deepEqual(Object.keys(r).sort(), ['generatedSources', 'scriptPhases']);
  assert.equal(r.scriptPhases.length, 1);
  const f = r.scriptPhases[0];
  // The rules of invokePlugins (react-native/scripts/spm/autolinking-plugins.js).
  assert.match(f.id, /^[@A-Za-z0-9_./-]+$/);
  assert.ok(f.name.length > 0 && !f.name.includes('\n'));
  assert.equal(f.position, 'beforeCompile');
  assert.equal(f.alwaysOutOfDate, true);
  const expected = join(PKG, 'ios/xtr-build-phase.sh');
  const m = /bash "\$SRCROOT\/([^"]+)"/.exec(f.script);
  assert.ok(m, f.script);
  assert.equal(resolve(`${app}/ios`, m[1]), expected);
});

test('the plugin compiles the installer into the app target (generatedSources: only .m/.mm, under ios/build)', () => {
  const plugin = require(join(PKG, 'spm/plugin.cjs'));
  const app = mkdtempSync(join(tmpdir(), 'xtr-spm-'));
  const { generatedSources } = plugin({ appRoot: `${app}/ios`, projectRoot: app, outputDir: `${app}/ios/build/generated/autolinking`, autolinking: {}, react: null });
  const names = generatedSources.map((s: { path: string }) => s.path.split('/').pop()).sort();
  assert.deepEqual(names, ['XtrInstaller.mm', 'XtrJsi.mm', 'XtrLink.m']);
  for (const s of generatedSources) {
    // Paths under appRoot: the Xcode project stores relative paths, not this machine's node_modules path.
    assert.ok(s.path.startsWith(`${app}/ios/build/xtr/`), s.path);
    assert.ok(existsSync(s.path), s.path);
  }
  // XtrJsi.mm is the C++ installer (RN only accepts .swift/.m/.mm) and compiles with its headers next to it.
  const jsi = readFileSync(`${app}/ios/build/xtr/XtrJsi.mm`, 'utf8');
  assert.match(jsi, /#include "xtr_jsi\.cpp"/);
  // and the C++ TurboModule that XtrInstaller.mm registers (the same as on Android).
  assert.match(jsi, /#include "XtrModule\.cpp"/);
  for (const h of ['xtr_jsi.cpp', 'xtr_jsi.h', 'xtr_abi.h', 'xtr_async.h', 'xtr_writeback.h', 'XtrModule.cpp', 'XtrModule.h']) assert.ok(existsSync(`${app}/ios/build/xtr/${h}`), h);
});

/** Runs the plugin in a fresh app folder; the folder it fills (ios/build/xtr). */
function generated(pluginPath = join(PKG, 'spm/plugin.cjs')): string {
  const plugin = require(pluginPath);
  const app = mkdtempSync(join(tmpdir(), 'xtr-spm-'));
  plugin({ appRoot: `${app}/ios`, projectRoot: app, outputDir: `${app}/ios/build/generated/autolinking`, autolinking: {}, react: null });
  return `${app}/ios/build/xtr`;
}

const CPP = join(PKG, 'cpp');

test('every C++ source of cpp/ is compiled by XtrJsi.mm, and every #include "…" of what is copied is copied too', () => {
  const dir = generated();
  const jsi = readFileSync(join(dir, 'XtrJsi.mm'), 'utf8');
  // The sources that CMake (Android) and the podspec compile: each one must be in the SwiftPM app as well.
  for (const f of readdirSync(CPP).filter((x) => x.endsWith('.cpp'))) assert.ok(jsi.includes(`#include "${f}"`), `XtrJsi.mm does not compile cpp/${f}`);
  const missing: string[] = [];
  for (const f of readdirSync(dir)) {
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/^\s*#\s*(?:include|import)\s+"([^"]+)"/gm)) {
      if (!existsSync(join(dir, m[1]))) missing.push(`${f} -> ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('XtrJsi.mm, as generated, compiles (syntax, Objective-C++, one translation unit) against the real React Native headers', { skip: !existsSync(join(root, 'examples/rn-bench/node_modules/react-native/ReactCommon')) }, () => {
  const dir = generated();
  const rn = join(root, 'examples/rn-bench/node_modules/react-native/ReactCommon');
  const incs = ['jsi', 'callinvoker', 'react/nativemodule/core', '.', 'runtimeexecutor'].map((d) => ['-I', join(rn, d)]).flat();
  // Only ios/build/xtr on the include path: what the app target gets.
  const r = spawnSync('xcrun', ['clang++', '-x', 'objective-c++', '-std=c++20', '-fsyntax-only', '-Wall', '-Werror', ...incs, join(dir, 'XtrJsi.mm')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
