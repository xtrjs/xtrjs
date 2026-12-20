# Getting started: XTR in a React Native app

This guide adds XTR to a React Native app, writes one `*.xtr.ts` file, and checks that it runs as JavaScript in a Debug build and as native code in a Release build, on iOS and on Android. Start with the requirements: `npx xtr doctor` (step 3) tells you what is missing.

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
npm install <tarball>                              # 1. install the package (see below how to build it)
npx xtr init                                       # 2. configure Babel, TypeScript and git
# 3. build the app in Release (Xcode, `run-ios --mode Release`, `run-android --mode release` or `assembleRelease`)
```

There is no required `metro.config.js` change (with [stores](store.md#saving-a-store) saved by `persist`, add `withXtr` so Metro's cache cannot keep old types), no Podfile line, no Gradle or `MainApplication` change, no `setupFiles` for Jest, and no command to run before each Release build: an Xcode build phase (iOS) and a Gradle task (Android) compile the `*.xtr.ts` files to native code.

Commands use `ExampleApp` as the app name; replace it. `<tarball>` stands for the package file you build in [Get the package](#1-get-the-package).

**Expo app?** The steps are the same with a config plugin and `npx expo prebuild`: see [Expo](#expo).

## 1. Get the package

XTR is in beta. It is not on the npm registry, and no release has been published yet, so for now you build the package from a clone of this repository:

```sh
git clone https://github.com/xtrjs/xtrjs.git
cd xtrjs
npm install
npm run pack:local
```

This replaces the contents of `dist/` with one tarball named with a local version, for example `xtrjs-0.1.0-beta.0-local.20261211183847.tgz`. That file is the `<tarball>` of the commands below. Releases with a tarball to install straight from its URL will come on the [releases page](https://github.com/xtrjs/xtrjs/releases).

The tarball contains everything: the Babel plugin, the `xtr` command, the types, the iOS sources (podspec, Swift Package Manager plugin and build phase), the Android library (autolinked) and the error pages.

## 2. Install it in the app

Any React Native ≥ 0.88 app with the New Architecture and Hermes works. To start from a new one:

```sh
npx @react-native-community/cli@latest init ExampleApp --version 0.89.0
cd ExampleApp
```

React Native 0.87+ sets up iOS dependencies with **Swift Package Manager** by default; pass `--skip-spm` to use **CocoaPods** instead. XTR supports both (SwiftPM support relies on a React Native feature marked *preview*: see [Swift Package Manager](#swift-package-manager-preview)).

All the following commands run in the `ExampleApp` folder. Install the tarball:

```sh
npm install <tarball>
npx xtr --version
```

npm copies the package into `node_modules` (no symbolic link, which Metro does not handle well) and records a local tarball in `package.json` as a `file:` dependency.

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
- **ESLint config** (only if the app uses ESLint; the template does): adds the XTR ESLint plugin, so the editor shows every compiler error while you type. See [Editor and lint](#editor-and-lint).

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

Restart Metro with `--reset-cache` after adding the plugin (see [Metro's cache](#metros-cache)).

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
  const result = sum(1.5, 2.25); // use the import before reading global.__xtr (see "How it is installed")
  const native = (globalThis as { __xtr?: { sum?: unknown } }).__xtr?.sum;
  const implementation = native !== undefined && native === sum ? 'native' : 'js';
  const line = `[xtr-demo] sum implementation: ${implementation}; sum(1.5, 2.25) = ${result}`;
  console.log(line);
  return line;
}
```

As the code grows, split it into several `*.xtr.ts` files that import each other (`import { haversine, type Point } from './geo.xtr'`, `import * as geo from './geo.xtr'`, or a barrel with `export … from`): they all compile into the same native library, and a call from one file to another is a plain native call, with no JSI crossing. A `*.xtr.ts` file imports only from other `*.xtr.ts` files, also for types; see [Imports between files](language.md#imports-between-files).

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

The rules of what you can write in a `*.xtr.ts` file are in [language.md](language.md).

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

To run native code in Debug instead, see [Native code in Debug](#native-code-in-debug).

To see the `console.log` lines, open React Native DevTools (press `j` in the Metro terminal) or stream the simulator log:

```sh
xcrun simctl spawn booted log stream --level debug --style compact --predicate 'process == "ExampleApp"' | grep xtr
```

**Errors.** Add `const label = /x/;` as the first line inside `sum` and save. Metro reports the error with its code, position and help page, and the app shows it on the red screen:

```
 ERROR  XTR: /…/ExampleApp/src/sum.xtr.ts: the file is outside the XTR subset (1 error):
/…/ExampleApp/src/sum.xtr.ts:2:17 TSN008 regular expressions are not supported (no engine with the exact semantics of Hermes yet): use the string methods (indexOf, startsWith, includes, replaceAll…) or a loop over charCodeAt
  help: not supported yet — contributions welcome, see docs/errors/TSN008.md
> 2 |   const label = /x/;
    |                 ^ TSN008 regular expressions are not supported (no engine with the exact semantics of Hermes yet): use the string methods (indexOf, startsWith, includes, replaceAll…) or a loop over charCodeAt
    | help: not supported yet — contributions welcome, see docs/errors/TSN008.md
```

The help pages are in [docs/errors/](errors/README.md), also shipped in `node_modules/xtrjs/docs/errors/`. A Release build fails on the same error, shown in Xcode's issue navigator at the right line. Remove the line to continue.

**Another port.** If port 8081 is taken by another app's Metro, start Metro on a free port and tell the app where it is with a launch argument. `run-ios --port` is not enough: the app can still ask port 8081 (and load the other app's bundle, which fails with `"ExampleApp" has not been registered`):

```sh
npx react-native start --port 8088
```

```sh
npx react-native run-ios --no-packager
xcrun simctl terminate booted org.reactjs.native.example.ExampleApp
xcrun simctl launch booted org.reactjs.native.example.ExampleApp -RCT_jsLocation localhost:8088
```

**Several simulators.** `booted` and `run-ios` pick one simulator; with more than one booted, pass `--udid <UDID>` to `run-ios` and the UDID instead of `booted` to `simctl` (`xcrun simctl list devices booted`).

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

### How it is installed

iOS and Android install the native functions the same way. XTR registers a native module named `Xtr` (a C++ TurboModule, registered when the app starts: from `+load` on iOS, from `JNI_OnLoad` of `libxtr.so` on Android). The production bundle calls its synchronous `install()` the first time a `*.xtr.ts` module is evaluated, which creates `global.__xtr` in that JavaScript runtime. If the module is missing, the build has no native code, or the kill switch is on, `install()` installs nothing and every `*.xtr.ts` uses its JavaScript version. It is tried once per runtime (a reload creates a new one).

So `global.__xtr` does not exist until the first `*.xtr.ts` module has been evaluated, and Release bundles use Metro's inline requires, which evaluate a module where its import is first *used*, not where it is written. Code that reads `global.__xtr` itself (like the demo's check) must use an import from a `*.xtr.ts` file first; otherwise it sees `undefined` and reports `js` even though the import is the native function. Calling the imported functions needs nothing special.

The system log says what happened (`xcrun simctl spawn booted log stream … | grep xtr` on iOS, `adb logcat -s xtr` on Android): `[xtr] global.__xtr installed (1 function)`, or why it was not.

**Editing.** Change a `*.xtr.ts` file and build again: the phase recompiles the crate (cargo rebuilds only what changed). You never need to run `pod install` or `spm update` again for a change in your `*.xtr.ts` files, including new files and new exports: the native glue is fixed and reads the list of functions from the Rust library at startup.

**Simulator architectures.** Release builds for the simulator build both `arm64` and `x86_64`. Without the `x86_64-apple-ios` Rust target the phase warns and builds an empty `x86_64` slice: the app still links, and on an Intel simulator it runs JavaScript. `rustup target add x86_64-apple-ios` compiles that slice too.

### When to compile: `XTR_BUILD`

| value | effect |
|---|---|
| `auto` (default) | native code in every configuration except those whose name contains `Debug` |
| `always` | native code in every configuration, Debug included |
| `never` | no native code, no Rust needed: every `*.xtr.ts` runs as JavaScript |

Set it in the environment of the build, or for one machine in `ios/.xcode.env.local` (not committed), which the build phase reads like React Native's own phases:

```sh
echo "export XTR_BUILD=never" >> ios/.xcode.env.local
```

### Native code in Debug

A difference that only the native code has (for example the depth at which a [very deep recursion](language.md#known-differences-between-javascript-and-native) throws) shows up first in Release unless you opt in to native code in Debug. Set `XTR_BUILD=always` for the native build, and build Debug as usual with Metro running:

```sh
echo "export XTR_BUILD=always" >> ios/.xcode.env.local     # iOS
echo "XTR_BUILD=always" >> android/gradle.properties        # Android (or -PXTR_BUILD=always, or the environment)
```

The Debug build then compiles the `*.xtr.ts` files with cargo (it needs Rust, as a Release build does), and the screen shows `implementation: native` while the bundle still comes from Metro. Nothing changes on the Metro side: Metro serves the same bundle either way (each export checks at run time whether the app has a native version built from the same file), so there is no Metro option to set and no cache to reset when you switch.

After you edit a `*.xtr.ts` file, Fast Refresh runs the JavaScript version of that file, with a `[xtr]` warning that the native function was built from another version of the file, until you build the app again. Remove the line (or set `auto`) to go back to JavaScript in Debug.

If a build needs native code and Rust is missing, the build **fails** instead of silently shipping JavaScript:

```
error: XTR: Rust (cargo) was not found, and this Release build compiles your *.xtr.ts files to native code.
error: XTR: install Rust with rustup (https://rustup.rs), then run `npx xtr doctor` in the app folder to check the iOS targets.
error: XTR: to build without native code instead (every *.xtr.ts runs as JavaScript), set XTR_BUILD=never in ios/.xcode.env.local or in the environment.
```

The phase looks for `cargo` in the `PATH` and in `~/.cargo/bin` (or `$CARGO_HOME/bin`), and for Node in `NODE_BINARY` from `ios/.xcode.env(.local)`, then in the `PATH`.

An app with no `*.xtr.ts` files builds in Release without Rust: the phase writes the empty library, logs `XTR: no *.xtr.ts files in …: nothing to compile; the app installs no native code.`, and nothing is installed at run time. The same holds on Android.

### Kill switch: `XTRDisabled`

Launch the app with the `XTRDisabled` user default to skip the native install and use JavaScript everywhere (useful to compare results or to rule XTR out when debugging):

```sh
xcrun simctl launch booted org.reactjs.native.example.ExampleApp -XTRDisabled YES
```

The screen shows `implementation: js` with the same value, and the log shows `[xtr] kill switch on: global.__xtr is not installed; using JavaScript`. The bundle identifier of a new app is `org.reactjs.native.example.<AppName>`; check yours in Xcode (target › General) if you changed it.

## Jest

Nothing to configure. The template's Jest preset runs Babel with the app's `babel.config.js`, and the plugin serves `*.xtr.ts` files as JavaScript with `f64()`/`i32()` defined locally in each file. Tests run the JavaScript version.

A test file is a normal file: `i32(x)` there is [TSN150](errors/TSN150.md), because the function does not exist outside `*.xtr.ts` files. To build test inputs with the same semantics, `import { i32, f64 } from 'xtrjs/runtime'` in the test.

## Vitest

Vitest does not run Babel, so a `*.xtr.ts` file under Vitest has no `f64()`/`i32()` (`ReferenceError: i32 is not defined`). Add the XTR Vite plugin, which does what `xtrjs/babel` does in Jest: it checks the subset (a file outside it fails the test run with its TSN code) and defines `f64()`/`i32()` locally in each `*.xtr.ts` file:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';
import xtr from 'xtrjs/vitest';

export default defineConfig({ plugins: [xtr()] });
```

The plugin also rejects `i32()`/`f64()` used as values in normal files, test files included ([TSN150](errors/TSN150.md)), as `xtrjs/babel` does in Jest; import them from `xtrjs/runtime` there.

Without the plugin, one line in the config also works, but does not check the subset: `test: { setupFiles: ['xtrjs/runtime'] }` (it defines `f64()`/`i32()` as globals). The same `xtrjs/runtime` serves any other runner that executes the files directly (`node --test`, Bun): `import 'xtrjs/runtime'` once, before the `*.xtr.ts` modules.

## TypeScript

`npx tsc --noEmit` type-checks `*.xtr.ts` files like any other file (with the prelude from step 3). The prelude also brings `lib.es2023.array` (`findLast`, `findLastIndex`, `toReversed`, `toSpliced`, `with`), `lib.es2024.collection` (`Map.groupBy`), `lib.es2024.string` (`isWellFormed`, `toWellFormed`) and `lib.es2025.collection` (`union`, `intersection` and the other `Set` methods), which XTR compiles and Hermes implements: the `lib` of `@react-native/typescript-config` does not include them, and without them `tsc` rejected them with TS2550. `tests/tsc-fixtures.test.ts` runs `tsc` with that `lib` over every test fixture. The subset rules are checked by the Babel plugin (Metro, Jest), by the build phase and by the ESLint plugin ([Editor and lint](#editor-and-lint)), not by `tsc`.

## Editor and lint

A `*.xtr.ts` file can type-check and run as JavaScript and still be outside the subset: for example `export function total(a: Meters, b: Meters): f64`, with `type Meters = f64`, passes `tsc`, but XTR rejects the alias ([TSN011](errors/TSN011.md)). Metro reports it when it bundles the file, and the Release build when it compiles it. The ESLint plugin `xtrjs/eslint` reports it while you type, in the editor and in `npx eslint .`:

```
calc/total.xtr.ts
  3:26  error  TSN011 unsupported type "Meters": use number (or i32, f64), boolean, string, a typed array (…), Array<T>, Map<K, V>, Set<T>, Date, a record type or void (see file:///…/node_modules/xtrjs/docs/errors/TSN011.md)  xtrjs/subset
  3:37  error  TSN011 unsupported type "Meters": …  xtrjs/subset

calc/mean.ts
  4:10  error  TSN150 `i32()` exists only in *.xtr.ts files (XTR prelude): in this file it throws `ReferenceError: i32 is not defined` at run time. Use Math.trunc(x) or `x | 0`, import { i32 } from 'xtrjs/runtime', or move this code into a *.xtr.ts file (as a type, `i32` is fine here) (see file:///…/node_modules/xtrjs/docs/errors/TSN150.md)  xtrjs/no-prelude-outside
```

`npx xtr init` sets it up when the app has an ESLint config, and `npx xtr doctor` checks it. It has four rules:

- **`xtrjs/subset`** (in `*.xtr.ts` files): every diagnostic of the compiler, computed by the compiler itself: TypeScript errors under the XTR options (`TSxxxx`), the subset rules, the Rust generation and the native boundary (`TSNxxx`), each at its line and column with a link to its page in `docs/errors/`.

  When the file has no errors of its own, it is also checked together with the other `*.xtr.ts` files of the app (the folder with the nearest `package.json`), like `xtr build` does: that adds [TSN042](errors/TSN042.md) (two files export the same name) and a record name declared in two files ([TSN045](errors/TSN045.md)); as in the build, these show up only when the other files have no errors either, and on the file that comes later in path order.

  Options: `{ project: false }` checks the file alone (like Metro), `{ typescript: false }` leaves `TSxxxx` errors to your TypeScript setup.
- **`xtrjs/prefer-nullish`** (in `*.xtr.ts` files, a warning): `x || d` where `x` is an optional number or string (`m.get(k) || 0`). It compiles, with JavaScript's result, but `||` also replaces `0`, `-0`, `NaN` and `''`; if you mean only a missing value, the editor offers the quick fix "Replace `||` with `??`" (not applied by `--fix`, because it changes the result for those values).
- **`xtrjs/boundary-cost`** (in `*.xtr.ts` files, a warning): an export that copies more across the boundary than the native work it does, so the call is likely slower than the same function in JavaScript: [TSN140](boundary.md#tsn140) (records or strings in an `Array`, with at most one cheap pass over them) and [TSN141](boundary.md#tsn141) (records as parameters of a function without loops, called in a loop from JavaScript). The message says what crosses, what it costs and what to do; the thresholds and the patterns are in [boundary.md](boundary.md). Silence one case with `// eslint-disable-next-line xtrjs/boundary-cost`.
- **`xtrjs/no-prelude-outside`** (in every other `.js`/`.ts` file, outside `node_modules`): the functions `i32()` and `f64()` only exist in `*.xtr.ts` files ([TSN150](errors/TSN150.md)). The prelude in `tsconfig.json` makes them visible to TypeScript everywhere, but outside a `*.xtr.ts` file a value use such as `i32(x)`, `const f = i32` or `typeof i32` throws a `ReferenceError` at run time. As types (`x: i32`) they are fine in any file: they are erased and mean `number`. A file that declares or imports its own `i32`/`f64` (for example `import { i32 } from 'xtrjs/runtime'`) is not affected. The same check stops the build in Metro, Jest and Vitest, with the same message; the rule shows it while you type.

For a field of an exported class that is not `#private` ([TSN090](errors/TSN090.md)), the editor offers the quick fix "Make `x` a #private field"; `npx eslint --fix` applies it by itself to TypeScript `private` fields.

**ESLint 8 with `.eslintrc.js`** (the React Native 0.89 template): `init` adds one entry to `extends`:

```js
module.exports = {
  root: true,
  extends: ['@react-native', require.resolve('xtrjs/eslint/legacy')],
};
```

`.eslintrc` loads plugins by package name (`eslint-plugin-<name>`), and the plugin is inside the `xtrjs` package: loading `xtrjs/eslint/legacy` makes the name `eslint-plugin-xtrjs` resolve to it in that ESLint process, and adds its rules for the right files. In a `.eslintrc.json`, use the path that `node -p "require.resolve('xtrjs/eslint/legacy')"` prints.

**ESLint 9 or later, or 8.57 with `eslint.config.js`** (flat config): `init` adds

```js
import xtr from 'xtrjs/eslint';

export default [
  ...xtr.configs.recommended,
  // the rest of your config
];
```

(`xtr.configs.recommended` also works as an argument of `defineConfig(…)` or `tseslint.config(…)`.) `*.xtr.ts` files are parsed by the TypeScript parser of your config (`@react-native/eslint-config` and `typescript-eslint` set it up); the rule only needs the file name and its text.

**After updating `xtrjs`, restart the editor's ESLint server** (in VS Code: *ESLint: Restart ESLint Server*). The server keeps the plugin it loaded at startup, so until then the editor shows the errors of the old version while `npx eslint .` shows the new ones.

**In the editor:** editor integrations such as VS Code's ESLint extension (`dbaeumer.vscode-eslint`) lint the unsaved text through ESLint's API, which the rule uses instead of the file on disk, so errors appear as you type with no extra setting. (Tested through ESLint's API, `lintText`, not inside VS Code.)

The first check takes about 0.2 s (TypeScript loads its library files once per ESLint process); after that each keystroke costs about 25–30 ms on a 330-line file, ESLint's own parsing included (about 15 ms when the file has errors, since then it is checked alone), and an unchanged text is cached.

The Node.js that runs ESLint must meet the same [requirement](#requirements) (22.18 or later); if your editor runs an older one, point it to yours (in VS Code, the `eslint.runtime` setting).

XTR uses its own TypeScript program (the prelude, `lib` ES2022 and the compiler's options), not the one of `typescript-eslint`: the app's program has another `lib`, other `types` and other options, and would give different errors than the build.

## Monorepos

In a monorepo (pnpm, npm or yarn workspaces) the `*.xtr.ts` files can also live in a shared package of the repository that the app depends on, for example `packages/core/src/geometry.xtr.ts` imported by `apps/mobile`. Metro compiles those packages from source like the app's own files, and so does XTR:

- The Release build (Xcode build phase and Gradle task) compiles the `*.xtr.ts` files of the app **and** of every package of the repository reachable through the `dependencies` of the app's `package.json` (and theirs, recursively). A package of the repository is one that `node_modules` links to a folder outside any `node_modules`, as pnpm, npm and yarn do for workspace packages and `file:` folders. `devDependencies` are not followed (they are not bundled), and packages installed from a registry never are.
- `babel.config.js` of the app applies to those files too (it is a project-wide Babel config), so the same `xtrjs/babel` validates and wraps them.
- The package that holds the files needs the prelude for its own `tsc` (`"files": ["node_modules/xtrjs/types/prelude.d.ts"]` in its `tsconfig.json`, with `xtrjs` as a `devDependency`), and its tests run the files as plain TypeScript: Jest through `xtrjs/babel` with no setup, Vitest with the `xtrjs/vitest` plugin (see [Vitest](#vitest)).
- Exported names stay unique across all those files ([TSN042](errors/TSN042.md)).

A shared package that other runtimes also import (a server, Deno, the web) should import its `*.xtr.ts` files only from where the app uses them, or export them under their own subpath (`"exports": { "./geometry.xtr": "./src/geometry.xtr.ts" }`), so the other runtimes never see `i32`/`f64`.

**pnpm.** pnpm keeps most packages out of the app's `node_modules`, and its `.bin` scripts add `node_modules/.pnpm/node_modules` to `NODE_PATH`. In an Expo app, `npx xtr init` therefore installs `babel-preset-expo` in the app (`npx expo install babel-preset-expo`) unless the app itself has it: Babel, inside the Xcode and Gradle builds, does not see `NODE_PATH`. With pnpm, add the tarball with `pnpm add xtrjs@file:<path>` (a path inside the repository, so the lockfile does not record a machine-specific path).

## Metro's cache

Metro caches transformed files by their content and by the transformer's own version, but **not** by `babel.config.js` or by the Babel plugins it lists. After adding `xtrjs/babel` (step 3) or installing a new XTR tarball, restart Metro once with:

```sh
npx react-native start --reset-cache
```

Otherwise Metro can serve `*.xtr.ts` files transformed before the change (without validation, or with an older XTR). Editing a `*.xtr.ts` file always invalidates its own entry. Release builds bundle from a clean cache.

## How the plugin chooses JavaScript or native code

The Babel plugin has two modes. In `js` mode it validates the file and leaves the code as is (plus the local `f64()`/`i32()`). In `native` mode it also wraps each export so that it uses `global.__xtr.<name>` when the native function was built from the same version of the file (a SHA-256 fingerprint compiled into the library), and the JavaScript function otherwise.

It picks the mode like this:

1. The plugin option `mode: 'js' | 'native'` (`plugins: [['xtrjs/babel', { mode: 'native' }]]`) wins.
2. A bundler (Metro, or a caller that says `isDev`) gets `native`, in development and in production. Whether native code actually runs is decided by the app build (`XTR_BUILD`): a Debug build with `auto` has no native code, so every export uses JavaScript.
3. Anywhere else (Jest, other tools) only Babel's `production` environment means `native`.

Both modes produce the same results; `native` only lets the native function be used when the app has it.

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

**How it is installed.** As on iOS: see [How it is installed](#how-it-is-installed).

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

**Kill switch.** The Android equivalent of `-XTRDisabled YES` is a system property, read each time the app starts:

```sh
adb shell setprop debug.xtr.disabled 1      # restart the app: everything runs in JavaScript
adb shell setprop debug.xtr.disabled 0      # back to native (also reset by rebooting the device)
```

Logcat (`adb logcat -s xtr`) shows `[xtr] kill switch on: global.__xtr is not installed; using JavaScript`.

**Android 17 and Metro.** A Debug app asks for the *nearby devices* (local network) permission the first time it starts. If it is denied, the app cannot reach Metro even with `adb reverse` and shows `Unable to load script`. Grant it again with `adb shell pm grant <your.package> android.permission.ACCESS_LOCAL_NETWORK`. This is Android, not XTR.

**Another port.** If port 8081 is taken, start Metro with `--port 8088` and build the app for that port, then forward it to the emulator:

```sh
cd android && ./gradlew installDebug -PreactNativeDevServerPort=8088 && cd ..
adb reverse tcp:8088 tcp:8088
```

## Expo

XTR works in Expo apps that use **development builds** (`npx expo run:ios`, `npx expo run:android`, or a build you make locally from the generated native projects). It was tested with Expo SDK 59 (React Native 0.89.0, Hermes, New Architecture), (then npm's `next` tag), and with SDK 58 (React Native 0.88, then `latest`), in a pnpm monorepo (see [Tested with](#tested-with)).

**Expo Go cannot load native code.** In Expo Go there is no `Xtr` native module, so every `*.xtr.ts` runs as JavaScript, with the same results and no error. Use a development build to run native code.

### Steps

From a new app (`npx create-expo-app@latest ExampleApp --template blank-typescript@sdk-59`) or an existing one:

```sh
npm install <tarball>
npx xtr init
npx expo prebuild
```

Use `npm install`, not `npx expo install`, for the tarball: `npx expo install <file>.tgz` (Expo CLI 59.0.0) records the dependency under the name `"undefined"`.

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
| `build`: `"auto"` (default), `"always"`, `"never"` | [`XTR_BUILD`](#when-to-compile-xtr_build) for both platforms: written to `ios/.xcode.env` and `android/gradle.properties` |
| `android.ndkVersion` | the NDK Gradle uses (`ext.ndkVersion` in `android/build.gradle`). By default Expo uses React Native's, 28.2.13676358 for SDK 59. Set it when that NDK is not installed but a newer one (28 or later) is; `npx xtr doctor` tells you the version to use |

Run `npx expo prebuild` after changing them.

### Metro's cache in Expo

Expo's Metro includes `babel.config.js` in its cache key, so adding `xtrjs/babel` needs no reset. Installing a new XTR tarball does: run `npx expo start --clear` once. This also matters for Release builds, which in Expo reuse the same Metro cache (`expo export:embed` does not reset it).

### Jest in Expo

`jest-expo` changes how it configures Babel once the app has a `babel.config.js`: without one, its transform options carry `presets: ['babel-preset-expo']`; with one, they carry `extends: '<app>/babel.config.js'` and no `presets`. A `jest.config.js` that reads `require('jest-expo/jest-preset').transform[…][1].presets` (for example to pass options to `babel-preset-expo`, such as React Compiler's `sources`) breaks after `npx xtr init` creates the file. Fall back to the preset by name: `const [preset = 'babel-preset-expo'] = options.presets ?? []`; Babel merges a preset given in the options with the same one from `babel.config.js` by name, so the options still apply.

### EAS Build

EAS Build's images do not include Rust, so a cloud **Release** build fails with `error: XTR: Rust (cargo) was not found` (XTR never ships JavaScript silently in Release). Not verified on EAS's servers; the options are:

- `eas build --local`, which builds on your machine with your Rust toolchain;
- [custom build steps](https://docs.expo.dev/custom-builds/get-started/) that install rustup, the targets (`aarch64-apple-ios` and `aarch64-apple-ios-sim` for iOS; cargo-ndk and the Android targets of `reactNativeArchitectures`) before the build;
- `["xtrjs", { "build": "never" }]` for a build without native code (everything runs as JavaScript).

Development builds (`developmentClient`, Debug) do not need Rust.

## Updating XTR

Update your clone, run `npm run pack:local` again and install the new file with `npm install` (each pack has a new version in its file name, so npm replaces the package and `npx xtr --version` shows the new date); once releases are published, install the new release's tarball URL instead. Read the release notes in [CHANGELOG.md](../CHANGELOG.md) first: while XTR is in beta a release can change the language rules. Then:

- CocoaPods: `cd ios && pod install` (the pod's version changed);
- Swift Package Manager: `npx react-native spm update`;
- Android: nothing (Gradle picks the new library up on the next build);
- restart Metro with `--reset-cache`.

## Troubleshooting

| symptom | cause and fix |
|---|---|
| Anything below you cannot place | Run `npx xtr doctor`: it checks Node, Rust, the iOS and Android targets, the Android SDK, NDK, cargo-ndk and Java, and the app setup, and prints a fix for each problem. |
| Gradle: `error: XTR: the Rust targets … are not installed` | `rustup target add` the targets it lists, build fewer ABIs (`reactNativeArchitectures`), or `XTR_BUILD=never`. |
| Gradle: `error: XTR: cargo-ndk is not installed` | `cargo install cargo-ndk`. |
| Gradle: `Execution failed for task ':xtrjs:xtrBuildRelease'` with no `error: XTR:` line | Gradle could not start Node: set `nodeExecutableAndArgs` in the `react {}` block of `android/app/build.gradle`, or start Android Studio from a shell that has `node` in its `PATH`. |
| Release shows `implementation: js` but the log says `[xtr] global.__xtr installed` | The code that checks reads `global.__xtr` before using any import from a `*.xtr.ts` file, so the module was not evaluated yet (see [How it is installed](#how-it-is-installed)); same on iOS and Android. The imports themselves are native. |
| Android Release shows `implementation: js` | Check `adb logcat -s xtr`: `kill switch on` (`adb shell setprop debug.xtr.disabled 0`), or `this build has no native code` (`XTR_BUILD=never`, or a debug variant). |
| Android app crashes at start with `cannot locate symbol "__cxa_init_primary_exception"` in `libfbjni.so` | Not XTR: the app is built with an NDK older than 28 (`ndkVersion` in `android/build.gradle`). Install NDK 28 or newer and set `ndkVersion` to it (see [Requirements](#requirements)). |
| Gradle: `NDK not configured` or `NDK at …/ndk/<version> did not have a source.properties file` | The NDK in `ndkVersion` is not installed (or its folder is an incomplete install). Install it, or set `ndkVersion` to an installed NDK 28 or newer; `npx xtr doctor` names the one to use. |
| Xcode: `error: XTR: Rust (cargo) was not found` | Install Rust with rustup, or build without native code with `XTR_BUILD=never` (see [`XTR_BUILD`](#when-to-compile-xtr_build)). |
| Xcode: `error: XTR: the Rust target aarch64-apple-ios-sim is not installed` | `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`. |
| Xcode: `error: XTR: Node.js was not found` | Point Xcode to your Node: `echo "export NODE_BINARY=$(command -v node)" > ios/.xcode.env.local`. |
| Xcode: `…/src/x.xtr.ts:2:17: error: TSNxxx …` | The file is outside the subset: follow the `help:` page. Metro shows the same error in development. |
| Metro: `ERR_REQUIRE_ESM`, `require() of ES Module` or `Unexpected token 'export'` from `xtrjs/…` | Node older than 22.18 (in your shell for development, in `ios/.xcode.env(.local)` for Release builds). |
| A subset error does not show in Metro, or an old XTR behaviour persists | Metro's cache: restart it with `npx react-native start --reset-cache`. |
| Release shows `implementation: js` and the log says `this build has no native code` | The configuration was built with `XTR_BUILD=never` (or is a Debug configuration with `auto`). |
| Release shows `implementation: js` and the log shows nothing from `[xtr]` | The `Xtr` native module is missing. CocoaPods: run `pod install`. SwiftPM: run `npx react-native spm update` (`xtr doctor` checks both). |
| Release shows `implementation: js` and the log says `kill switch on` | Launched with `-XTRDisabled YES` (iOS) or `debug.xtr.disabled` is set (Android). |
| Release shows `implementation: js` and a warning about another version of the file | The bundle and the native library were built from different versions of a `*.xtr.ts` file (for example a bundle built outside Xcode): build again from Xcode. |
| Xcode: `ld: library 'xtr_app' not found` | The XTR build phase did not run before linking: CocoaPods, run `pod install`; SwiftPM, run `npx react-native spm update`. |
| App shows `"ExampleApp" has not been registered` in Debug | It loaded another bundle (another app's Metro on 8081): see *Another port* in step 5. |
| `ReferenceError: f64 is not defined` in Jest | `xtrjs/babel` is not in `babel.config.js`: run `npx xtr init`. |
| `ReferenceError: i32 is not defined` in Vitest | add the `xtrjs/vitest` plugin to `vitest.config.ts` (see [Vitest](#vitest)). |
| Metro, Jest or Vitest: `the XTR prelude is used outside a *.xtr.ts file` and `TSN150` (`i32()` or `f64()` exists only in `*.xtr.ts` files) | A normal file (`App.tsx`, a test…) calls or references `i32`/`f64`; TypeScript accepts it because the prelude is global, but at run time it would be `ReferenceError: i32 is not defined`. Use `Math.trunc(x)` or `x \| 0` (for `f64(x)`, the number itself), `import { i32, f64 } from 'xtrjs/runtime'`, or move the code into a `*.xtr.ts` file ([TSN150](errors/TSN150.md)). Types (`x: i32`) are fine. |
| `ReferenceError: i32 is not defined` (or `f64`) at run time in a normal file | The same as the row above, in an app without `xtrjs/babel` in `babel.config.js` (and without `withXtr`): run `npx xtr init`, and fix the file as above. |
| `tsc` errors in `ios/build/generated/autolinking/libs/…` (SwiftPM apps) | Not XTR: React Native's SwiftPM setup links library sources under `ios/build`, and the template's `tsconfig.json` does not exclude it. Add `"ios/build"` to `exclude`. |
| Metro error `TSN042` does not appear but the Release build reports it | Two files export the same name; Metro checks one file at a time. Rename one. |
| `npx xtr init` says `babel.config.js: needs a manual change` | Your config is not a plain object: add `'xtrjs/babel'` to its `plugins` by hand. |
| Expo: `npx xtr doctor` says `Android NDK: 28.2.13676358 (React Native's default, used by Expo) is not installed` | Set the installed NDK (28 or newer) in the config plugin: `["xtrjs", { "android": { "ndkVersion": "<version>" } }]`, then `npx expo prebuild` (see [Config plugin options](#config-plugin-options)). |
| Expo: Gradle says `NDK at …/ndk/28.2.13676358 did not have a source.properties file` | Same as the row above: that NDK is not (fully) installed. |
| Expo: `implementation: js` in a Release build from EAS, or the EAS build fails with `Rust (cargo) was not found` | EAS images have no Rust: see [EAS Build](#eas-build). |
| Expo Go shows `implementation: js` | Expected: Expo Go cannot load native code. Use a development build. |

## Tested with

React Native **0.89.0** on the iOS simulator (Xcode 27.2, Node 26, CocoaPods 1.16.2, Rust 1.100), with two new apps: one with CocoaPods (`--skip-spm`) and one with Swift Package Manager (the default). In both, Debug runs JavaScript with no Rust step, Release runs native code with the same results, editing a `*.xtr.ts` file and building Release again picks up the change without `pod install`, `-XTRDisabled YES` falls back to JavaScript, a subset error shows in Metro and fails the Release build, and `tsc --noEmit` and Jest pass.

Android: React Native **0.89.0** on the Pixel 10 emulator (Android 17, arm64, 16 KB pages; Gradle 9.4.1, JDK 25, NDK 30.0.16248370, cargo-ndk 4.1.2). Debug runs JavaScript with no Rust step; Release runs native code with the same result and logs `[xtr] global.__xtr installed (1 function)`; Release links the Rust code for the four ABIs; editing a `*.xtr.ts` file and building Release again picks up the change; `debug.xtr.disabled 1` falls back to JavaScript; `XTR_BUILD=never` builds without native code; a missing Rust target and a subset error fail the Release build with the messages above; Metro shows the subset error; Jest and `tsc --noEmit` pass.

Expo: SDK **59.0.0** (React Native 0.89.0, Hermes), `blank-typescript` template, on the same iOS simulator and Android emulator: `npx xtr init` + `npx expo prebuild` with no other change; Debug (`expo run:ios`, `expo run:android`) runs JavaScript; Release (`expo run:ios --configuration Release`, `./gradlew assembleRelease`) runs native code; both kill switches fall back to JavaScript; Expo Go 59 runs the app as JavaScript without errors; `npx expo prebuild --clean` followed by a Release build still runs native code. Not tested: EAS Build.

Expo SDK **58** (React Native 0.88.1, Hermes, New Architecture) in a real app: a pnpm monorepo whose `*.xtr.ts` files live in a workspace package the app depends on, with `app.config.ts`, Expo Router, Jest (`jest-expo`) and Vitest. `npx xtr init` + `npx expo prebuild`; three files with four exported functions (a street-routing search, a trip search and a geometry kernel) built in Release on the iOS simulator and on the Android emulator (NDK 30 through `android.ndkVersion`), with results identical to the JavaScript version on the app's real data.

## Next: stores

To keep state in native code and re-render React components when it changes, see [Stores](store.md), and [when not to use one](store-when-not.md).
