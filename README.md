# XTR

[![CI](https://github.com/xtrjs/xtrjs/actions/workflows/ci.yml/badge.svg)](https://github.com/xtrjs/xtrjs/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/xtrjs/xtrjs?include_prereleases&label=release)](https://github.com/xtrjs/xtrjs/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Hire me](https://img.shields.io/badge/hire%20me-available-2ea44f)](https://www.linkedin.com/in/juanpaternina/)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-ffdd00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/juanpaternina)

XTR compiles a typed subset of TypeScript to Rust and exposes it to React Native through JSI.

**Documentation: [xtrjs.github.io/xtrjs](https://xtrjs.github.io/xtrjs/)**

You write hot, CPU-bound code (indicators, signal processing, numeric kernels) in files named `*.xtr.ts`. They are valid TypeScript, so during development they run as plain JavaScript in Hermes, with Fast Refresh and the debugger. In a Release build each exported function is replaced by its native Rust version, with an automatic fallback to the JavaScript version.

[![88-second video. Heavy logic is slow in React Native and the usual fix is writing a native module in Swift and Kotlin; with XTR you keep writing TypeScript in *.xtr.ts files, which run as JavaScript in Debug and as native Rust in Release. 100 runs of one trip search in Praça take 3.04 s in JavaScript and 0.29 s with XTR. Sorting and filtering 100,000 items is 14 to 30 times faster (Hermes on a Mac), and async exports run off the JavaScript thread. Then the four steps to add it to an app.](docs/video/xtr-intro.gif)](docs/video/xtr-intro.mp4)

```ts
// src/add.xtr.ts
export function add(a: number, b: number): number {
  return a + b;
}
```

```ts
// anywhere in the app
import { add } from './add.xtr';
```

Adding it to an app takes three steps (see [Getting started](docs/getting-started.md)):

```sh
npm install /path/to/xtrjs/dist/xtrjs-*.tgz   # no release yet: build it with `npm run pack:local` in a clone of this repo
npx xtr init        # babel.config.js, tsconfig.json, .gitignore, the ESLint plugin (and `spm update` for SwiftPM apps)
# then build the app in Release (Xcode, or `npx react-native run-android --mode release`)
```

## Status

**Public beta.** No release is published yet and the package is not on the npm registry: [build the tarball from a clone](docs/getting-started.md#1-get-the-package). [Releases](https://github.com/xtrjs/xtrjs/releases) with a tarball to install with npm will come. The language subset, the generated code and the setup can still change between beta releases (see [CHANGELOG.md](CHANGELOG.md) and [versions](docs/releasing.md)). Bug reports are very welcome, above all a result that differs between Debug and Release.

- **iOS:** works. Verified on the simulator with React Native 0.89.0 using CocoaPods and using Swift Package Manager (the latter relies on React Native's SwiftPM plugin contract, which React Native marks as *preview/unstable*); earlier versions were verified with 0.88.1 on a device. New Architecture (bridgeless) and Hermes.
- **Android:** works. Verified on the emulator with React Native 0.89.0 (New Architecture, Hermes). Needs **NDK 28 or newer** (tested with 30.0.16248370), set as `ndkVersion` in `android/build.gradle`: React Native 0.89's prebuilt libraries need NDK 28's C++ runtime (see [Requirements](docs/getting-started.md#requirements)).
- **Expo:** SDK 58 and 59 (React Native 0.88 and 0.89) with development builds, also in pnpm monorepos: `npx xtr init` adds the `xtrjs` config plugin, then `npx expo prebuild`. Expo Go runs everything as JavaScript; EAS Build needs Rust on the build machine (not tested). See [Expo](docs/getting-started.md#expo).

## In a real app

[Praça](https://getpraca.app), the city app of Covilhã, Portugal (live bus arrivals and journey planning, on iPhone and Android), is the test bed: an experimental port of its core to XTR (walking routes, trip search, placing stops on a line), not the version in the stores, runs trip search about 9× and walking 7–9× faster than the same code in Hermes, with identical results (iOS simulator and Android emulator). See the [case study](docs-site/pages/performance/praca.md) and the [measurements](docs/measurements/praca-device-2026-12-13.md).

![Bar chart of Praça's core in milliseconds. Walking ×200: 265 ms in JavaScript against 28.4 ms native on the iOS simulator, 191 against 26.6 on the Android emulator. Trip search, weekday, 120 calls: 2,345 against 266 ms on the iOS simulator, 2,043 against 225 on the Android emulator.](docs/charts/praca.svg)

## Performance

Native code is much faster at the work itself, but every call also crosses the JSI boundary, and some values are copied element by element when they cross: small calls and copied data can make an export slower than the same function in JavaScript. Measured on a physical iPhone 16 and a physical moto g8 plus ([device round](docs/measurements/devices-2026-12-13.md)); read [when it pays off](docs-site/pages/performance/index.md) and [crossing the boundary](docs/boundary.md) before moving a function.

![Bar chart, log scale: how many times faster native code is than Hermes on a physical iPhone 16 and a physical moto g8 plus. The work itself (ema, rsi, a number loop, Map.groupBy, a record update with spread) is 23 to 94 times faster natively and JSON.stringify a little faster; typed JSON.parse is slower natively. An almost empty call and number, record and string arrays copied in are slower natively; ema over 16 elements is close to even.](docs/charts/phones.svg)

## What it does

- **One package, `xtrjs`:** the Babel plugin (`xtrjs/babel`), the ESLint plugin (`xtrjs/eslint`), the `xtr` command (`init`, `doctor`, `build`, `compile`, `symbolicate`), the types (`xtrjs/types`), the iOS pod (autolinked, no Podfile line), the SwiftPM autolinking plugin and the Android library (autolinked). `xtrjs/metro` (`withXtr`) is still available as an alternative to the Babel plugin.
- **Compiler:** checks each file with the TypeScript checker in strict mode plus the subset rules, and emits a Rust crate with a fixed C ABI: a registration table that lists every exported function with its signature.
- **Same results in JavaScript and native:** the subset only accepts code whose meaning is identical in both (for example `i32` arithmetic must be written as `(a + b) | 0`). The test suite compares JavaScript and the generated Rust on random and extreme inputs.
- **Babel plugin** (`xtrjs/babel`): validates `*.xtr.ts` files (errors appear in Metro and on the red screen with file, line, column and code) and, in Metro bundles, wraps each export so that it uses the native function only if the app was built with it from the same version of the file (SHA-256 fingerprint), and JavaScript otherwise. Debug builds have no native code by default, so they run JavaScript. Jest runs the plain JavaScript and needs no setup.
- **ESLint plugin** (`xtrjs/eslint`): the editor shows every compiler error of a `*.xtr.ts` file while you type (the same diagnostics as the build, computed by the compiler), flags `i32`/`f64` outside `*.xtr.ts` files, where they do not exist at run time, and warns about exports that copy more across the boundary than the work they do ([boundary.md](docs/boundary.md)). ESLint 8 (`.eslintrc`, the React Native template) and flat config (ESLint 8.57, 9 and 10). See [Editor and lint](docs/getting-started.md#editor-and-lint).
- **Xcode build phase and Gradle task:** Release builds compile the `*.xtr.ts` files with cargo (iOS: for the SDK and architectures being built; Android: with cargo-ndk for the ABIs in `reactNativeArchitectures`). Debug builds need no Rust. `XTR_BUILD=always|never|auto` overrides it (`always` runs native code in Debug too). If a build needs Rust and it is missing, the build fails with the fix.
- **Generic native glue:** a fixed JSI installer reads the registration table and installs `global.__xtr`, without changes to your `AppDelegate` or `MainApplication` (on iOS and Android, through a C++ TurboModule `Xtr` whose synchronous `install()` the bundle calls). Adding files or exports never needs `pod install` again.
- **Kill switch:** launching the app with `-XTRDisabled YES` (iOS) or `adb shell setprop debug.xtr.disabled 1` (Android) skips the native install and everything runs in JavaScript.
- **Stores:** state kept in native code that re-renders React components when it changes, with keyed tables and saving to a file (see [docs/store.md](docs/store.md) and [when not to use one](docs/store-when-not.md)).
- **Zero-copy arrays:** `Float64Array`/`Int32Array` arguments are read in place; returned arrays are wrapped without copying.

## Limits

Be aware of these before using it:

- The language is a subset of TypeScript, kept to what gives the same result natively as in JavaScript: numbers (`f64`, `i32`), booleans, strings, typed arrays, `Array`, `Map`, `Set`, records, tuples, unions, enums, classes (also custom error classes), closures, generics, `Date`, `Intl` (asked to the runtime), `JSON`, `try`/`catch`/`throw` and exported `async` functions. Out for now or by design: RegExp, objects with dynamic keys (`Record<string, T>`: use `Map`), `BigInt`, generators and the iterator protocol, `Symbol`/`Proxy`/`Reflect`, `eval`, DOM/Web APIs and module state (top-level `let`). Every feature is listed in [docs/js-support.md](docs/js-support.md); see also [docs/language.md](docs/language.md) and the [error pages](docs/errors/README.md).
- Functions do not cross the boundary: exported functions cannot take or return JavaScript callbacks, and `await` works only on XTR `async` functions, `Promise.all` of them and a `setTimeout` timer, not on JavaScript promises.
- Typed arrays cross without copying, but `Array`, `Map`, `Set`, records and strings are converted on every call (and changed parameters are written back): see [docs/boundary.md](docs/boundary.md) before exporting functions that take large data.
- Synchronous exports run on the JavaScript thread; `async` exports run on worker threads.
- A few behaviours differ and are documented (writing out of range or leaving holes throws natively, the depth of very deep recursion, error messages under Node or Jest…): see [Known differences](docs/language.md#known-differences-between-javascript-and-native).
- One Rust static library per app: all `*.xtr.ts` files compile into one crate, so exported names must be unique across files.
- Intel simulators run JavaScript unless the `x86_64-apple-ios` Rust target is installed.
- After adding the Babel plugin or updating XTR, restart Metro once with `--reset-cache` (Metro's cache does not track Babel plugins).
- Swift Package Manager support depends on a React Native contract marked preview/unstable.

## Repository layout

| path | what |
|---|---|
| `packages/xtrjs/src` | compiler, `xtr` CLI (`init`, `doctor`, `build`, `compile`, `symbolicate`), Babel plugin (`babel.cjs`) and Metro integration (`metro/`) |
| `packages/xtrjs/types` | prelude (`i32`, `f64`) and the JavaScript shims of `f64()`/`i32()` |
| `packages/xtrjs/cpp` | fixed C ABI, JSI installer, the `Xtr` TurboModule and the stub, shared by iOS and Android |
| `packages/xtrjs/ios`, `packages/xtrjs/Xtr.podspec` | iOS installer, Xcode build phase and the pod |
| `packages/xtrjs/android` | Android library (Gradle, CMake, `XtrPackage`) |
| `packages/xtrjs/spm` | React Native SwiftPM autolinking plugin |
| `examples/kernels` | sample kernels (`ema`, `rsi`, `i32ops`) used by the tests and benchmarks |
| `examples/rn-bench` | React Native benchmark app (JS vs native) |
| `benchmarks` | Node and Hermes benchmarks |
| `docs` | [getting started](docs/getting-started.md), [language](docs/language.md), [stores](docs/store.md) and [when not to use one](docs/store-when-not.md), [crossing the boundary](docs/boundary.md), [errors](docs/errors/README.md), [measurement notes](docs/measurements) |
| `tests` | test suite (`npm test`) |

## Development

Requirements: Node ≥ 22.18, Rust (`cargo`), for the iOS parts Xcode (and CocoaPods only if the app uses it), and for the Android parts the Android SDK, NDK 28 or newer, JDK 17 or newer and cargo-ndk.

```sh
npm install
npm install --prefix examples/rn-bench --ignore-scripts   # React Native headers, Metro and Babel used by the tests
npm test             # compiler, FFI/registry, Babel and Metro (real APIs), build phase, init, doctor
npm run pack:local   # dist/xtrjs-<version>-local.<date>.tgz
npm run bench        # Node (V8) vs native Rust on 1M values
```

## Contributing

Issues and pull requests are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) first. Error pages marked *pending* describe features that are not implemented yet and are good places to start. Report security problems privately (see [SECURITY.md](SECURITY.md)).

## License

[MIT](LICENSE).
