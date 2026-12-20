// XTR's Expo config plugin (`plugins: ['xtrjs']` in app.json; Expo loads it from app.plugin.js).
//
// XTR's native side already comes in through autolinking, which `npx expo prebuild` (also with --clean) redoes on
// its own: expo-modules-autolinking hands CocoaPods the Xtr pod (with its build phase) and Gradle the android/
// library (with its xtrBuild<Variant> task). This plugin does what would be lost when ios/ and android/ are
// regenerated:
//   - `build` ('auto' | 'always' | 'never'): XTR_BUILD in android/gradle.properties and in ios/.xcode.env;
//   - `android.ndkVersion`: ext.ndkVersion in android/build.gradle before expo-root-project (which otherwise
//     uses the one from React Native's catalog: 28.2.13676358 in SDK 59);
//   - warns if babel.config.js does not use xtrjs/babel (without it, *.xtr.ts files are neither validated nor native).
// Without options it changes no native file.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const NAME = 'xtrjs';
const BUILDS = ['auto', 'always', 'never'];
const NDK_MIN_MAJOR = 28; // the one in src/doctor.ts
const START = '# @generated begin xtr (XTR config plugin: edit the "xtrjs" entry of plugins in app.json)';
const END = '# @generated end xtr';
const START_GRADLE = '// @generated begin xtr-ndk (XTR config plugin: android.ndkVersion)';
const END_GRADLE = '// @generated end xtr-ndk';

function validateOptions(props) {
  const o = props == null ? {} : props;
  if (typeof o !== 'object' || Array.isArray(o)) throw new Error('xtr config plugin: options must be an object, for example ["xtrjs", { "build": "auto" }]');
  for (const k of Object.keys(o)) {
    if (k !== 'build' && k !== 'android') throw new Error(`xtr config plugin: unknown option "${k}" (known: build, android.ndkVersion)`);
  }
  if (o.build !== undefined && !BUILDS.includes(o.build)) throw new Error(`xtr config plugin: build must be 'auto', 'always' or 'never' (got ${JSON.stringify(o.build)})`);
  const android = o.android === undefined ? {} : o.android;
  if (typeof android !== 'object' || android === null || Array.isArray(android)) throw new Error('xtr config plugin: android must be an object, for example { "ndkVersion": "28.2.13676358" }');
  for (const k of Object.keys(android)) {
    if (k !== 'ndkVersion') throw new Error(`xtr config plugin: unknown option "android.${k}" (known: android.ndkVersion)`);
  }
  const ndk = android.ndkVersion;
  if (ndk !== undefined) {
    if (typeof ndk !== 'string' || !/^\d+\.\d+\.\d+$/.test(ndk)) throw new Error(`xtr config plugin: android.ndkVersion must be a full NDK version string such as "28.2.13676358" (got ${JSON.stringify(ndk)})`);
    if (Number(ndk.split('.')[0]) < NDK_MIN_MAJOR) throw new Error(`xtr config plugin: android.ndkVersion ${ndk} is too old: React Native's prebuilt libraries need NDK ${NDK_MIN_MAJOR} or newer`);
  }
  // 'auto' is the default: same as leaving it out.
  return { build: o.build === 'auto' ? undefined : o.build, ndkVersion: ndk };
}

/** XTR_BUILD in withGradleProperties' modResults: sets it, or removes it when there is no value. */
function editGradleProperties(list, build) {
  const others = list.filter((p) => !(p.type === 'property' && p.key === 'XTR_BUILD'));
  return build === undefined ? others : [...others, { type: 'property', key: 'XTR_BUILD', value: build }];
}

function removeBlock(text, start, end) {
  const i = text.indexOf(start);
  if (i < 0) return text;
  const j = text.indexOf(end, i);
  if (j < 0) return text;
  let k = j + end.length;
  if (text[k] === '\n') k++;
  return text.slice(0, i) + text.slice(k);
}

/** `export XTR_BUILD=…` in ios/.xcode.env (read by XTR's build phase and React Native's). */
function editXcodeEnv(text, build) {
  const stripped = removeBlock(text, START, END);
  if (build === undefined) return stripped;
  const base = stripped === '' || stripped.endsWith('\n') ? stripped : `${stripped}\n`;
  return `${base}${START}\nexport XTR_BUILD=${build}\n${END}\n`;
}

/** ext.ndkVersion before `apply plugin: "expo-root-project"` (its setIfNotExist keeps the value). */
function editBuildGradleNdk(text, ndk) {
  const stripped = removeBlock(text, START_GRADLE, END_GRADLE);
  if (ndk === undefined) return stripped;
  const block = `${START_GRADLE}\next {\n  ndkVersion = "${ndk}"\n}\n${END_GRADLE}\n`;
  const m = /^apply plugin:\s*["']expo-root-project["']/m.exec(stripped);
  if (!m) return `${block}${stripped}`;
  return stripped.slice(0, m.index) + block + stripped.slice(m.index);
}

function warnBabel(projectRoot) {
  if (!projectRoot) return;
  const f = path.join(projectRoot, 'babel.config.js');
  const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  if (text !== null && /['"]xtrjs\/babel['"]/.test(text)) return;
  console.warn(
    `» xtr: ${text === null ? "there is no babel.config.js with 'xtrjs/babel'" : "babel.config.js does not list 'xtrjs/babel' in its plugins"}, so *.xtr.ts files are neither validated nor replaced by native code. Run \`npx xtr init\`.`,
  );
}

/** The plugin, using whatever expo/config-plugins module is passed in (tests pass a fake one). */
function createPlugin(cp) {
  const withXtr = (config, props) => {
    const { build, ndkVersion } = validateOptions(props);
    warnBabel(config && config._internal && config._internal.projectRoot);
    config = cp.withGradleProperties(config, (c) => {
      c.modResults = editGradleProperties(c.modResults, build);
      return c;
    });
    config = cp.withProjectBuildGradle(config, (c) => {
      if (c.modResults.language === 'groovy') c.modResults.contents = editBuildGradleNdk(c.modResults.contents, ndkVersion);
      else if (ndkVersion !== undefined) throw new Error('xtr config plugin: android.ndkVersion needs a Groovy android/build.gradle (this one is Kotlin)');
      return c;
    });
    config = cp.withDangerousMod(config, [
      'ios',
      async (c) => {
        const f = path.join(c.modRequest.platformProjectRoot, '.xcode.env');
        const before = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
        const after = editXcodeEnv(before, build);
        if (after !== before) fs.writeFileSync(f, after);
        return c;
      },
    ]);
    return config;
  };
  let version = 'UNVERSIONED';
  try {
    version = require('../../package.json').version;
  } catch {}
  return cp.createRunOncePlugin(withXtr, NAME, version);
}

function configPlugins() {
  try {
    return require('expo/config-plugins');
  } catch {
    return require('@expo/config-plugins');
  }
}

let plugin;
/** The plugin Expo loads. expo/config-plugins is resolved on use (from the app's node_modules). */
function withXtr(config, props) {
  if (!plugin) plugin = createPlugin(configPlugins());
  return plugin(config, props);
}

module.exports = withXtr;
module.exports.createPlugin = createPlugin;
module.exports.validateOptions = validateOptions;
module.exports.editGradleProperties = editGradleProperties;
module.exports.editXcodeEnv = editXcodeEnv;
module.exports.editBuildGradleNdk = editBuildGradleNdk;
