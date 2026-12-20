// Expo: `xtr init` and `xtr doctor` in an Expo app (SDK 59 blank-typescript template) and the config
// plugin (app.plugin.js), with a fake `expo/config-plugins` that only records the mods.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { editAppJson, editBabel, editTsconfig, isExpo, init, PRELUDE } from '../packages/xtrjs/src/init.ts';
import { doctor, report, type Environment } from '../packages/xtrjs/src/doctor.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const PKG = join(root, 'packages/xtrjs');
const cli = join(PKG, 'src/cli.ts');
const require = createRequire(import.meta.url);
const plugin = require(join(PKG, 'src/expo/plugin.cjs'));

// The files of `npx create-expo-app --template blank-typescript@sdk-59` (no babel.config.js, ios/ or android/).
const EXPO = {
  'package.json': '{\n  "name": "expoapp",\n  "main": "index.ts",\n  "dependencies": {\n    "expo": "~59.0.0",\n    "react-native": "0.89.0"\n  }\n}\n',
  'app.json': '{\n  "expo": {\n    "name": "ExpoApp",\n    "slug": "ExpoApp",\n    "ios": {\n      "supportsTablet": true\n    }\n  }\n}\n',
  'tsconfig.json': '{\n  "extends": "expo/tsconfig.base",\n  "compilerOptions": {\n    "strict": true\n  }\n}\n',
  '.gitignore': '# dependencies\nnode_modules/\n\n# generated native folders\n/ios\n/android\n',
  'App.tsx': 'export default function App() { return null; }\n',
  // expo/tsconfig.base.json from SDK 59: no "include".
  'node_modules/expo/package.json': '{ "name": "expo", "version": "59.0.0" }',
  'node_modules/expo/tsconfig.base.json': '{\n  "compilerOptions": { "strict": false, "jsx": "react-jsx" },\n  "exclude": ["${configDir}/node_modules", "${configDir}/ios", "${configDir}/android"]\n}\n',
};

function app(fileMap: Record<string, string>): string {
  const p = mkdtempSync(join(tmpdir(), 'xtr-expo-'));
  for (const [f, t] of Object.entries(fileMap)) {
    mkdirSync(dirname(join(p, f)), { recursive: true });
    writeFileSync(join(p, f), t);
  }
  return p;
}

const babelOf = (text: string, env = 'development') => {
  const module = { exports: {} as unknown };
  vm.runInNewContext(text, { module });
  const e = module.exports as ((api: unknown) => unknown) | object;
  const r = typeof e === 'function' ? e({ cache: () => {}, env: () => env }) : e;
  return JSON.parse(JSON.stringify(r)) as { presets?: unknown[]; plugins?: unknown[] };
};

/** The files tsc compiles with that tsconfig.json (with its extends resolved from the app). */
function tscFiles(p: string): string[] {
  const cfg = ts.readConfigFile(join(p, 'tsconfig.json'), ts.sys.readFile).config;
  const r = ts.parseJsonConfigFileContent(cfg, ts.sys, p, undefined, join(p, 'tsconfig.json'));
  return r.fileNames.map((f) => f.slice(p.length + 1)).sort();
}

const noNetwork = () => ({ status: 0, output: '' });

// ---- init ----

test('isExpo: expo in dependencies or devDependencies', () => {
  assert.equal(isExpo(app(EXPO)), true);
  assert.equal(isExpo(app({ 'package.json': '{"devDependencies":{"expo":"*"}}' })), true);
  assert.equal(isExpo(app({ 'package.json': '{"dependencies":{"react-native":"0.89.0"}}' })), false);
});

test('init in Expo: creates babel.config.js with babel-preset-expo, installs the preset, adds the prelude without losing App.tsx and "xtrjs" to the app.json plugins', () => {
  const p = app(EXPO);
  const before = tscFiles(p);
  assert.ok(before.includes('App.tsx'));
  const calls: string[][] = [];
  const changes = init({ project: p, run: (cmd, args) => (calls.push([cmd, ...args]), { status: 0, output: '' }) });
  assert.deepEqual(changes.map((c) => [c.file, c.status]), [
    ['babel.config.js', 'created'],
    ['babel-preset-expo', 'ran'],
    ['.gitignore', 'updated'],
    ['tsconfig.json', 'updated'],
    ['app.json', 'updated'],
  ]);
  // The one from `npx expo customize babel.config.js`, plus the plugin; Expo installs it as an app dependency.
  assert.deepEqual(babelOf(readFileSync(join(p, 'babel.config.js'), 'utf8')), { presets: ['babel-preset-expo'], plugins: ['xtrjs/babel'] });
  assert.deepEqual(calls, [['npx', 'expo', 'install', 'babel-preset-expo']]);
  // expo/tsconfig.base has no "include": with only "files", tsc would stop seeing App.tsx.
  const tsc = ts.parseConfigFileTextToJson('tsconfig.json', readFileSync(join(p, 'tsconfig.json'), 'utf8')).config;
  assert.deepEqual(tsc.files, [PRELUDE]);
  assert.deepEqual(tsc.include, ['**/*']);
  assert.equal(tsc.extends, 'expo/tsconfig.base');
  const after = tscFiles(p);
  for (const f of before) assert.ok(after.includes(f), `${f} is still in the tsc program: ${after}`);
  assert.ok(after.includes(PRELUDE));
  const appJson = JSON.parse(readFileSync(join(p, 'app.json'), 'utf8'));
  assert.deepEqual(appJson.expo.plugins, ['xtrjs']);
  assert.equal(appJson.expo.ios.supportsTablet, true);
  assert.match(readFileSync(join(p, 'app.json'), 'utf8'), /^\{\n {2}"expo": \{\n {4}"name"/, 'keeps the 2-space indentation');
});

test('init in Expo is idempotent; --dry-run neither writes nor installs', () => {
  const p = app(EXPO);
  const calls: string[][] = [];
  const run = (cmd: string, args: string[]) => (calls.push([cmd, ...args]), { status: 0, output: '' });
  const dry = init({ project: p, dryRun: true, run });
  assert.deepEqual(dry.map((c) => c.status), ['created', 'skipped', 'updated', 'updated', 'updated']);
  assert.match(dry[1].detail, /npx expo install babel-preset-expo/);
  assert.deepEqual(calls, []);
  assert.equal(readFileSync(join(p, 'app.json'), 'utf8'), EXPO['app.json']);
  init({ project: p, run });
  // Already installed (resolvable from the app): not installed again.
  mkdirSync(join(p, 'node_modules/babel-preset-expo'), { recursive: true });
  writeFileSync(join(p, 'node_modules/babel-preset-expo/package.json'), '{"name":"babel-preset-expo","main":"index.js"}');
  writeFileSync(join(p, 'node_modules/babel-preset-expo/index.js'), 'module.exports = () => ({});');
  const another = init({ project: p, run });
  assert.ok(another.every((c) => c.status === 'unchanged'), JSON.stringify(another));
  assert.equal(calls.length, 1);
});

test('init in Expo with pnpm: a babel-preset-expo visible only through NODE_PATH does not count as installed', () => {
  // pnpm: the preset lives in node_modules/.pnpm/node_modules (not the app's), and pnpm's .bin shims (`npx xtr init`)
  // put that folder in NODE_PATH. Babel, inside the Xcode or Gradle build phase, would not find it.
  const p = app(EXPO);
  const hidden = join(p, 'node_modules/.pnpm/node_modules');
  mkdirSync(join(hidden, 'babel-preset-expo'), { recursive: true });
  writeFileSync(join(hidden, 'babel-preset-expo/package.json'), '{"name":"babel-preset-expo","main":"index.js"}');
  writeFileSync(join(hidden, 'babel-preset-expo/index.js'), 'module.exports = () => ({});');
  const script = `import { init } from ${JSON.stringify(join(PKG, 'src/init.ts'))};
const calls = [];
const r = init({ project: ${JSON.stringify(p)}, run: (cmd, args) => (calls.push([cmd, ...args]), { status: 0, output: '' }) });
console.log(JSON.stringify({ preset: r.find((c) => c.file === 'babel-preset-expo'), calls }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, NODE_PATH: hidden } });
  assert.equal(r.status, 0, r.stderr);
  const { preset, calls } = JSON.parse(r.stdout.trim().split('\n').pop()!);
  assert.equal(preset.status, 'ran');
  assert.deepEqual(calls, [['npx', 'expo', 'install', 'babel-preset-expo']]);
});

test('init in Expo: if `npx expo install` fails it is left as a manual step', () => {
  const p = app(EXPO);
  const c = init({ project: p, run: () => ({ status: 1, output: 'network error' }) }).find((x) => x.file === 'babel-preset-expo')!;
  assert.equal(c.status, 'manual');
  assert.match(c.detail, /npx expo install babel-preset-expo/);
});

test('editBabel: Expo\'s function form (`npx expo customize babel.config.js`)', () => {
  const expo = "module.exports = function (api) {\n  api.cache(true);\n  return {\n    presets: ['babel-preset-expo'],\n  };\n};\n";
  assert.deepEqual(babelOf(editBabel(expo)!), { presets: ['babel-preset-expo'], plugins: ['xtrjs/babel'] });
  const arrow = "module.exports = (api) => {\n  api.cache(true);\n  return {\n    presets: ['babel-preset-expo']\n  };\n};\n";
  assert.deepEqual(babelOf(editBabel(arrow)!), { presets: ['babel-preset-expo'], plugins: ['xtrjs/babel'] });
  const withPlugins = "module.exports = function (api) {\n  api.cache(true);\n  return {\n    presets: ['babel-preset-expo'],\n    plugins: ['react-native-worklets/plugin'],\n  };\n};\n";
  assert.deepEqual(babelOf(editBabel(withPlugins)!).plugins, ['xtrjs/babel', 'react-native-worklets/plugin']);
});

test('editTsconfig: without an inherited "include" adds "include": ["**/*"] (what tsc used without "files")', () => {
  const r = ts.parseConfigFileTextToJson('tsconfig.json', editTsconfig('{\n  "extends": "x"\n}\n', { inheritsInclude: false })!).config;
  assert.deepEqual(r, { extends: 'x', files: [PRELUDE], include: ['**/*'] });
  const parsed = ts.parseConfigFileTextToJson('tsconfig.json', editTsconfig('{\n  "extends": "x"\n}\n', { inheritsInclude: true })!).config;
  assert.deepEqual(parsed, { extends: 'x', files: [PRELUDE] });
  // With its own "include", nothing to add.
  const ownField = ts.parseConfigFileTextToJson('tsconfig.json', editTsconfig('{ "include": ["src"] }', { inheritsInclude: false })!).config;
  assert.deepEqual(ownField, { files: [PRELUDE], include: ['src'] });
});

test('editAppJson: expo plugins (new, existing, already with xtr with options) and app.json without an "expo" key', () => {
  const updated = JSON.parse(editAppJson('{\n  "expo": { "name": "A" }\n}\n')!);
  assert.deepEqual(updated.expo.plugins, ['xtrjs']);
  const existing = JSON.parse(editAppJson('{ "expo": { "plugins": ["expo-router", ["expo-font", {}]] } }')!);
  assert.deepEqual(existing.expo.plugins, ['expo-router', ['expo-font', {}], 'xtrjs']);
  const withOptions = '{ "expo": { "plugins": [["xtrjs", { "build": "always" }]] } }';
  assert.equal(editAppJson(withOptions), withOptions);
  assert.deepEqual(JSON.parse(editAppJson('{ "name": "A" }')!).plugins, ['xtrjs']);
  assert.equal(editAppJson('{ not json'), null);
});

test('init in Expo with app.config.ts: leaves it alone and says what to add', () => {
  const text = "export default { name: 'A', slug: 'a' };\n";
  const p = app({ ...EXPO, 'app.config.ts': text });
  const c = init({ project: p, run: noNetwork }).find((x) => x.file === 'app.config.ts')!;
  assert.equal(c.status, 'manual');
  assert.match(c.detail, /plugins: \['xtrjs'\]/);
  assert.equal(readFileSync(join(p, 'app.config.ts'), 'utf8'), text);
  assert.equal(readFileSync(join(p, 'app.json'), 'utf8'), EXPO['app.json'], 'with app.config.* that file rules, not app.json');
  // Already there: unchanged.
  writeFileSync(join(p, 'app.config.ts'), "export default { plugins: ['xtrjs'] };\n");
  assert.equal(init({ project: p, run: noNetwork }).find((x) => x.file === 'app.config.ts')!.status, 'unchanged');
});

test('cli init in Expo: the next step is prebuild/run and `npx expo start --clear`', () => {
  const p = app({ ...EXPO, 'babel.config.js': "module.exports = function (api) {\n  api.cache(true);\n  return {\n    presets: ['babel-preset-expo'],\n  };\n};\n" });
  const r = spawnSync('node', [cli, 'init', '--project', p], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /app\.json: updated/);
  assert.match(r.stdout, /npx expo start --clear/);
  assert.match(r.stdout, /npx expo prebuild/);
  assert.match(r.stdout, /Expo Go/);
});

// ---- doctor ----

function environment(): Environment {
  return {
    nodeVersion: 'v26.13.1',
    home: mkdtempSync(join(tmpdir(), 'xtr-home-')),
    vars: {},
    run: (cmd, args) => {
      if (cmd === '/bin/sh') return { status: 0, stdout: `/fake/bin/${args[1].split(' ').at(-1)}\n` };
      if (cmd === '/bin/bash') return { status: 0, stdout: 'v26.13.1\n' };
      if (cmd.endsWith('rustup')) return { status: 0, stdout: 'aarch64-apple-ios\naarch64-apple-ios-sim\n' };
      if (cmd.endsWith('cargo')) return { status: 0, stdout: 'cargo-ndk 4.1.2\n' };
      if (cmd.endsWith('java')) return { status: 0, stdout: '', stderr: 'openjdk version "21.0.10"\n' };
      return null;
    },
  };
}
const byName = (cs: ReturnType<typeof doctor>) => Object.fromEntries(cs.map((c) => [c.name, c]));
const EXPO_LIST = {
  ...EXPO,
  'app.json': '{ "expo": { "plugins": ["xtrjs"] } }',
  'babel.config.js': "module.exports = function (api) { api.cache(true); return { presets: ['babel-preset-expo'], plugins: ['xtrjs/babel'] }; };",
  'tsconfig.json': `{ "extends": "expo/tsconfig.base", "files": ["${PRELUDE}"], "include": ["**/*"] }`,
};

test('doctor in Expo before prebuild: the plugin in app.json, Expo Go and the native folders yet to be generated', () => {
  const cs = doctor({ project: app(EXPO_LIST), env: environment() });
  const n = byName(cs);
  assert.equal(n['Expo config plugin'].ok, true, report(cs));
  assert.match(n['Expo config plugin'].detail, /app\.json/);
  assert.equal(n['Expo Go'].ok, true);
  assert.match(n['Expo Go'].detail, /development build/);
  assert.equal(n['Expo native folders'].ok, true);
  assert.match(n['Expo native folders'].detail, /npx expo prebuild/);
  assert.equal(n.iOS, undefined, 'without ios/ there is no mention of CocoaPods or SwiftPM');
  assert.ok(cs.every((c) => c.ok), report(cs));
});

test('doctor in Expo: without the plugin in app.json or app.config.ts, with its fix', () => {
  const pluginCheck = byName(doctor({ project: app({ ...EXPO_LIST, 'app.json': '{ "expo": {} }' }), env: environment() }))['Expo config plugin'];
  assert.equal(pluginCheck.ok, false);
  assert.equal(pluginCheck.fix, 'npx xtr init');
  const cfg = byName(doctor({ project: app({ ...EXPO_LIST, 'app.config.ts': 'export default {};' }), env: environment() }))['Expo config plugin'];
  assert.equal(cfg.ok, false);
  assert.match(cfg.fix!, /app\.config\.ts.*plugins: \['xtrjs'\]/);
  const cfgOk = byName(doctor({ project: app({ ...EXPO_LIST, 'app.config.ts': "export default { plugins: [['xtrjs', { build: 'auto' }]] };" }), env: environment() }))['Expo config plugin'];
  assert.equal(cfgOk.ok, true);
});

test('doctor in Expo: the NDK comes from the React Native catalog if android/build.gradle has no ndkVersion; the fix goes through the plugin', () => {
  const sdk = mkdtempSync(join(tmpdir(), 'xtr-sdk-'));
  mkdirSync(join(sdk, 'ndk', '30.0.16248370'), { recursive: true });
  writeFileSync(join(sdk, 'ndk', '30.0.16248370', 'source.properties'), 'Pkg.Revision = 30.0.16248370\n');
  const p = app({
    ...EXPO_LIST,
    'android/build.gradle': 'apply plugin: "expo-root-project"\n',
    'android/gradle.properties': 'reactNativeArchitectures=arm64-v8a\n',
    'node_modules/react-native/gradle/libs.versions.toml': '[versions]\nndkVersion = "28.2.13676358"\n',
    'ios/Podfile': "use_expo_modules!\n",
    'ios/Podfile.lock': 'PODS:\n  - Xtr (0.1.0):\n',
  });
  const env = environment();
  env.vars = { ANDROID_HOME: sdk };
  const c = byName(doctor({ project: p, env }))['Android NDK'];
  assert.equal(c.ok, false);
  assert.match(c.detail, /28\.2\.13676358 \(React Native's default, used by Expo\) is not installed/);
  assert.match(c.fix!, /\["xtrjs", \{ "android": \{ "ndkVersion": "30\.0\.16248370" \} \}\]/);
  assert.match(c.fix!, /npx expo prebuild/);
  const ios = byName(doctor({ project: p, env }))['iOS: CocoaPods'];
  assert.equal(ios.ok, true);
  // With the version set by the plugin (ext.ndkVersion in android/build.gradle), the app's one.
  writeFileSync(join(p, 'android/build.gradle'), '// @generated begin xtr-ndk\next { ndkVersion = "30.0.16248370" }\n// @generated end xtr-ndk\napply plugin: "expo-root-project"\n');
  assert.equal(byName(doctor({ project: p, env }))['Android NDK'].ok, true);
});

test('doctor in Expo before prebuild: with the Android SDK it already checks the NDK (and what the plugin in app.json says)', () => {
  // Without this the missing NDK only shows up after prebuild, and its fix needs another prebuild.
  const sdk = mkdtempSync(join(tmpdir(), 'xtr-sdk-'));
  mkdirSync(join(sdk, 'ndk', '30.0.16248370'), { recursive: true });
  writeFileSync(join(sdk, 'ndk', '30.0.16248370', 'source.properties'), 'Pkg.Revision = 30.0.16248370\n');
  mkdirSync(join(sdk, 'ndk', '28.2.13676358', '.installer'), { recursive: true }); // half-finished install
  const catalog = { 'node_modules/react-native/gradle/libs.versions.toml': '[versions]\nndkVersion = "28.2.13676358"\n' };
  const env = environment();
  env.vars = { ANDROID_HOME: sdk };
  const p = app({ ...EXPO_LIST, ...catalog });
  const c = byName(doctor({ project: p, env }))['Android NDK'];
  assert.ok(c, 'the NDK is checked without android/ too');
  assert.equal(c.ok, false);
  assert.match(c.detail, /28\.2\.13676358 \(React Native's default, used by Expo\) is not installed \(installed: 30\.0\.16248370\)/);
  assert.match(c.fix!, /\["xtrjs", \{ "android": \{ "ndkVersion": "30\.0\.16248370" \} \}\]/);
  // With the version already set in the plugin, the plugin's one, even if android/ does not exist yet.
  const withPlugin = app({ ...EXPO_LIST, ...catalog, 'app.json': '{ "expo": { "plugins": [["xtrjs", { "android": { "ndkVersion": "30.0.16248370" } }]] } }' });
  const ok = byName(doctor({ project: withPlugin, env }))['Android NDK'];
  assert.equal(ok.ok, true, ok.detail);
  assert.match(ok.detail, /30\.0\.16248370 \(the XTR config plugin in app\.json\)/);
  // Without an Android SDK (an iOS-only app) Android is not mentioned before prebuild.
  const noSdk = byName(doctor({ project: p, env: environment() }));
  assert.equal(noSdk['Android NDK'], undefined);
  assert.equal(noSdk['Android SDK (ANDROID_HOME)'], undefined);
});

test('doctor without Expo does not mention Expo', () => {
  const cs = byName(doctor({ project: app({ 'package.json': '{}', 'babel.config.js': "module.exports = { plugins: ['xtrjs/babel'] };" }), env: environment() }));
  for (const k of ['Expo config plugin', 'Expo Go', 'Expo native folders']) assert.equal(cs[k], undefined, k);
});

// ---- config plugin (app.plugin.js) ----

/** A minimal expo/config-plugins: each withX records its mod, and `run` applies them like prebuild. */
function fake() {
  const mods: [string, (c: Record<string, unknown>) => unknown][] = [];
  const cp = {
    withGradleProperties: (c: unknown, f: never) => (mods.push(['gradleProperties', f]), c),
    withProjectBuildGradle: (c: unknown, f: never) => (mods.push(['projectBuildGradle', f]), c),
    withDangerousMod: (c: unknown, [plat, f]: [string, never]) => (mods.push([`dangerous:${plat}`, f]), c),
    createRunOncePlugin: (p: unknown) => p,
  };
  return { cp, mods };
}

test('plugin: without options it changes nothing native (autolinking already links the pod and the Android library)', async () => {
  const { cp, mods } = fake();
  const config = { name: 'A', _internal: { projectRoot: app(EXPO_LIST) } };
  const r = plugin.createPlugin(cp)(config, undefined);
  assert.equal(r, config);
  const p = app({ 'ios/.xcode.env': 'export NODE_BINARY=$(command -v node)\n' });
  for (const [typ, f] of mods) {
    if (typ === 'gradleProperties') {
      const res = (f({ modResults: [{ type: 'property', key: 'hermesEnabled', value: 'true' }] }) as { modResults: unknown[] }).modResults;
      assert.deepEqual(res, [{ type: 'property', key: 'hermesEnabled', value: 'true' }]);
    }
    if (typ === 'projectBuildGradle') {
      const res = f({ modResults: { language: 'groovy', contents: 'apply plugin: "expo-root-project"\n' } }) as { modResults: { contents: string } };
      assert.equal(res.modResults.contents, 'apply plugin: "expo-root-project"\n');
    }
    if (typ === 'dangerous:ios') await f({ modRequest: { platformProjectRoot: join(p, 'ios') } });
  }
  assert.equal(readFileSync(join(p, 'ios/.xcode.env'), 'utf8'), 'export NODE_BINARY=$(command -v node)\n');
});

test('plugin: build and android.ndkVersion survive prebuild --clean (gradle.properties, .xcode.env, ext.ndkVersion)', async () => {
  const { cp, mods } = fake();
  plugin.createPlugin(cp)({ _internal: { projectRoot: app(EXPO_LIST) } }, { build: 'always', android: { ndkVersion: '30.0.16248370' } });
  const p = app({ 'ios/.xcode.env': 'export NODE_BINARY=$(command -v node)\n' });
  const gradle = '// Top-level build file\n\nbuildscript {\n}\n\napply plugin: "expo-root-project"\napply plugin: "com.facebook.react.rootproject"\n';
  const types = mods.map(([t]) => t).sort();
  assert.deepEqual(types, ['dangerous:ios', 'gradleProperties', 'projectBuildGradle']);
  for (const [typ, f] of mods) {
    if (typ === 'gradleProperties') {
      const res = (f({ modResults: [{ type: 'property', key: 'XTR_BUILD', value: 'never' }] }) as { modResults: unknown[] }).modResults;
      assert.deepEqual(res, [{ type: 'property', key: 'XTR_BUILD', value: 'always' }]);
    }
    if (typ === 'projectBuildGradle') {
      const res = f({ modResults: { language: 'groovy', contents: gradle } }) as { modResults: { contents: string } };
      const t = res.modResults.contents;
      assert.ok(t.indexOf('ndkVersion = "30.0.16248370"') < t.indexOf('apply plugin: "expo-root-project"'), t);
      // Idempotent.
      assert.equal((f({ modResults: { language: 'groovy', contents: t } }) as { modResults: { contents: string } }).modResults.contents, t);
    }
    if (typ === 'dangerous:ios') {
      await f({ modRequest: { platformProjectRoot: join(p, 'ios') } });
      await f({ modRequest: { platformProjectRoot: join(p, 'ios') } });
    }
  }
  const env = readFileSync(join(p, 'ios/.xcode.env'), 'utf8');
  assert.equal(env.match(/export XTR_BUILD=always/g)?.length, 1, env);
  assert.match(env, /^export NODE_BINARY/);
});

test('plugin: pure helpers (removing XTR_BUILD with auto, invalid options)', () => {
  assert.deepEqual(plugin.editGradleProperties([{ type: 'property', key: 'XTR_BUILD', value: 'never' }, { type: 'comment', value: 'x' }], undefined), [{ type: 'comment', value: 'x' }]);
  const env = plugin.editXcodeEnv('export NODE_BINARY=node\n', 'never');
  assert.match(env, /export XTR_BUILD=never/);
  assert.equal(plugin.editXcodeEnv(env, undefined), 'export NODE_BINARY=node\n');
  assert.throws(() => plugin.validateOptions({ build: 'sometimes' }), /build must be 'auto', 'always' or 'never'/);
  assert.throws(() => plugin.validateOptions({ android: { ndkVersion: 27 } }), /ndkVersion/);
  assert.throws(() => plugin.validateOptions({ android: { ndkVersion: '27.1.12297006' } }), /NDK 28 or newer/);
  assert.throws(() => plugin.validateOptions({ another: 1 }), /unknown option/);
});

test('plugin: warns if babel.config.js does not use xtrjs/babel', () => {
  const { cp } = fake();
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => warnings.push(m);
  try {
    plugin.createPlugin(cp)({ _internal: { projectRoot: app(EXPO) } }, undefined);
    plugin.createPlugin(cp)({ _internal: { projectRoot: app(EXPO_LIST) } }, undefined);
  } finally {
    console.warn = warn;
  }
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.match(warnings[0], /xtrjs\/babel.*npx xtr init/);
});

test('app.plugin.js at the package root: exports the function (as Expo loads it) and is in files and exports', async () => {
  const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('app.plugin.js'));
  assert.equal(pkg.exports['./app.plugin.js'], './app.plugin.js');
  const m = require(join(PKG, 'app.plugin.js'));
  const f = m.default ?? m;
  assert.equal(typeof f, 'function');
  assert.equal(f, plugin, 'the same plugin as src/expo/plugin.cjs');
});
