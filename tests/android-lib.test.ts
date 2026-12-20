// The package's Android library (packages/xtrjs/android): React Native autolinking finds it, CMake builds
// the shared installer (cpp/) and a C++ TurboModule "Xtr" with a synchronous install(), and a Gradle
// task compiles the *.xtr.ts files before the native build. What can be checked without Gradle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const PKG = join(root, 'packages/xtrjs');
const AND = join(PKG, 'android');
const readText = (f: string) => readFileSync(join(PKG, f), 'utf8');
const pkg = JSON.parse(readText('package.json'));

const reqRN = createRequire(join(root, 'examples/rn-bench/package.json'));
let configAndroid: { dependencyConfig: (root: string, user?: object) => Record<string, unknown> | null } | null = null;
try {
  configAndroid = reqRN('@react-native-community/cli-config-android');
} catch {
  configAndroid = null;
}

test('React Native autolinking finds the Android package (dev.xtrjs.XtrPackage), with no codegen or app CMake', { skip: !configAndroid }, () => {
  const c = configAndroid!.dependencyConfig(PKG, {});
  assert.ok(c, 'dependencyConfig returns the Android configuration');
  assert.equal(c.packageImportPath, 'import dev.xtrjs.XtrPackage;');
  assert.equal(c.packageInstance, 'new XtrPackage()');
  assert.equal(c.sourceDir, AND);
  assert.ok(!c.libraryName, 'no codegen: the app does not add the library CMake');
  assert.equal(c.isPureCxxDependency, false);
});

test('react-native.config.ts: autolinking creates XtrPackage with the app Context (the folder of persisted stores), and it is published', { skip: !configAndroid }, () => {
  const { readDependencyConfigFromDisk } = reqRN('@react-native-community/cli-config/build/readConfigFromDisk.js');
  const c = readDependencyConfigFromDisk(PKG, 'xtrjs');
  assert.equal(c.dependency.platforms.android.packageInstance, 'new XtrPackage(getApplicationContext())');
  assert.ok(pkg.files.includes('react-native.config.ts'));
  const java = readText('android/src/main/java/dev/xtrjs/XtrPackage.java');
  assert.match(java, /public XtrPackage\(\)/, 'a list written by hand with new XtrPackage() still compiles');
  assert.match(java, /public XtrPackage\(Context context\)/);
  // The provider gives the folder to the main process even without that constructor; it must not load libxtr.so (SoLoader is not ready).
  assert.match(readText('android/src/main/AndroidManifest.xml'), /android:name="dev\.xtrjs\.XtrFilesProvider"[\s\S]*android:exported="false"/);
  assert.doesNotMatch(readText('android/src/main/java/dev/xtrjs/XtrFiles.java') + readText('android/src/main/java/dev/xtrjs/XtrFilesProvider.java'), /SoLoader\.|XtrPackage\.\w+\(/);
});

test('package.json publishes the Android sources, not their build folders', () => {
  for (const f of ['android/build.gradle', 'android/CMakeLists.txt', 'android/src']) assert.ok(pkg.files.includes(f), f);
  assert.ok(!pkg.files.includes('android'), 'android/build and android/.cxx are not packaged');
  for (const f of ['android/build.gradle', 'android/CMakeLists.txt', 'android/src/main/AndroidManifest.xml', 'android/src/main/java/dev/xtrjs/XtrPackage.java', 'android/src/main/java/dev/xtrjs/XtrFiles.java', 'android/src/main/java/dev/xtrjs/XtrFilesProvider.java', 'android/src/main/cpp/OnLoad.cpp', 'cpp/xtr_files.cpp', 'cpp/xtr_files_jsi.cpp', 'android/src/main/cpp/XtrUnicode.cpp', 'android/src/main/cpp/XtrUnicode.h', 'cpp/XtrModule.h', 'cpp/XtrModule.cpp']) {
    assert.ok(existsSync(join(PKG, f)), f);
  }
});

test('XtrPackage loads libxtr.so when created (registers the C++ TurboModule) and, if that fails, the app falls back to JS', () => {
  const java = readText('android/src/main/java/dev/xtrjs/XtrPackage.java');
  assert.match(java, /class XtrPackage extends BaseReactPackage/);
  assert.match(java, /static\s*\{[\s\S]*SoLoader\.loadLibrary\("xtr"\)[\s\S]*catch \(Throwable/);
  assert.match(java, /getModule\([^)]*\)\s*\{\s*return null;/);
});

test('OnLoad registers the C++ TurboModule "Xtr" in the React Native global module map; kill switch debug.xtr.disabled', () => {
  const c = readText('android/src/main/cpp/OnLoad.cpp');
  assert.match(c, /JNI_OnLoad/);
  assert.match(c, /registerCxxModuleToGlobalModuleMap\(\s*"Xtr"/);
  assert.match(c, /__system_property_get\("debug\.xtr\.disabled"/);
  assert.match(c, /__android_log_print/);
});

test('Android: toUpperCase/toLowerCase/normalize through the Hermes JNI call (AndroidUnicodeUtils), set up in JNI_OnLoad', () => {
  const on = readText('android/src/main/cpp/OnLoad.cpp');
  assert.match(on, /JNI_OnLoad\(JavaVM \*vm/);
  assert.match(on, /xtr_android::initUnicode\(vm\)/);
  assert.match(on, /xtr_set_platform_string_op\(xtr_android::operateUnicode\)/);
  // To check the runtime path on a device (as without AndroidUnicodeUtils): debug.xtr.unicode = runtime.
  assert.match(on, /__system_property_get\("debug\.xtr\.unicode"/);
  assert.match(on, /if \(unicodeByRuntime\(\)\) \{[^}]*\} else if \(xtr_android::initUnicode\(vm\)\)/);
  assert.match(readText('android/CMakeLists.txt'), /src\/main\/cpp\/XtrUnicode\.cpp/);
  // The same methods and signatures as Hermes's PlatformUnicodeJava.cpp (hermes-v260318099), with its numbers.
  const u = readText('android/src/main/cpp/XtrUnicode.cpp');
  assert.match(u, /"com\/facebook\/hermes\/unicode\/AndroidUnicodeUtils"/);
  assert.match(u, /"convertToCase", "\(Ljava\/lang\/String;IZ\)Ljava\/lang\/String;"/);
  assert.match(u, /"normalize", "\(Ljava\/lang\/String;I\)Ljava\/lang\/String;"/);
  assert.match(u, /op == XTR_STRING_UPPER \? 0 : 1\), JNI_FALSE/);
  assert.match(u, /AttachCurrentThreadAsDaemon/);
});

// With the NDK installed: XtrUnicode.cpp compiles for Android (only jni.h and xtr_abi.h; the rest of the module needs
// the React Native headers and Gradle compiles it).
const sdkAndroid = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk');
const ndks = existsSync(join(sdkAndroid, 'ndk')) ? readdirSync(join(sdkAndroid, 'ndk')).sort() : [];
const clangNdk = ndks.length ? join(sdkAndroid, 'ndk', ndks.at(-1)!, `toolchains/llvm/prebuilt/${process.platform}-x86_64/bin/clang++`) : '';
test('Android: XtrUnicode.cpp compiles with the NDK (-Wall -Werror)', { skip: !clangNdk || !existsSync(clangNdk) ? 'no NDK' : false }, () => {
  for (const t of ['aarch64-linux-android24', 'armv7a-linux-androideabi24', 'x86_64-linux-android24']) {
    const r = spawnSync(clangNdk, [`--target=${t}`, '-std=c++20', '-Wall', '-Werror', '-fsyntax-only', '-I', join(PKG, 'cpp'), join(AND, 'src/main/cpp/XtrUnicode.cpp')], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${t}: ${r.stderr}`);
  }
});

// size_t is 32 bits on armeabi-v7a and x86: a ticket or a file size that passes through one is cut without a word.
const rnCommon = join(root, 'examples/rn-bench/node_modules/react-native/ReactCommon');
test('Android: the files of persisted stores compile on every ABI with no 64-to-32-bit narrowing', { skip: !clangNdk || !existsSync(clangNdk) || !existsSync(rnCommon) ? 'no NDK or React Native' : false }, () => {
  for (const t of ['aarch64-linux-android24', 'armv7a-linux-androideabi24', 'i686-linux-android24', 'x86_64-linux-android24']) {
    for (const f of ['xtr_files.cpp', 'xtr_files_jsi.cpp']) {
      const r = spawnSync(clangNdk, [`--target=${t}`, '-std=c++20', '-Wall', '-Werror', '-Wshorten-64-to-32', '-fsyntax-only', '-I', join(PKG, 'cpp'), '-I', join(rnCommon, 'jsi'), join(PKG, 'cpp', f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${t} ${f}: ${r.stderr}`);
    }
  }
});

test('XtrModule: synchronous install() that calls xtr_install with the caller runtime; platform independent', () => {
  const h = readText('cpp/XtrModule.h');
  const cpp = readText('cpp/XtrModule.cpp');
  assert.match(h, /class XtrModule : public facebook::react::TurboModule/);
  assert.match(cpp, /methodMap_\["install"\]/);
  assert.match(cpp, /xtr_install\(rt, (registry|record), std::move\(jsThread\)\)/);
  // Async functions: they return to the JS thread through the TurboModule's CallInvoker.
  assert.match(cpp, /jsInvoker_/);
  assert.match(cpp, /invokeAsync/);
  assert.match(cpp, /xtr_registry\(\)/);
  assert.doesNotMatch(cpp + h, /__system_property|NSUserDefaults|<android\/|<jni\.h>/);
});

test('CMakeLists: the shared installer, the stub or libxtr_app.a per xtr-mode.txt (reconfigures when it changes), 16 KB pages', () => {
  const c = readText('android/CMakeLists.txt');
  assert.match(c, /find_package\(ReactAndroid REQUIRED CONFIG\)/);
  assert.match(c, /ReactAndroid::jsi/);
  assert.match(c, /ReactAndroid::reactnative/);
  assert.match(c, /xtr_jsi\.cpp/);
  assert.match(c, /XtrModule\.cpp/);
  assert.match(c, /xtr_files\.cpp/);
  assert.match(c, /xtr_files_jsi\.cpp/);
  assert.match(c, /xtr-mode\.txt/);
  assert.match(c, /CMAKE_CONFIGURE_DEPENDS/);
  assert.match(c, /stub\/xtr_stub\.c/);
  assert.match(c, /libxtr_app\.a/);
  assert.match(c, /max-page-size=16384/);
});

test('libxtr.so exports only JNI_OnLoad and the Java_* native methods (src/main/cpp/libxtr.map), so --gc-sections drops the rest', () => {
  const c = readText('android/CMakeLists.txt');
  assert.match(c, /-Wl,--version-script=\$\{CMAKE_CURRENT_SOURCE_DIR\}\/src\/main\/cpp\/libxtr\.map/);
  const map = readText('android/src/main/cpp/libxtr.map').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(map, /global:\s*JNI_OnLoad;\s*Java_\*;\s*local:\s*\*;/);
  // Every function the Java side or Android looks up by name is exported.
  const cpp = ['android/src/main/cpp/OnLoad.cpp', 'android/src/main/cpp/XtrUnicode.cpp', 'cpp/xtr_files_jsi.cpp', 'cpp/xtr_jsi.cpp', 'cpp/XtrModule.cpp'].map(readText).join('\n');
  for (const [, name] of cpp.matchAll(/JNIEXPORT\s+\w+\s+JNICALL\s+(\w+)\s*\(/g)) assert.ok(name === 'JNI_OnLoad' || name.startsWith('Java_'), name);
  assert.ok([...cpp.matchAll(/JNIEXPORT/g)].length >= 2);
  // The Java classes' native methods are all named Java_dev_xtrjs_* (static registration, no RegisterNatives).
  assert.doesNotMatch(cpp, /RegisterNatives/);
});

test('CMakeLists: libm comes before libxtr_app.a (otherwise the weak cbrt of compiler_builtins shadows bionic\'s)', () => {
  // The Rust staticlib brings compiler_builtins, which on Android targets defines a weak `cbrt` (its port of
  // libm). If libm.so has not been seen before the .a, the linker takes cbrt from the .a and Math.cbrt gives bits
  // different from Hermes (measured on the emulator: 8 of 64). With libm first, cbrt stays an import from bionic.
  const c = readText('android/CMakeLists.txt');
  const m = c.match(/target_link_libraries\(xtr PRIVATE ([^)]*xtr_app[^)]*)\)/);
  assert.ok(m, 'xtr_app link line');
  const items = m[1].trim().split(/\s+/);
  assert.ok(items.indexOf('m') !== -1 && items.indexOf('m') < items.indexOf('xtr_app'), items.join(' '));
});

test('build.gradle: ABIs from reactNativeArchitectures, task before the native build, XTR_BUILD, Node as the RN plugin finds it', () => {
  const g = readText('android/build.gradle');
  assert.match(g, /namespace\s+"dev\.xtrjs"/);
  assert.match(g, /reactNativeArchitectures/);
  assert.match(g, /abiFilters/);
  assert.match(g, /prefab\s+true/);
  assert.match(g, /nodeExecutableAndArgs/);
  assert.match(g, /XTR_BUILD/);
  assert.match(g, /build', '--project'|"build", "--project"|'build',\s*'--project'/);
  assert.match(g, /--android/);
  assert.match(g, /ANDROID_NDK_HOME/);
  assert.match(g, /-DXTR_VARIANT=/);
  assert.match(g, /libreactnative\.so/);
});

test('XtrModule.cpp compiles (syntax) against the real React Native headers', { skip: !existsSync(join(root, 'examples/rn-bench/node_modules/react-native/ReactCommon')) }, () => {
  const rn = join(root, 'examples/rn-bench/node_modules/react-native/ReactCommon');
  const incs = ['jsi', 'callinvoker', 'react/nativemodule/core', '.', 'runtimeexecutor'].map((d) => ['-I', join(rn, d)]).flat();
  const r = spawnSync('xcrun', ['clang++', '-std=c++20', '-fsyntax-only', '-Wall', '-I', join(PKG, 'cpp'), ...incs, join(PKG, 'cpp/XtrModule.cpp')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
