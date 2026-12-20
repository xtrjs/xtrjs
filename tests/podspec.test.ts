// The Xtr pod (podspec at the package root, for autolinking): fixed sources, a build phase before
// compiling and no vendored_frameworks. `pod ipc spec` is also what SwiftPM autolinking uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const PKG = join(root, 'packages/xtrjs');
const hasPod = spawnSync('pod', ['--version'], { encoding: 'utf8' }).status === 0;

test('pod ipc spec evaluates the podspec without the React Native scripts (like SwiftPM autolinking)', { skip: !hasPod, timeout: 120_000 }, () => {
  const r = spawnSync('pod', ['ipc', 'spec', join(PKG, 'Xtr.podspec')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const spec = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
  assert.equal(spec.name, 'Xtr');
  assert.equal(spec.version, JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')).version);
  assert.deepEqual(spec.platforms, { ios: '15.1' });
  assert.ok('React-Core' in spec.dependencies);
  assert.equal(spec.vendored_frameworks, undefined, 'nothing prebuilt: the build phase writes the lib');
  const phase = spec.script_phases;
  assert.equal(phase.execution_position, 'before_compile');
  assert.match(phase.script, /\$\{PODS_TARGET_SRCROOT\}\/ios\/xtr-build-phase\.sh/);
  assert.equal(spec.pod_target_xcconfig.HEADER_SEARCH_PATHS, undefined);
  assert.equal(spec.pod_target_xcconfig.ENABLE_USER_SCRIPT_SANDBOXING, 'NO');
});

test('the pod sources are the fixed ones in ios/ and do not include the stub (it would shadow the app xtr_registry)', () => {
  // The C++ installer and the ABI are shared with Android (cpp/); what is specific to iOS lives in ios/.
  // The C++ TurboModule (cpp/XtrModule.*) too: iOS registers it like Android (a single installation path).
  const sources = globSync(['ios/*.{h,m,mm,cpp}', 'cpp/*.{h,cpp}'], { cwd: PKG }).sort();
  assert.deepEqual(sources, ['cpp/XtrModule.cpp', 'cpp/XtrModule.h', 'cpp/xtr_abi.h', 'cpp/xtr_async.h', 'cpp/xtr_files.cpp', 'cpp/xtr_files.h', 'cpp/xtr_files_jsi.cpp', 'cpp/xtr_files_jsi.h', 'cpp/xtr_jsi.cpp', 'cpp/xtr_jsi.h', 'cpp/xtr_writeback.h', 'ios/XtrInstaller.mm', 'ios/XtrLink.m']);
  const podspec = readFileSync(join(PKG, 'Xtr.podspec'), 'utf8');
  assert.match(podspec, /s\.source_files\s*=\s*'ios\/\*\.\{h,m,mm\}', 'cpp\/\*\.\{h,cpp\}'/);
  assert.ok(JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')).files.includes('cpp'));
  assert.ok(JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')).files.includes('Xtr.podspec'));
});
