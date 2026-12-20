// `xtr doctor` with a simulated environment: each problem comes with its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { doctor, report, NDK_MIN_MAJOR, type Environment } from '../packages/xtrjs/src/doctor.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'packages/xtrjs/src/cli.ts');

function app(fileMap: Record<string, string>): string {
  const p = mkdtempSync(join(tmpdir(), 'xtr-doctor-'));
  for (const [f, t] of Object.entries({ 'package.json': '{}', ...fileMap })) {
    mkdirSync(dirname(join(p, f)), { recursive: true });
    writeFileSync(join(p, f), t);
  }
  return p;
}

const LIST = {
  'babel.config.js': "module.exports = { plugins: ['xtrjs/babel'] };",
  'tsconfig.json': '{ "files": ["node_modules/xtrjs/types/prelude.d.ts"] }',
};

/** Fake environment: which commands exist and what they answer. */
function environment(o: {
  node?: string;
  xcodeNode?: string;
  rustup?: boolean;
  cargo?: boolean;
  targets?: string[];
  cargoNdk?: boolean;
  /** What `java -version` prints (on stderr); null: no java. */
  java?: string | null;
  vars?: Record<string, string | undefined>;
}): Environment {
  return {
    nodeVersion: o.node ?? 'v26.13.1',
    home: mkdtempSync(join(tmpdir(), 'xtr-home-')),
    vars: o.vars ?? {},
    run: (cmd, args) => {
      if (cmd.endsWith('cargo') && args[0] === 'ndk') return o.cargoNdk === false ? { status: 101, stdout: '' } : { status: 0, stdout: 'cargo-ndk 4.1.2\n' };
      if (cmd.endsWith('java')) {
        if (o.java === null) return null;
        return { status: 0, stdout: '', stderr: o.java ?? 'openjdk version "21.0.10" 2026-01-20\nOpenJDK Runtime Environment\n' };
      }
      if (cmd === '/bin/sh') {
        const owner = args[1].split(' ').at(-1)!;
        const present = owner === 'rustup' ? o.rustup !== false : owner === 'cargo' ? o.cargo !== false : true;
        return present ? { status: 0, stdout: `/fake/bin/${owner}\n` } : { status: 1, stdout: '' };
      }
      if (cmd === '/bin/bash') return o.xcodeNode ? { status: 0, stdout: `${o.xcodeNode}\n` } : { status: 127, stdout: '' };
      if (cmd.endsWith('rustup')) return { status: 0, stdout: (o.targets ?? ['aarch64-apple-ios', 'aarch64-apple-ios-sim', 'aarch64-apple-darwin']).join('\n') + '\n' };
      return null;
    },
  };
}

const byName = (cs: ReturnType<typeof doctor>) => Object.fromEntries(cs.map((c) => [c.name, c]));

test('doctor: all ready in a CocoaPods app with the pod installed', () => {
  const p = app({ ...LIST, 'ios/Podfile': '', 'ios/.xcode.env': 'export NODE_BINARY=node', 'ios/Podfile.lock': 'PODS:\n  - Xtr (0.1.0):\n    - React-Core\n' });
  const cs = doctor({ project: p, env: environment({ xcodeNode: 'v26.13.1' }) });
  assert.ok(cs.every((c) => c.ok), report(cs));
  assert.match(byName(cs)['iOS: CocoaPods'].detail, /installed/);
  assert.match(report(cs), /Everything is ready/);
});

test('doctor: old Node, no Rust and no init, each with its fix', () => {
  const p = app({ 'babel.config.js': 'module.exports = {};', 'tsconfig.json': '{}', 'ios/Podfile': '' });
  const cs = byName(doctor({ project: p, env: environment({ node: 'v22.12.0', rustup: false, cargo: false }) }));
  assert.equal(cs['Node.js'].ok, false);
  assert.match(cs['Node.js'].fix!, /22\.18/);
  assert.equal(cs.rustup.ok, false);
  assert.match(cs.rustup.fix!, /rustup\.rs/);
  // Targets are only checked with rustup: the fix says there is a second pass.
  assert.equal(cs['Rust iOS targets'], undefined);
  assert.match(cs.rustup.fix!, /run npx xtr doctor again.*Rust targets/);
  assert.equal(cs.cargo.ok, false);
  assert.equal(cs['babel.config.js'].fix, 'npx xtr init');
  assert.equal(cs['tsconfig.json'].fix, 'npx xtr init');
  assert.equal(cs['iOS: CocoaPods'].ok, false);
  assert.match(cs['iOS: CocoaPods'].fix!, /pod install/);
});

test('doctor: missing iOS targets → rustup target add with the missing ones; x86_64 is optional', () => {
  const cs = byName(doctor({ project: app(LIST), env: environment({ targets: ['aarch64-apple-ios'] }) }));
  assert.equal(cs['Rust iOS targets'].ok, false);
  assert.equal(cs['Rust iOS targets'].fix, 'rustup target add aarch64-apple-ios-sim');
  assert.equal(cs['Rust target for Intel simulators'].ok, true);
  assert.match(cs['Rust target for Intel simulators'].detail, /rustup target add x86_64-apple-ios/);
});

test('doctor: Xcode Node (ios/.xcode.env) old or missing', () => {
  const p = app({ ...LIST, 'ios/.xcode.env': 'export NODE_BINARY=node' });
  const wrong = byName(doctor({ project: p, env: environment({ xcodeNode: 'v20.1.0' }) }))["Xcode's Node.js (ios/.xcode.env)"];
  assert.equal(wrong.ok, false);
  assert.match(wrong.fix!, /\.xcode\.env\.local/);
});

test('doctor: SwiftPM app without the XTR phase → npx react-native spm update; with it, fine', () => {
  const p = app({ ...LIST, 'ios/ReactNativeSPM/ReactNativeSPM.xcconfig': '', 'ios/App.xcodeproj/project.pbxproj': '// nothing' });
  const spmCheck = byName(doctor({ project: p, env: environment({}) }))['iOS: Swift Package Manager (preview)'];
  assert.equal(spmCheck.ok, false);
  assert.equal(spmCheck.fix, 'npx react-native spm update');
  writeFileSync(join(p, 'ios/App.xcodeproj/project.pbxproj'), 'shellScript = "bash ../node_modules/xtrjs/ios/xtr-build-phase.sh";');
  assert.equal(byName(doctor({ project: p, env: environment({}) }))['iOS: Swift Package Manager (preview)'].ok, true);
});

test('cli doctor: exit code 1 when there are problems, and the «fix:» lines', () => {
  const p = app({ 'babel.config.js': 'module.exports = {};' });
  const r = spawnSync('node', [cli, 'doctor', '--project', p], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /✗ babel\.config\.js/);
  assert.match(r.stdout, /fix: npx xtr init/);
});

// ---- Android ----

const NDK = '28.2.13676358';
/** A fake Android SDK with the NDK of that version. */
function sdk(ndks: string[] = [NDK]): string {
  const d = mkdtempSync(join(tmpdir(), 'xtr-sdk-'));
  for (const v of ndks) {
    mkdirSync(join(d, 'ndk', v), { recursive: true });
    writeFileSync(join(d, 'ndk', v, 'source.properties'), `Pkg.Revision = ${v}\n`);
  }
  return d;
}
const ANDROID = {
  ...LIST,
  'android/build.gradle': `buildscript {\n    ext {\n        minSdkVersion = 24\n        ndkVersion = "${NDK}"\n    }\n}\n`,
  'android/gradle.properties': 'newArchEnabled=true\nreactNativeArchitectures=arm64-v8a,x86_64\n',
};
const TARGETS_ANDROID = ['aarch64-apple-ios', 'aarch64-apple-ios-sim', 'aarch64-linux-android', 'x86_64-linux-android'];

test('doctor Android: all ready (SDK, the NDK React Native asks for, cargo-ndk, targets for the ABIs, Java)', () => {
  const cs = doctor({ project: app(ANDROID), env: environment({ targets: TARGETS_ANDROID, vars: { ANDROID_HOME: sdk(), JAVA_HOME: undefined } }) });
  const n = byName(cs);
  for (const k of ['Android SDK (ANDROID_HOME)', 'Android NDK', 'cargo-ndk', 'Rust Android targets', 'Java (JDK)']) assert.equal(n[k]?.ok, true, `${k}: ${report(cs)}`);
  assert.match(n['Android NDK'].detail, new RegExp(NDK.replace(/\./g, '\\.')));
  assert.match(n['Rust Android targets'].detail, /aarch64-linux-android, x86_64-linux-android/);
  assert.match(n['Java (JDK)'].detail, /21\.0\.10/);
  assert.match(report(cs), /Everything is ready/);
});

test('doctor Android: each problem with its fix', () => {
  const p = app({ ...ANDROID, 'android/gradle.properties': 'newArchEnabled=true\n' });
  const noSdk = byName(doctor({ project: p, env: environment({ cargoNdk: false, java: null, vars: {} }) }));
  assert.equal(noSdk['Android SDK (ANDROID_HOME)'].ok, false);
  assert.match(noSdk['Android SDK (ANDROID_HOME)'].fix!, /export ANDROID_HOME=/);
  assert.equal(noSdk['cargo-ndk'].ok, false);
  assert.equal(noSdk['cargo-ndk'].fix, 'cargo install cargo-ndk');
  // Without reactNativeArchitectures: React Native's four ABIs.
  assert.equal(noSdk['Rust Android targets'].ok, false);
  assert.equal(noSdk['Rust Android targets'].fix, 'rustup target add armv7-linux-androideabi aarch64-linux-android i686-linux-android x86_64-linux-android');
  assert.equal(noSdk['Java (JDK)'].ok, false);
  assert.match(noSdk['Java (JDK)'].fix!, /JDK 17/);

  const otherNdk = byName(doctor({ project: p, env: environment({ java: 'java version "11.0.2"', vars: { ANDROID_HOME: sdk(['27.1.12297006']) } }) }));
  assert.equal(otherNdk['Android SDK (ANDROID_HOME)'].ok, true);
  assert.equal(otherNdk['Android NDK'].ok, false);
  assert.match(otherNdk['Android NDK'].detail, /28\.2\.13676358 .*not installed.*27\.1\.12297006/);
  assert.match(otherNdk['Android NDK'].detail, /NDK 28 or newer/);
  assert.match(otherNdk['Android NDK'].fix!, /SDK Manager.*Show Package Details.*NDK \(Side by side\)/);
  assert.equal(otherNdk['Java (JDK)'].ok, false);
  assert.match(otherNdk['Java (JDK)'].detail, /11\.0\.2/);
});

test('doctor Android: the SDK from android/local.properties (sdk.dir) and the java from JAVA_HOME', () => {
  const dir = sdk();
  const java = mkdtempSync(join(tmpdir(), 'xtr-jdk-'));
  const calls: string[] = [];
  const env = environment({ targets: TARGETS_ANDROID, vars: { JAVA_HOME: java } });
  const run = env.run;
  env.run = (cmd, args, o) => (calls.push(cmd), run(cmd, args, o));
  const cs = byName(doctor({ project: app({ ...ANDROID, 'android/local.properties': `sdk.dir=${dir}\n` }), env }));
  assert.equal(cs['Android SDK (ANDROID_HOME)'].ok, true);
  assert.match(cs['Android SDK (ANDROID_HOME)'].detail, /local\.properties/);
  assert.equal(cs['Android NDK'].ok, true);
  assert.ok(calls.includes(join(java, 'bin/java')), calls.join(' '));
});

test('doctor Android: a newer NDK (major ≥ 28) works if ndkVersion names it; otherwise, asks to change ndkVersion', () => {
  assert.equal(NDK_MIN_MAJOR, 28);
  // The 28.2 the template asks for is missing (half-installed folder, no source.properties); 30 is there.
  const dir = sdk(['30.0.16248370']);
  mkdirSync(join(dir, 'ndk', NDK, '.installer'), { recursive: true });
  const env = environment({ targets: TARGETS_ANDROID, vars: { ANDROID_HOME: dir } });
  const notEqual = byName(doctor({ project: app(ANDROID), env }))['Android NDK'];
  assert.equal(notEqual.ok, false, 'Gradle uses exactly ndkVersion: without changing it, the build does not find the NDK');
  assert.match(notEqual.detail, /28\.2\.13676358 .*not installed.*30\.0\.16248370/);
  assert.equal(notEqual.fix, 'set ndkVersion = "30.0.16248370" in android/build.gradle (the installed NDK 30 works: XTR and React Native need NDK 28 or newer)');

  const equal = byName(
    doctor({ project: app({ ...ANDROID, 'android/build.gradle': 'buildscript { ext { ndkVersion = "30.0.16248370" } }\n' }), env }),
  )['Android NDK'];
  assert.equal(equal.ok, true, equal.detail);
  assert.match(equal.detail, /30\.0\.16248370/);
});

test('doctor Android: ndkVersion below the minimum (27) does not work even if installed', () => {
  const env = environment({ targets: TARGETS_ANDROID, vars: { ANDROID_HOME: sdk(['27.1.12297006']) } });
  const c = byName(doctor({ project: app({ ...ANDROID, 'android/build.gradle': 'ndkVersion = "27.1.12297006"\n' }), env }))['Android NDK'];
  assert.equal(c.ok, false);
  assert.match(c.detail, /27\.1\.12297006 .*older than NDK 28/);
  assert.match(c.fix!, /NDK \(Side by side\)/);
});

test('doctor: without an android/ folder it checks nothing for Android', () => {
  const cs = byName(doctor({ project: app(LIST), env: environment({ vars: {} }) }));
  for (const k of ['Android SDK (ANDROID_HOME)', 'Android NDK', 'cargo-ndk', 'Rust Android targets', 'Java (JDK)']) assert.equal(cs[k], undefined, k);
});
