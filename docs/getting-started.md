# Setup in detail

This is the long version of [Installation](installation.md): every requirement, what each command changes, how to check that native code really runs, Swift Package Manager, Android and Expo. Read it when you want the details, or when a step does not work (see also [Troubleshooting](troubleshooting.md)). Jest, Vitest, the editor, monorepos and updating are in [Tooling](tooling.md).

## Requirements

| tool | version | needed for | check |
|---|---|---|---|
| macOS + Xcode | tested with Xcode 27.2 | iOS builds | `xcodebuild -version` |
| Node.js | **≥ 22.18** | everything | `node --version` |
| Rust | via [rustup](https://rustup.rs), with the iOS targets | **Release builds only** | `rustup target list --installed` |
| CocoaPods | tested with 1.16 | apps that use CocoaPods | `pod --version` |
| Android SDK | any recent one, with `ANDROID_HOME` set | Android builds | `echo $ANDROID_HOME` |
| Android NDK | **NDK 28 or newer** (tested with 30.0.16248370), the same as `ndkVersion` in `android/build.gradle` | Android builds | `ls $ANDROID_HOME/ndk` |
| JDK | 17 or later | Android builds | `java -version` |
| [cargo-ndk](https://github.com/bbqsrc/cargo-ndk) | tested with 4.1 | Android **Release builds only** | `cargo ndk --version` |
| An iOS simulator or an Android emulator (or a device) | a simulator runtime from Xcode › Settings › Components; an emulator from Android Studio's Device Manager | running the app | `xcrun simctl list devices available`, `emulator -list-avds` |

Debug builds and Jest do not need Rust. Add the Rust targets once:

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim                       # iOS
cargo install cargo-ndk                                                          # Android
rustup target add armv7-linux-androideabi aarch64-linux-android i686-linux-android x86_64-linux-android
```

The Android targets are the four ABIs of `reactNativeArchitectures` in `android/gradle.properties`; if you build fewer ABIs, you need fewer targets.

**Why NDK 28.** React Native 0.89's prebuilt libraries (`libfbjni.so`, `libreactnative.so`) are built with NDK 28 and need its `libc++_shared.so`, and the app packages the `libc++_shared.so` of the NDK it is built with. With NDK 27 the app closes at start (`cannot locate symbol "__cxa_init_primary_exception"` in `libfbjni.so`), with or without XTR. React Native 0.89's template asks for 28.2.13676358; any NDK 28 or newer works. Gradle uses exactly the version in `ndkVersion`, so if you install another one (for example 30.0.16248370 when the SDK Manager no longer offers 28.2), set `ndkVersion` in `android/build.gradle` to it. `npx xtr doctor` checks both.

To install an NDK: Android Studio › Settings › Languages & Frameworks › Android SDK › **SDK Tools** tab › check **Show Package Details** › under **NDK (Side by side)**, check a version 28 or newer › Apply.

`npx xtr doctor` checks all of this and prints the fix for each problem.

XTR needs Node 22.18 or later, also for the Node that Xcode runs (the one in `ios/.xcode.env`); `xtr doctor` checks both.

## The setup in three steps

```sh
npm install xtrjs@beta                             # 1. install the package
npx xtr init                                       # 2. configure Babel, TypeScript and git
# 3. build the app in Release (Xcode, `run-ios --mode Release`, `run-android --mode release` or `assembleRelease`)
```

There is no required `metro.config.js` change (with [stores](store.md#saving-a-store) saved by `persist`, add `withXtr` so Metro's cache cannot keep old types), no Podfile line, no Gradle or `MainApplication` change, no `setupFiles` for Jest, and no command to run before each Release build: an Xcode build phase (iOS) and a Gradle task (Android) compile the `*.xtr.ts` files to native code.

Commands use `ExampleApp` as the app name; replace it.

**Expo app?** The steps are the same with a config plugin and `npx expo prebuild`: see [Expo](#expo).

## 1. Get the package

XTR is in beta, and you install it from npm with the `beta` tag:

```sh
npm install xtrjs@beta
```

The package contains everything: the Babel plugin, the `xtr` command, the types, the iOS sources (podspec, Swift Package Manager plugin and build phase), the Android library (autolinked) and the error pages. To try a change that is not released yet, build the package from a clone: see [Contributing](../CONTRIBUTING.md).

## 2. Install it in the app

Any React Native ≥ 0.88 app with the New Architecture and Hermes works. To start from a new one:

```sh
npx @react-native-community/cli@latest init ExampleApp --version 0.89.0
cd ExampleApp
```

React Native 0.87+ sets up iOS dependencies with **Swift Package Manager** by default; pass `--skip-spm` to use **CocoaPods** instead. XTR supports both (SwiftPM support relies on a React Native feature marked *preview*: see [Swift Package Manager](#swift-package-manager-preview)).

All the following commands run in the `ExampleApp` folder. Install XTR:

```sh
npm install xtrjs@beta
npx xtr --version
```

## 3. `npx xtr init`

```sh
npx xtr init
```

```
  babel.config.js: updated (added 'xtrjs/babel' to plugins)
  .gitignore: updated (added /.xtr/)
  tsconfig.json: updated (added "node_modules/xtrjs/types/prelude.d.ts" to "files")
  .eslintrc.js: updated (added require.resolve('xtrjs/eslint/legacy') to extends (the XTR ESLint plugin))
```

In a Swift Package Manager app it also runs `npx react-native spm update`, which adds the XTR build phase and sources to the Xcode project:

```
  ios (SwiftPM): ran (`npx react-native spm update`: added the XTR build phase to the app target)
```

What it changes:

- **`babel.config.js`**: adds `plugins: ['xtrjs/babel']`. The plugin only touches files named `*.xtr.ts`. With React Compiler, its plugin goes first: `plugins: ['babel-plugin-react-compiler', 'xtrjs/babel']`, and `xtr init` puts `xtrjs/babel` right after it when the list already has it.
- **`.gitignore`**: adds `/.xtr/`, the generated Rust crate and build output.
- **`tsconfig.json`**: adds the prelude to `"files"`, which declares `i32`, `f64` and the conversion functions `f64()`/`i32()` as globals (aliases of `number`). It must go in `files`: a path in `include` is dropped by the template's `**/node_modules` exclude.
- **ESLint config** (only if the app uses ESLint; the template does): adds the XTR ESLint plugin, so the editor shows every compiler error while you type. See [Editor and lint](tooling.md#editor-and-lint).

`init` is idempotent (running it again prints `unchanged`), and `npx xtr init --dry-run` prints what it would change without writing anything. If your `babel.config.js` is not a plain object (for example a function), `init` leaves it alone and tells you to add `'xtrjs/babel'` to its `plugins` yourself.

**CocoaPods apps:** install the pods once. The `Xtr` pod is autolinked, so there is nothing to add to the `Podfile`:

```sh
cd ios && pod install && cd ..
```

(With the template's `Gemfile`: `bundle install` once, then `bundle exec pod install`.)

Then check the setup:

```sh
npx xtr doctor
```

```
✓ Node.js: v26.13.1
✓ Xcode's Node.js (ios/.xcode.env): v26.13.1
✓ rustup: /Users/you/.cargo/bin/rustup
✓ cargo: /Users/you/.cargo/bin/cargo
✓ Rust iOS targets: aarch64-apple-ios, aarch64-apple-ios-sim
- Rust target for Intel simulators: x86_64-apple-ios not installed: the x86_64 simulator slice of Release builds runs JavaScript (optional: rustup target add x86_64-apple-ios)
✓ babel.config.js: uses xtrjs/babel
✓ tsconfig.json: includes the prelude (i32, f64)
✓ ESLint: .eslintrc.js uses the XTR plugin (compiler errors while you type)
✓ iOS: CocoaPods: the Xtr pod is installed (autolinked)

Everything is ready.
```

Each problem is printed with a `fix:` line, and the command exits with code 1.

Restart Metro with `--reset-cache` after adding the plugin (see [Metro's cache](tooling.md#metros-cache)).

## 4. Write a `*.xtr.ts` file

Create `src/sum.xtr.ts`:

```ts
export function sum(a: number, b: number): number {
  return a + b;
}
```

Import it like any module, without the `.ts` extension. Create `src/xtrDemo.ts`, which also reports which implementation it got:

```ts
import { sum } from './sum.xtr';

export function runXtrDemo(): string {
  const result = sum(1.5, 2.25); // use the import before reading global.__xtr (see the note below)
  const native = (globalThis as { __xtr?: { sum?: unknown } }).__xtr?.sum;
  const implementation = native !== undefined && native === sum ? 'native' : 'js';
  const line = `[xtr-demo] sum implementation: ${implementation}; sum(1.5, 2.25) = ${result}`;
  console.log(line);
  return line;
}
```

The order of those two lines matters: `global.__xtr` does not exist until the app has used an import from a `*.xtr.ts` file (see [How it is installed](how-it-works.md#how-it-is-installed)).

And replace `App.tsx` with:

```tsx
import { StyleSheet, Text, View } from 'react-native';
import { runXtrDemo } from './src/xtrDemo';

const demo = runXtrDemo();

export default function App() {
  return (
    <View style={styles.container}>
      <Text style={styles.text}>{demo}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', padding: 24 },
  text: { fontSize: 18 },
});
```

**Elements that may not exist.** `xs[i]` out of range is `undefined` in JavaScript. Native code gives the same result where it can (`NaN` in arithmetic, `xs[i] ?? 0`, a check before the read). Where it cannot, the compiler stops with [TSN135](errors/TSN135.md) and tells you what to write. `xs[i]!`, `m.get(k)!` and other `!` assertions compile. If one is wrong at run time, it throws a catchable `TypeError` that names the expression and the line, instead of crashing the app. See [Non-null assertions and elements that may not exist](language.md#non-null-assertions--and-elements-that-may-not-exist).

### A second example: `ema`

Where native code pays off is loops over typed arrays. Add `src/ema.xtr.ts`:

```ts
export function ema(values: Float64Array, period: number): Float64Array {
  if (values.length === 0) return new Float64Array(0);
  const k = 2 / (period + 1);
  const out = new Float64Array(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}
```

It is plain TypeScript: `number` everywhere, no `| 0`. The compiler sees that `i` is an integer between `1` and `values.length - 1` and indexes with it directly, as fast as a hand-written `i32` loop; every result is JavaScript's (see [Numbers](language.md#numbers)). `i32` and `f64` are still there for code that wants 32-bit wrapping arithmetic.

`ema(new Float64Array([10, 11, 12, 11, 13, 14, 13, 15]), 3)` returns `10, 10.5, 11.25, 11.125, 12.0625, 13.03125, 13.015625, 14.0078125` in both JavaScript and native code. Arrays are passed to Rust without copying. All `*.xtr.ts` files of the app go into one Rust library, so export names must be unique across them (`TSN042`).

Typed arrays and numbers cross to native code for free; arrays of records or strings are copied element by element on every call, and that copy can cost more than the native code saves. Before moving a function to native code, read [Designing functions that cross the boundary little](boundary.md): what each kind of value costs, measured on the iOS simulator and the Android emulator, and the patterns (state in an exported class, batching, typed-array columns, small results, async exports) that keep the crossing small. The `xtrjs/boundary-cost` lint warning points out exports that are likely to be slower than JavaScript.

## 5. Run a Debug build (JavaScript)

Start Metro in one terminal and run the app from another:

```sh
npx react-native start
```

```sh
npx react-native run-ios --no-packager
```

The screen shows:

```
[xtr-demo] sum implementation: js; sum(1.5, 2.25) = 3.75
```

In Debug builds `*.xtr.ts` files run as JavaScript, with Fast Refresh, breakpoints and source maps. The build phase does not compile Rust in Debug; it writes an empty native library in a fraction of a second, and Xcode's log says:

```
XTR: Debug build without native code (XTR_BUILD=auto); *.xtr.ts files run as JavaScript. Set XTR_BUILD=always to compile them in this configuration.
```

To run native code in Debug instead, see [Native code in Debug](how-it-works.md#native-code-in-debug).

To see the `console.log` lines, open React Native DevTools (press `j` in the Metro terminal) or stream the simulator log:

```sh
xcrun simctl spawn booted log stream --level debug --style compact --predicate 'process == "ExampleApp"' | grep xtr
```

## 6. Run a Release build (native)

Stop Metro (a Release build embeds the bundle) and build in Release, from Xcode (Product › Scheme › Edit Scheme › Run › Build Configuration: Release) or with:

```sh
npx react-native run-ios --mode Release --no-packager
```

The build phase `[XTR] Compile *.xtr.ts to native code` runs before Xcode compiles the app. It finds every `*.xtr.ts` file of the app (skipping `node_modules`, `ios`, `android` and hidden folders), validates them, generates a Rust crate in `.xtr/crate/`, and compiles it with cargo for the SDK and architectures being built only. Xcode's log shows:

```
XTR: 1 file (src/sum.xtr.ts)
  exports in global.__xtr: sum
  native library: /…/Build/Products/Release-iphonesimulator/…/libxtr_app.a (iphonesimulator: arm64 x86_64)
```

The screen shows the same value with `native`:

```
[xtr-demo] sum implementation: native; sum(1.5, 2.25) = 3.75
```

The exported `sum` is the function from `global.__xtr`, not a JavaScript wrapper around it.

An error thrown by native code reaches the app as the same JavaScript error, with the `*.xtr.ts` function, file and line in its `stack`, and the Release build keeps the debug info that crash reporters need for native frames: see [Crash reporting](crash-reporting.md) (Sentry, Crashlytics, Bugsnag; `npx xtr symbolicate`).

## Swift Package Manager (preview)

In an app that uses Swift Package Manager, XTR uses React Native's **SwiftPM autolinking plugin** contract (`swiftpmConfig.autolinkingPlugin` in XTR's `package.json`). React Native documents that contract as **PREVIEW / UNSTABLE**: it may change in a later React Native release, and XTR's SwiftPM support may break with it. CocoaPods is the more stable choice today.

The plugin adds to the app target:

- the build phase `[XTR] Compile *.xtr.ts to native code`, before the app's sources are compiled (SwiftPM has no build phases of its own);
- the fixed native sources (`XtrInstaller.mm`, which registers the `Xtr` module; `XtrJsi.mm`, the C++ installer and module; `XtrLink.m`), copied to `ios/build/xtr/`, which is ignored by git and refreshed by the template's *Sync SPM Autolinking* phase on every build.

React Native writes both into the Xcode project only when you run `npx react-native spm update` (or `spm add`). `npx xtr init` runs it for you; run it again after updating XTR or React Native, or if `npx xtr doctor` says the build phase is missing. Editing `*.xtr.ts` files never needs it.

## Android

Nothing to set up beyond `npx xtr init`: React Native's autolinking adds XTR's Android library (`node_modules/xtrjs/android`), so there is no line to add to `settings.gradle`, `app/build.gradle` or `MainApplication`.

**Debug** (`npx react-native run-android`) runs JavaScript and needs no Rust. The `console.log` lines are in `adb logcat -s ReactNativeJS`. Gradle prints:

```
> Task :xtrjs:xtrBuildDebug
XTR: debug build without native code (XTR_BUILD=auto); *.xtr.ts files run as JavaScript. Set XTR_BUILD=always to compile them in this variant.
```

**Release** (`npx react-native run-android --mode release`, or `cd android && ./gradlew assembleRelease`) compiles the `*.xtr.ts` files with cargo-ndk before the native build, for the ABIs in `reactNativeArchitectures`:

```
> Task :xtrjs:xtrBuildRelease
XTR: 1 file (src/sum.xtr.ts)
  exports in global.__xtr: sum
  native libraries: …/node_modules/xtrjs/android/build/xtr/release/<abi>/libxtr_app.a (armeabi-v7a arm64-v8a x86 x86_64)
```

The Rust code ends up in `lib/<abi>/libxtr.so` of the APK; it exports only what Java calls (`JNI_OnLoad` and the `Java_…` functions), so `llvm-nm -D` does not list your functions; the build output above does. Editing a `*.xtr.ts` file and building Release again picks up the change (cargo and CMake rebuild only what changed). With `run-android --active-arch-only`, only the device's ABI is built.

**How it is installed.** As on iOS: see [How it is installed](how-it-works.md#how-it-is-installed).

**`XTR_BUILD`** works as on iOS. Set it in the environment of the build, as a Gradle property in `android/gradle.properties` (`XTR_BUILD=never`), or on the command line (`./gradlew assembleRelease -PXTR_BUILD=never`). `auto` means native code in every variant except those whose name contains `debug`.

If a Release build needs Rust and something is missing, it **fails** before compiling, with the fix:

```
error: XTR: the Rust targets armv7-linux-androideabi (armeabi-v7a), i686-linux-android (x86), x86_64-linux-android (x86_64) are not installed, and this release build compiles your *.xtr.ts files for armeabi-v7a, arm64-v8a, x86, x86_64 (reactNativeArchitectures).
error: XTR: fix: rustup target add armv7-linux-androideabi i686-linux-android x86_64-linux-android   (`npx xtr doctor` checks the Android setup)
error: XTR: or build fewer ABIs: set reactNativeArchitectures in android/gradle.properties (or use `npx react-native run-android --active-arch-only`)
error: XTR: or to build without native code instead (every *.xtr.ts runs as JavaScript), set XTR_BUILD=never in the environment or in android/gradle.properties
```

A subset error fails the Release build the same way, as `…/src/sum.xtr.ts:2:17: error: TSN008 …`.

Gradle runs `xtr` with the same Node as React Native's Gradle plugin (`react { nodeExecutableAndArgs }` in `android/app/build.gradle`, by default `node` from the `PATH`), and looks for `cargo` in the `PATH` and in `~/.cargo/bin` (or `$CARGO_HOME/bin`).

The Android kill switch is in [How XTR works](how-it-works.md#kill-switch-xtrdisabled). Android 17 permissions and other ports are in [Troubleshooting](troubleshooting.md).

## Expo

XTR works in Expo apps that use **development builds** (`npx expo run:ios`, `npx expo run:android`, or a build you make locally from the generated native projects). It was tested with Expo SDK 59 (React Native 0.89.0, Hermes, New Architecture; then npm's `next` tag), and with SDK 58 (React Native 0.88; then `latest`) in a pnpm monorepo (see [Tested with](#tested-with)).

**Expo Go cannot load native code.** In Expo Go there is no `Xtr` native module, so every `*.xtr.ts` runs as JavaScript, with the same results and no error. Use a development build to run native code.

### Steps

From a new app (`npx create-expo-app@latest ExampleApp --template blank-typescript@sdk-59`) or an existing one:

```sh
npm install xtrjs@beta
npx xtr init
npx expo prebuild
```

`npx xtr init` in an Expo app (it detects `expo` in `package.json`):

```
  babel.config.js: created (Expo's babel-preset-expo + plugins: ['xtrjs/babel'])
  babel-preset-expo: unchanged (already installed)
  .gitignore: updated (added /.xtr/)
  tsconfig.json: updated (added "node_modules/xtrjs/types/prelude.d.ts" to "files")
  app.json: updated (added "xtrjs" to the Expo config plugins)
```

- **`babel.config.js`**: Expo apps have none by default (Expo uses `babel-preset-expo` implicitly). `init` writes the file `npx expo customize babel.config.js` would write, plus `'xtrjs/babel'`. With npm the preset is already in the app's `node_modules` (installed with `expo`), so the line says `unchanged (already installed)`; when Babel cannot find it from the app (pnpm), `init` installs it the way that command does and the line says `ran (\`npx expo install babel-preset-expo\`: …)`. An existing `babel.config.js` in Expo's function form (`module.exports = function (api) { … return { presets: [...] } }`) is edited in place.
- **`tsconfig.json`**: `expo/tsconfig.base` has no `"include"`, and TypeScript stops reading the project's folders once `"files"` is set. So `init` also adds `"include": ["**/*"]`, the set `tsc` used before.
- **`app.json`**: adds `"xtrjs"` to `expo.plugins`. With an `app.config.js`/`app.config.ts`, `init` does not edit it and prints what to add: `plugins: ['xtrjs']` in the config it returns.

`npx expo prebuild` (or `npx expo run:ios` / `run:android`, which run it) generates `ios/` and `android/`. Nothing else is needed in them: Expo's autolinking (`expo-modules-autolinking`, which passes React Native libraries to CocoaPods and Gradle) links the `Xtr` pod with its build phase and the Android library with its Gradle task, exactly as in a React Native app. `npx expo prebuild --clean` regenerates them the same way.

Then check the setup with `npx xtr doctor`. In an Expo app it also checks the config plugin and says when `ios/` and `android/` have not been generated yet. Run it once **before** the first `npx expo prebuild` too: with `ANDROID_HOME` set it already checks the NDK, and if the one React Native asks for (28.2.13676358) is not installed it gives the `android.ndkVersion` to put in `app.json` (see [Config plugin options](#config-plugin-options)), so one `prebuild` is enough.

### Run

```sh
npx expo start                                            # terminal 1: Metro
npx expo run:ios --no-bundler                             # Debug: JavaScript
npx expo run:ios --configuration Release                  # Release: native code
npx expo run:android --no-bundler                         # Debug: JavaScript
npx expo run:android --variant release                    # Release: native code
```

**Another port.** If port 8081 is taken by another app's Metro, `npx expo run:ios` and `run:android` cannot point a Debug build to another port while you run Metro yourself (`--port` and `--no-bundler` cannot be used together, and the Debug app opens with the 8081 URL). Do as in a React Native app: start Metro with `npx expo start --port 8088`, build without the bundler, then launch the app with the port (iOS) or build it for that port (Android):

```sh
npx expo run:ios --no-bundler
xcrun simctl terminate booted com.anonymous.ExampleApp
xcrun simctl launch booted com.anonymous.ExampleApp -RCT_jsLocation localhost:8088
```

```sh
cd android && ./gradlew installDebug -PreactNativeDevServerPort=8088 && cd ..
adb reverse tcp:8088 tcp:8088
```

(`cd android && ./gradlew assembleRelease` also builds the release APK.) The results and logs are the ones of steps 5 and 6 and of [Android](#android): `implementation: js` in Debug, `implementation: native` in Release, `[xtr] global.__xtr installed (1 function)` in the system log. The kill switches are the same: `xcrun simctl launch booted <bundle id> -XTRDisabled YES` (Expo's default bundle identifier is `com.anonymous.<slug>`) and `adb shell setprop debug.xtr.disabled 1`.

### Config plugin options

`"xtrjs"` with no options changes nothing in the native projects. Two options exist for settings that would otherwise be lost when `prebuild` regenerates `ios/` and `android/`:

```json
{
  "expo": {
    "plugins": [["xtrjs", { "build": "always", "android": { "ndkVersion": "30.0.16248370" } }]]
  }
}
```

| option | effect |
|---|---|
| `build`: `"auto"` (default), `"always"`, `"never"` | [`XTR_BUILD`](how-it-works.md#when-to-compile-xtr_build) for both platforms: written to `ios/.xcode.env` and `android/gradle.properties` |
| `android.ndkVersion` | the NDK Gradle uses (`ext.ndkVersion` in `android/build.gradle`). By default Expo uses React Native's, 28.2.13676358 for SDK 59. Set it when that NDK is not installed but a newer one (28 or later) is; `npx xtr doctor` tells you the version to use |

Run `npx expo prebuild` after changing them.

### Metro's cache in Expo

Expo's Metro includes `babel.config.js` in its cache key, so adding `xtrjs/babel` needs no reset. Installing a new XTR version does: run `npx expo start --clear` once. This also matters for Release builds, which in Expo reuse the same Metro cache (`expo export:embed` does not reset it).

### Jest in Expo

`jest-expo` changes how it configures Babel once the app has a `babel.config.js`: without one, its transform options carry `presets: ['babel-preset-expo']`; with one, they carry `extends: '<app>/babel.config.js'` and no `presets`. A `jest.config.js` that reads `require('jest-expo/jest-preset').transform[…][1].presets` (for example to pass options to `babel-preset-expo`, such as React Compiler's `sources`) breaks after `npx xtr init` creates the file. Fall back to the preset by name: `const [preset = 'babel-preset-expo'] = options.presets ?? []`; Babel merges a preset given in the options with the same one from `babel.config.js` by name, so the options still apply.

### EAS Build

EAS Build's images do not include Rust, so a cloud **Release** build fails with `error: XTR: Rust (cargo) was not found` (XTR never ships JavaScript silently in Release). Not verified on EAS's servers; the options are:

- `eas build --local`, which builds on your machine with your Rust toolchain;
- [custom build steps](https://docs.expo.dev/custom-builds/get-started/) that install rustup, the targets (`aarch64-apple-ios` and `aarch64-apple-ios-sim` for iOS; cargo-ndk and the Android targets of `reactNativeArchitectures`) before the build;
- `["xtrjs", { "build": "never" }]` for a build without native code (everything runs as JavaScript).

Development builds (`developmentClient`, Debug) do not need Rust.

## Tested with

- **iOS:** works. Verified on the simulator with React Native 0.89.0 using CocoaPods and using Swift Package Manager (the latter relies on React Native's SwiftPM plugin contract, which React Native marks as *preview/unstable*); earlier versions were verified with 0.88.1 on a device. New Architecture (bridgeless) and Hermes.
- **Android:** works. Verified on the emulator with React Native 0.89.0 (New Architecture, Hermes). Needs **NDK 28 or newer** (tested with 30.0.16248370), set as `ndkVersion` in `android/build.gradle`: React Native 0.89's prebuilt libraries need NDK 28's C++ runtime (see [Requirements](#requirements)).
- **Expo:** SDK 58 and 59 (React Native 0.88 and 0.89) with development builds, also in pnpm monorepos: `npx xtr init` adds the `xtrjs` config plugin, then `npx expo prebuild`. Expo Go runs everything as JavaScript; EAS Build needs Rust on the build machine (not tested). See [Expo](#expo).

React Native **0.89.0** on the iOS simulator (Xcode 27.2, Node 26, CocoaPods 1.16.2, Rust 1.100), with two new apps: one with CocoaPods (`--skip-spm`) and one with Swift Package Manager (the default). In both, Debug runs JavaScript with no Rust step, Release runs native code with the same results, editing a `*.xtr.ts` file and building Release again picks up the change without `pod install`, `-XTRDisabled YES` falls back to JavaScript, a subset error shows in Metro and fails the Release build, and `tsc --noEmit` and Jest pass.

Android: React Native **0.89.0** on the Pixel 10 emulator (Android 17, arm64, 16 KB pages; Gradle 9.4.1, JDK 25, NDK 30.0.16248370, cargo-ndk 4.1.2). Debug runs JavaScript with no Rust step; Release runs native code with the same result and logs `[xtr] global.__xtr installed (1 function)`; Release links the Rust code for the four ABIs; editing a `*.xtr.ts` file and building Release again picks up the change; `debug.xtr.disabled 1` falls back to JavaScript; `XTR_BUILD=never` builds without native code; a missing Rust target and a subset error fail the Release build with the messages above; Metro shows the subset error; Jest and `tsc --noEmit` pass.

Expo: SDK **59.0.0** (React Native 0.89.0, Hermes), `blank-typescript` template, on the same iOS simulator and Android emulator: `npx xtr init` + `npx expo prebuild` with no other change; Debug (`expo run:ios`, `expo run:android`) runs JavaScript; Release (`expo run:ios --configuration Release`, `./gradlew assembleRelease`) runs native code; both kill switches fall back to JavaScript; Expo Go 59 runs the app as JavaScript without errors; `npx expo prebuild --clean` followed by a Release build still runs native code. Not tested: EAS Build.

Expo SDK **58** (React Native 0.88.1, Hermes, New Architecture) in a real app: a pnpm monorepo whose `*.xtr.ts` files live in a workspace package the app depends on, with `app.config.ts`, Expo Router, Jest (`jest-expo`) and Vitest. `npx xtr init` + `npx expo prebuild`; three files with four exported functions (a street-routing search, a trip search and a geometry kernel) built in Release on the iOS simulator and on the Android emulator (NDK 30 through `android.ndkVersion`), with results identical to the JavaScript version on the app's real data.

## Next

- [Stores](store.md): shared state that screens subscribe to, written in `*.xtr.ts` files.
- [The language](language.md): what a `*.xtr.ts` file can contain.
