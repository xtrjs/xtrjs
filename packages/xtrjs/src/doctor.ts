// `xtr doctor`: checks what the app needs and says how to fix each problem.
// Node (the terminal's and Xcode's), Rust (rustup, cargo and the iOS targets) and the app (init done,
// CocoaPods or SwiftPM with the XTR build phase, the ESLint plugin if the app uses ESLint). With android/: the SDK, the NDK React Native requires,
// cargo-ndk, the Rust targets for the reactNativeArchitectures ABIs, and Java.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ANDROID_TARGETS } from './compiler/android.ts';
import { APP_CONFIGS, appConfigHasPlugin, configEslint, eslintHasPlugin, EXPO_PLUGIN, isExpo, PLUGIN, PRELUDE, iosSystem } from './init.ts';

/** info: a note, not a check (marked with "-"). */
export type Check = { ok: boolean; name: string; detail: string; fix?: string; optional?: boolean; info?: boolean };

export type Environment = {
  /** Version of the Node running doctor (process.version). */
  nodeVersion: string;
  home: string;
  /** Environment variables (ANDROID_HOME, JAVA_HOME…); process.env by default. */
  vars?: Record<string, string | undefined>;
  /** Runs a command: null if it does not exist. */
  run: (cmd: string, args: string[], opts?: { cwd?: string }) => { status: number | null; stdout: string; stderr?: string } | null;
};

const realEnv: Environment = {
  nodeVersion: process.version,
  home: homedir(),
  vars: process.env,
  run: (cmd, args, opts) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8', cwd: opts?.cwd });
    if (r.error) return null;
    return { status: r.status, stdout: `${r.stdout ?? ''}`, stderr: `${r.stderr ?? ''}` };
  },
};

export const NODE_MIN = [22, 18] as const;
export const TARGETS_IOS = ['aarch64-apple-ios', 'aarch64-apple-ios-sim'];

function versionOk(v: string): boolean {
  const m = /^v?(\d+)\.(\d+)/.exec(v.trim());
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a > NODE_MIN[0] || (a === NODE_MIN[0] && b >= NODE_MIN[1]);
}

/** cargo on the PATH or in ~/.cargo/bin (where rustup puts it and where the Xcode phase looks for it). */
function lookup(env: Environment, cmd: string): string | null {
  const inPath = env.run('/bin/sh', ['-c', `command -v ${cmd}`]);
  if (inPath?.status === 0 && inPath.stdout.trim()) return inPath.stdout.trim();
  const local = join(process.env.CARGO_HOME ?? join(env.home, '.cargo'), 'bin', cmd);
  return existsSync(local) ? local : null;
}

/** React Native's default ABIs (those in the template's gradle.properties). */
export const ABIS_RN = ['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64'];
export const JAVA_MIN = 17;
/**
 * Minimum NDK: major version 28. React Native 0.89's prebuilt libraries (libfbjni.so,
 * libreactnative.so) are built with NDK 28 and use symbols from its libc++_shared.so (for example
 * __cxa_init_primary_exception); the app packages the libc++_shared.so of its own NDK, so with NDK 27 the
 * app crashes on launch. The React Native 0.89 template asks for 28.2.13676358; tested with 30.0.16248370.
 * docs/getting-started.md ("Requirements") and the README say the same.
 */
export const NDK_MIN_MAJOR = 28;

/** `key=value` pairs of a .properties file (no line continuations). */
function property(text: string | null, key: string): string | undefined {
  if (text === null) return undefined;
  const m = new RegExp(`^\\s*${key.replace(/\./g, '\\.')}\\s*[=:]\\s*(.*?)\\s*$`, 'm').exec(text);
  return m?.[1];
}

function android(project: string, env: Environment, installedOnes: Set<string> | null, cargo: string | null, expo: boolean): Check[] {
  const out: Check[] = [];
  const vars = env.vars ?? process.env;
  const readText = (f: string) => (existsSync(join(project, f)) ? readFileSync(join(project, f), 'utf8') : null);

  // The SDK: ANDROID_HOME (or ANDROID_SDK_ROOT) or, like Gradle, sdk.dir from android/local.properties.
  const local = property(readText('android/local.properties'), 'sdk.dir');
  const candidates: [string | undefined, string][] = [
    [vars.ANDROID_HOME, 'ANDROID_HOME'],
    [vars.ANDROID_SDK_ROOT, 'ANDROID_SDK_ROOT'],
    [local, 'android/local.properties'],
  ];
  const sdk = candidates.find(([d]) => d && existsSync(d));
  out.push(
    sdk
      ? { ok: true, name: 'Android SDK (ANDROID_HOME)', detail: `${sdk[0]} (${sdk[1]})` }
      : {
          ok: false,
          name: 'Android SDK (ANDROID_HOME)',
          detail: vars.ANDROID_HOME ? `${vars.ANDROID_HOME} does not exist` : 'ANDROID_HOME is not set',
          fix: 'install the Android SDK (Android Studio) and add to your shell profile: export ANDROID_HOME=$HOME/Library/Android/sdk',
        },
  );

  // The NDK: Gradle uses exactly the ndkVersion in android/build.gradle. Any NDK >= NDK_MIN_MAJOR works;
  // if the ndkVersion one is missing but another valid one is installed, setting that one as ndkVersion is enough.
  // Without ndkVersion in android/build.gradle (Expo: its Gradle plugin sets it), the one from React Native's
  // version catalog, which is what expo-root-project uses.
  // In Expo before prebuild (no android/), the one the config plugin will set if app.json provides it.
  const ownField = /ndkVersion\s*=?\s*["']([^"']+)["']/.exec(readText('android/build.gradle') ?? '')?.[1];
  const fromPlugin = ownField || !expo ? undefined : pluginNdk(readText('app.json'));
  const catalog = ownField || fromPlugin ? undefined : /^\s*ndkVersion\s*=\s*["']([^"']+)["']/m.exec(readText('node_modules/react-native/gradle/libs.versions.toml') ?? '')?.[1];
  const ndk = ownField ?? fromPlugin ?? catalog;
  const origin = ownField ? 'android/build.gradle' : fromPlugin ? 'the XTR config plugin in app.json' : expo ? "React Native's default, used by Expo" : "React Native's default";
  /** How to change the version: in Expo, android/ is regenerated, so it goes in the config plugin. */
  const setNdk = (v: string) =>
    expo
      ? `set it in the XTR config plugin in app.json, ["xtrjs", { "android": { "ndkVersion": "${v}" } }], then run npx expo prebuild`
      : `set ndkVersion = "${v}" in android/build.gradle`;
  if (sdk && ndk) {
    const dir = join(sdk[0]!, 'ndk');
    // Only a complete NDK counts (with source.properties): a partial install leaves the folder empty.
    const present = (existsSync(dir) ? readdirSync(dir) : []).filter((d) => !d.startsWith('.') && existsSync(join(dir, d, 'source.properties')));
    const greater = (v: string) => Number(v.split('.')[0]);
    const valid = present.filter((v) => greater(v) >= NDK_MIN_MAJOR).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const install = `Android Studio › Settings › Languages & Frameworks › Android SDK (SDK Manager) › SDK Tools › check "Show Package Details" › NDK (Side by side) ${NDK_MIN_MAJOR} or newer`;
    const list = present.length ? ` (installed: ${present.join(', ')})` : '';
    if (greater(ndk) < NDK_MIN_MAJOR) {
      out.push({
        ok: false,
        name: 'Android NDK',
        detail: `ndkVersion ${ndk} (${origin}) is older than NDK ${NDK_MIN_MAJOR}${list}: React Native's prebuilt libraries need NDK ${NDK_MIN_MAJOR} or newer`,
        fix: valid.length ? setNdk(valid[0]) : `${install}, then ${setNdk('<version>')}`,
      });
    } else if (present.includes(ndk)) {
      out.push({ ok: true, name: 'Android NDK', detail: `${ndk} (${origin})` });
    } else if (valid.length) {
      out.push({
        ok: false,
        name: 'Android NDK',
        detail: `${ndk} (${origin}) is not installed${list}`,
        fix: `${setNdk(valid[0])} (the installed NDK ${greater(valid[0])} works: XTR and React Native need NDK ${NDK_MIN_MAJOR} or newer)`,
      });
    } else {
      out.push({
        ok: false,
        name: 'Android NDK',
        detail: `${ndk} (${origin}) is not installed${list}; XTR and React Native need NDK ${NDK_MIN_MAJOR} or newer`,
        fix: `${install}, then ${setNdk('<installed version>')}`,
      });
    }
  }

  const ndkOk = cargo !== null && env.run(cargo, ['ndk', '--version'])?.status === 0;
  out.push(
    ndkOk
      ? { ok: true, name: 'cargo-ndk', detail: 'installed' }
      : { ok: false, name: 'cargo-ndk', detail: 'not found (Android release builds compile *.xtr.ts with it)', fix: 'cargo install cargo-ndk' },
  );

  if (installedOnes) {
    const archs = property(readText('android/gradle.properties'), 'reactNativeArchitectures');
    const abis = archs ? archs.split(',').map((a) => a.trim()).filter((a) => a in ANDROID_TARGETS) : ABIS_RN;
    const targets = abis.map((a) => ANDROID_TARGETS[a]);
    const missingOnes = targets.filter((t) => !installedOnes.has(t));
    out.push(
      missingOnes.length === 0
        ? { ok: true, name: 'Rust Android targets', detail: `${targets.join(', ')} (${archs ? 'reactNativeArchitectures' : 'all React Native ABIs'})` }
        : {
            ok: false,
            name: 'Rust Android targets',
            detail: `missing ${missingOnes.join(', ')} (for ${archs ? 'reactNativeArchitectures' : 'the ABIs React Native builds by default'}: ${abis.join(', ')})`,
            fix: `rustup target add ${missingOnes.join(' ')}`,
          },
    );
  }

  // Java: the one in JAVA_HOME (the one Gradle uses) or the one on the PATH. `java -version` writes to stderr.
  const java = vars.JAVA_HOME ? join(vars.JAVA_HOME, 'bin', 'java') : 'java';
  const r = env.run(java, ['-version']);
  const text = r ? `${r.stderr ?? ''}${r.stdout}` : '';
  const v = /version "([^"]+)"/.exec(text)?.[1];
  const greater = v ? Number(v.startsWith('1.') ? v.split('.')[1] : v.split(/[.+-]/)[0]) : NaN;
  out.push(
    v && greater >= JAVA_MIN
      ? { ok: true, name: 'Java (JDK)', detail: `${v} (${vars.JAVA_HOME ? 'JAVA_HOME' : 'PATH'})` }
      : {
          ok: false,
          name: 'Java (JDK)',
          detail: v ? `${v} (React Native's Gradle build needs JDK ${JAVA_MIN} or later)` : 'not found',
          fix: `install JDK ${JAVA_MIN} or later and set JAVA_HOME (Android Studio's bundled JDK works: export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home")`,
        },
  );
  return out;
}

/** `android.ndkVersion` from the `"xtrjs"` options in the app.json plugins (what prebuild will write). */
function pluginNdk(appJson: string | null): string | undefined {
  if (appJson === null) return undefined;
  try {
    const j = JSON.parse(appJson);
    const plugins: unknown = (j?.expo ?? j)?.plugins;
    if (!Array.isArray(plugins)) return undefined;
    const entry = plugins.find((p) => Array.isArray(p) && p[0] === EXPO_PLUGIN);
    const v: unknown = entry?.[1]?.android?.ndkVersion;
    return typeof v === 'string' && v ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Expo: the config plugin, Expo Go, and whether native folders already exist (prebuild). */
function checkExpo(project: string): Check[] {
  const out: Check[] = [];
  const dynamic = APP_CONFIGS.find((f) => existsSync(join(project, f)));
  const appJson = existsSync(join(project, 'app.json')) ? readFileSync(join(project, 'app.json'), 'utf8') : null;
  let has = false;
  let loc = 'app.json';
  if (dynamic) {
    loc = dynamic;
    has = appConfigHasPlugin(readFileSync(join(project, dynamic), 'utf8'));
  } else if (appJson !== null) {
    try {
      const j = JSON.parse(appJson);
      const plugins: unknown = (j?.expo ?? j)?.plugins;
      has = Array.isArray(plugins) && plugins.some((p) => p === EXPO_PLUGIN || (Array.isArray(p) && p[0] === EXPO_PLUGIN));
    } catch {
      has = false;
    }
  }
  out.push(
    has
      ? { ok: true, name: 'Expo config plugin', detail: `'${EXPO_PLUGIN}' is in the plugins of ${loc}` }
      : {
          ok: false,
          name: 'Expo config plugin',
          detail: `'${EXPO_PLUGIN}' is not in the plugins of ${loc}`,
          fix: dynamic ? `in ${dynamic}, add plugins: ['${EXPO_PLUGIN}'] to the config it returns, then run npx expo prebuild` : 'npx xtr init',
        },
  );
  out.push({
    ok: true,
    info: true,
    name: 'Expo Go',
    detail: 'cannot load native code: there every *.xtr.ts runs as JavaScript. Native code needs a development build (npx expo run:ios / run:android, or EAS Build)',
  });
  if (!existsSync(join(project, 'ios')) && !existsSync(join(project, 'android'))) {
    out.push({
      ok: true,
      info: true,
      name: 'Expo native folders',
      detail: 'ios/ and android/ are not generated yet: npx expo prebuild (or npx expo run:ios / run:android) creates them; run doctor again then to check them',
    });
  }
  return out;
}

export function doctor(opts: { project: string; env?: Environment }): Check[] {
  const env = opts.env ?? realEnv;
  const project = resolve(opts.project);
  const out: Check[] = [];
  const nodeMin = `${NODE_MIN[0]}.${NODE_MIN[1]}`;

  out.push(
    versionOk(env.nodeVersion)
      ? { ok: true, name: 'Node.js', detail: env.nodeVersion }
      : { ok: false, name: 'Node.js', detail: `${env.nodeVersion} (XTR needs ≥ ${nodeMin})`, fix: `install Node.js ${nodeMin} or later (for example with your version manager) and open a new terminal` },
  );

  // Xcode's Node: the one in ios/.xcode.env(.local), as React Native's phases and XTR's read it.
  const ios = join(project, 'ios');
  if (existsSync(join(ios, '.xcode.env')) || existsSync(join(ios, '.xcode.env.local'))) {
    const r = env.run('/bin/bash', ['-c', 'set +eu; [ -f .xcode.env ] && . ./.xcode.env; [ -f .xcode.env.local ] && . ./.xcode.env.local; "${NODE_BINARY:-node}" --version'], { cwd: ios });
    const v = r?.status === 0 ? r.stdout.trim() : '';
    out.push(
      v && versionOk(v)
        ? { ok: true, name: "Xcode's Node.js (ios/.xcode.env)", detail: v }
        : {
            ok: false,
            name: "Xcode's Node.js (ios/.xcode.env)",
            detail: v ? `${v} (needs ≥ ${nodeMin})` : 'not found',
            fix: 'echo "export NODE_BINARY=$(command -v node)" > ios/.xcode.env.local',
          },
    );
  }

  const rustup = lookup(env, 'rustup');
  const cargo = lookup(env, 'cargo');
  out.push(
    rustup ? { ok: true, name: 'rustup', detail: rustup } : { ok: false, name: 'rustup', detail: 'not found', fix: 'install Rust with rustup: https://rustup.rs, then open a new terminal and run npx xtr doctor again (it checks the Rust targets once rustup is there)' },
  );
  out.push(
    cargo
      ? { ok: true, name: 'cargo', detail: cargo }
      : {
          ok: false,
          name: 'cargo',
          detail: 'not found (Release builds compile *.xtr.ts with it; Debug builds do not need it)',
          fix: 'install Rust with rustup: https://rustup.rs (Xcode looks for cargo in ~/.cargo/bin)',
        },
  );
  let installedOnes: Set<string> | null = null;
  if (rustup) {
    const r = env.run(rustup, ['target', 'list', '--installed']);
    installedOnes = new Set((r?.stdout ?? '').split('\n').map((l) => l.trim()).filter(Boolean));
    const missingOnes = TARGETS_IOS.filter((t) => !installedOnes!.has(t));
    out.push(
      missingOnes.length === 0
        ? { ok: true, name: 'Rust iOS targets', detail: TARGETS_IOS.join(', ') }
        : { ok: false, name: 'Rust iOS targets', detail: `missing ${missingOnes.join(', ')}`, fix: `rustup target add ${missingOnes.join(' ')}` },
    );
    out.push(
      installedOnes.has('x86_64-apple-ios')
        ? { ok: true, name: 'Rust target for Intel simulators', detail: 'x86_64-apple-ios', optional: true }
        : {
            ok: true,
            optional: true,
            name: 'Rust target for Intel simulators',
            detail: 'x86_64-apple-ios not installed: the x86_64 simulator slice of Release builds runs JavaScript (optional: rustup target add x86_64-apple-ios)',
          },
    );
  }

  // The app.
  const readText = (f: string) => (existsSync(join(project, f)) ? readFileSync(join(project, f), 'utf8') : null);
  const babel = readText('babel.config.js');
  out.push(
    babel && babel.includes(PLUGIN)
      ? { ok: true, name: 'babel.config.js', detail: `uses ${PLUGIN}` }
      : { ok: false, name: 'babel.config.js', detail: babel === null ? 'not found' : `${PLUGIN} is not in its plugins`, fix: 'npx xtr init' },
  );
  const tsconfig = readText('tsconfig.json');
  if (tsconfig !== null) {
    out.push(
      tsconfig.includes(PRELUDE)
        ? { ok: true, name: 'tsconfig.json', detail: 'includes the prelude (i32, f64)' }
        : { ok: false, name: 'tsconfig.json', detail: `"${PRELUDE}" is not in "files"`, fix: 'npx xtr init' },
    );
  }

  // ESLint: only if the app has a config (without ESLint there is nothing to check).
  const eslint = configEslint(project);
  if (eslint !== null) {
    out.push(
      eslintHasPlugin(readText(eslint) ?? '')
        ? { ok: true, name: 'ESLint', detail: `${eslint} uses the XTR plugin (compiler errors while you type)` }
        : {
            ok: false,
            name: 'ESLint',
            detail: `${eslint} does not use the XTR plugin: errors in *.xtr.ts files show up only when building`,
            fix: 'npx xtr init',
          },
    );
  }

  const expo = isExpo(project);
  if (expo) out.push(...checkExpo(project));

  const system = iosSystem(project);
  if (system === 'cocoapods') {
    const lock = readText('ios/Podfile.lock');
    out.push(
      lock && /^\s*- Xtr \(/m.test(lock)
        ? { ok: true, name: 'iOS: CocoaPods', detail: 'the Xtr pod is installed (autolinked)' }
        : { ok: false, name: 'iOS: CocoaPods', detail: 'the Xtr pod is not installed yet', fix: expo ? 'npx expo prebuild (it runs pod install)' : 'cd ios && pod install (or bundle exec pod install)' },
    );
  } else if (system === 'spm') {
    const pbx = readdirSync(ios).filter((d) => d.endsWith('.xcodeproj')).map((d) => readText(join('ios', d, 'project.pbxproj')) ?? '');
    const phase = pbx.some((t) => t.includes('xtr-build-phase.sh'));
    out.push(
      phase
        ? { ok: true, name: 'iOS: Swift Package Manager (preview)', detail: 'the XTR build phase is in the app target' }
        : { ok: false, name: 'iOS: Swift Package Manager (preview)', detail: 'the XTR build phase is not in the Xcode project', fix: 'npx react-native spm update' },
    );
  } else if (!expo) {
    out.push({ ok: true, optional: true, name: 'iOS', detail: 'no ios/ folder with a Podfile or SwiftPM setup: nothing to check' });
  }

  const vars = env.vars ?? process.env;
  const hasAndroid = existsSync(join(project, 'android', 'build.gradle')) || existsSync(join(project, 'android', 'settings.gradle'));
  // Expo before prebuild: with an Android SDK in sight, the Android side is checked already (a missing NDK
  // is fixed in app.json, so a single prebuild is enough). Without an SDK it may be an iOS-only app: nothing.
  const sdkAndroid = [vars.ANDROID_HOME, vars.ANDROID_SDK_ROOT].some((d) => d && existsSync(d));
  if (hasAndroid || (expo && !existsSync(join(project, 'android')) && sdkAndroid)) {
    out.push(...android(project, env, installedOnes, cargo, expo));
  }
  return out;
}

export function report(checks: Check[]): string {
  const lines = checks.map((c) => {
    const mark = c.ok ? (c.info || (c.optional && /not installed/.test(c.detail)) ? '-' : '✓') : '✗';
    return `${mark} ${c.name}: ${c.detail}${c.fix ? `\n    fix: ${c.fix}` : ''}`;
  });
  const bad = checks.filter((c) => !c.ok).length;
  lines.push(bad === 0 ? '\nEverything is ready.' : `\n${bad} ${bad === 1 ? 'problem' : 'problems'} found.`);
  return lines.join('\n');
}
