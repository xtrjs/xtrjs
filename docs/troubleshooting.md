# Troubleshooting

Start with `npx xtr doctor`. It checks your setup and prints a fix for each problem.

## Symptoms

| symptom | cause and fix |
|---|---|
| Anything below you cannot place | Run `npx xtr doctor`: it checks Node, Rust, the iOS and Android targets, the Android SDK, NDK, cargo-ndk and Java, and the app setup, and prints a fix for each problem. |
| Gradle: `error: XTR: the Rust targets … are not installed` | `rustup target add` the targets it lists, build fewer ABIs (`reactNativeArchitectures`), or `XTR_BUILD=never`. |
| Gradle: `error: XTR: cargo-ndk is not installed` | `cargo install cargo-ndk`. |
| Gradle: `Execution failed for task ':xtrjs:xtrBuildRelease'` with no `error: XTR:` line | Gradle could not start Node: set `nodeExecutableAndArgs` in the `react {}` block of `android/app/build.gradle`, or start Android Studio from a shell that has `node` in its `PATH`. |
| Release shows `implementation: js` but the log says `[xtr] global.__xtr installed` | The code that checks reads `global.__xtr` before using any import from a `*.xtr.ts` file, so the module was not evaluated yet (see [How it is installed](how-it-works.md#how-it-is-installed)); same on iOS and Android. The imports themselves are native. |
| Android Release shows `implementation: js` | Check `adb logcat -s xtr`: `kill switch on` (`adb shell setprop debug.xtr.disabled 0`), or `this build has no native code` (`XTR_BUILD=never`, or a debug variant). |
| Android app crashes at start with `cannot locate symbol "__cxa_init_primary_exception"` in `libfbjni.so` | Not XTR: the app is built with an NDK older than 28 (`ndkVersion` in `android/build.gradle`). Install NDK 28 or newer and set `ndkVersion` to it (see [Requirements](getting-started.md#requirements)). |
| Gradle: `NDK not configured` or `NDK at …/ndk/<version> did not have a source.properties file` | The NDK in `ndkVersion` is not installed (or its folder is an incomplete install). Install it, or set `ndkVersion` to an installed NDK 28 or newer; `npx xtr doctor` names the one to use. |
| Xcode: `error: XTR: Rust (cargo) was not found` | Install Rust with rustup, or build without native code with `XTR_BUILD=never` (see [`XTR_BUILD`](how-it-works.md#when-to-compile-xtr_build)). |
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
| App shows `"ExampleApp" has not been registered` in Debug | It loaded another bundle (another app's Metro on 8081): see [Another port](#another-port). |
| `ReferenceError: f64 is not defined` in Jest | `xtrjs/babel` is not in `babel.config.js`: run `npx xtr init`. |
| `ReferenceError: i32 is not defined` in Vitest | add the `xtrjs/vitest` plugin to `vitest.config.ts` (see [Vitest](tooling.md#vitest)). |
| Metro, Jest or Vitest: `the XTR prelude is used outside a *.xtr.ts file` and `TSN150` (`i32()` or `f64()` exists only in `*.xtr.ts` files) | A normal file (`App.tsx`, a test…) calls or references `i32`/`f64`; TypeScript accepts it because the prelude is global, but at run time it would be `ReferenceError: i32 is not defined`. Use `Math.trunc(x)` or `x \| 0` (for `f64(x)`, the number itself), `import { i32, f64 } from 'xtrjs/runtime'`, or move the code into a `*.xtr.ts` file ([TSN150](errors/TSN150.md)). Types (`x: i32`) are fine. |
| `ReferenceError: i32 is not defined` (or `f64`) at run time in a normal file | The same as the row above, in an app without `xtrjs/babel` in `babel.config.js` (and without `withXtr`): run `npx xtr init`, and fix the file as above. |
| `tsc` errors in `ios/build/generated/autolinking/libs/…` (SwiftPM apps) | Not XTR: React Native's SwiftPM setup links library sources under `ios/build`, and the template's `tsconfig.json` does not exclude it. Add `"ios/build"` to `exclude`. |
| Metro error `TSN042` does not appear but the Release build reports it | Two files export the same name; Metro checks one file at a time. Rename one. |
| `npx xtr init` says `babel.config.js: needs a manual change` | Your config is not a plain object: add `'xtrjs/babel'` to its `plugins` by hand. |
| Expo: `npx xtr doctor` says `Android NDK: 28.2.13676358 (React Native's default, used by Expo) is not installed` | Set the installed NDK (28 or newer) in the config plugin: `["xtrjs", { "android": { "ndkVersion": "<version>" } }]`, then `npx expo prebuild` (see [Config plugin options](getting-started.md#config-plugin-options)). |
| Expo: Gradle says `NDK at …/ndk/28.2.13676358 did not have a source.properties file` | Same as the row above: that NDK is not (fully) installed. |
| Expo: `implementation: js` in a Release build from EAS, or the EAS build fails with `Rust (cargo) was not found` | EAS images have no Rust: see [EAS Build](getting-started.md#eas-build). |
| Expo Go shows `implementation: js` | Expected: Expo Go cannot load native code. Use a development build. |

## When the build or the app complains about your code

To see what an error looks like, take the `sum` function of [Setup in detail](getting-started.md#4-write-a-xtrts-file), add `const label = /x/;` as its first line and save. Metro reports the error with its code, position and help page, and the app shows it on the red screen:

```
 ERROR  XTR: /…/ExampleApp/src/sum.xtr.ts: the file is outside the XTR subset (1 error):
/…/ExampleApp/src/sum.xtr.ts:2:17 TSN008 regular expressions are not supported (no engine with the exact semantics of Hermes yet): use the string methods (indexOf, startsWith, includes, replaceAll…) or a loop over charCodeAt
  help: not supported yet — contributions welcome, see docs/errors/TSN008.md
> 2 |   const label = /x/;
    |                 ^ TSN008 regular expressions are not supported (no engine with the exact semantics of Hermes yet): use the string methods (indexOf, startsWith, includes, replaceAll…) or a loop over charCodeAt
    | help: not supported yet — contributions welcome, see docs/errors/TSN008.md
```

The help pages are in [docs/errors/](errors/README.md), also shipped in `node_modules/xtrjs/docs/errors/`. A Release build fails on the same error, shown in Xcode's issue navigator at the right line. Remove the line to continue.

## Another port

If port 8081 is taken by another app's Metro, start Metro on a free port and tell the app where it is with a launch argument. `run-ios --port` is not enough: the app can still ask port 8081 (and load the other app's bundle, which fails with `"ExampleApp" has not been registered`):

```sh
npx react-native start --port 8088
```

```sh
npx react-native run-ios --no-packager
xcrun simctl terminate booted org.reactjs.native.example.ExampleApp
xcrun simctl launch booted org.reactjs.native.example.ExampleApp -RCT_jsLocation localhost:8088
```

**Several simulators.** `booted` and `run-ios` pick one simulator; with more than one booted, pass `--udid <UDID>` to `run-ios` and the UDID instead of `booted` to `simctl` (`xcrun simctl list devices booted`).

On Android, start Metro with `--port 8088` and build the app for that port, then forward it to the emulator:

```sh
cd android && ./gradlew installDebug -PreactNativeDevServerPort=8088 && cd ..
adb reverse tcp:8088 tcp:8088
```

With Expo, see [Run](getting-started.md#run).

## Android 17 and Metro

A Debug app asks for the *nearby devices* (local network) permission the first time it starts. If it is denied, the app cannot reach Metro even with `adb reverse` and shows `Unable to load script`. Grant it again with `adb shell pm grant <your.package> android.permission.ACCESS_LOCAL_NETWORK`. This is Android, not XTR.
