# Contributing to XTR

Thanks for wanting to help. You don't need to know the compiler to start: a good bug report or a clearer sentence in the
docs is a real contribution.

XTR is in **public beta**, so the language subset, the generated code and the setup can still change between releases.

**You will learn**

- How to report a bug
- What to work on
- How to set up the repository and try your change
- What a pull request needs

## Report a bug

[Open an issue](https://github.com/xtrjs/xtrjs/issues/new/choose) with the bug form. The most useful report has:

- a `*.xtr.ts` file, as small as possible;
- what JavaScript (Debug) gives and what native (Release) gives;
- the output of `npx xtr doctor`.

**A result that differs between Debug and Release is always a bug.** The compiler must reject any code whose native
result is not exactly the JavaScript (Hermes) one, so report it even if the difference looks small.

Found a security problem? Don't open an issue: report it privately, as [SECURITY.md](SECURITY.md) explains.

## Find something to work on

- **Error pages marked *pending*** in [error codes](docs/errors/README.md) are features that are not implemented yet.
  They are a good place to start.
- **The [roadmap](docs/roadmap.md)** lists the rest of what is pending.
- **The documentation:** if a page confused you, fix it or tell us where you got lost.

For a larger change (a new language feature, a new API, a change in how data crosses between JavaScript and native),
open an issue first. That way we agree on the approach before you write the code.

## Set up the repository

You need Node 22.18 or newer and Rust (`cargo`).

```sh
git clone https://github.com/xtrjs/xtrjs.git
cd xtrjs
npm install
npm install --prefix examples/rn-bench --ignore-scripts   # React Native headers, Metro and Babel used by the tests
npm test
```

For the iOS parts you also need Xcode (and CocoaPods only if the app you try uses it). For the Android parts you need
the Android SDK, NDK 28 or newer, JDK 17 or newer and [cargo-ndk](https://github.com/bbqsrc/cargo-ndk).

You don't need all of that to start. A test that needs a tool you don't have (the NDK, cargo-ndk, Hermes from the React
Native cache) is skipped and says why. CI has all of them, so every test runs there.

`npm run bench` compares Node (V8) with native Rust on 1M values.

## Try your change in a real app

Build the package and install it in your app:

```sh
npm run pack:local                                   # dist/xtrjs-<version>-local.<date>.tgz
cd /path/to/app && npm install /path/to/xtrjs/dist/xtrjs-*.tgz
```

## Open a pull request

Fork the repository, create a branch and open the pull request against `main`. Before you do, check that:

- it covers **one topic**, and has tests;
- a **new language feature** has tests that compare the JavaScript and the generated Rust on ordinary and extreme
  inputs, as the existing ones do;
- a change to **what the compiler accepts or rejects** updates [JavaScript support](docs/js-support.md) and, for a new or
  changed error code, its page in [error codes](docs/errors/README.md);
- a change that can affect **speed** between JavaScript and native comes with before and after numbers (see the
  [measurement notes](docs/measurements));
- you added a line to the `Unreleased` section of [CHANGELOG.md](CHANGELOG.md);
- documentation and code comments are in English.

### What CI checks

Every pull request must pass these checks before it is merged:

| Job | What it runs |
|---|---|
| Linux tests | Everything that doesn't need a Mac: the compiler, its error messages, the generated Rust against JavaScript, Babel and Metro |
| macOS tests | The tests that compare with the real Hermes engine, and the ones that need Xcode or the Android build |
| Documentation site | The site builds and its links work |
| Package tarball | The package installs and `xtr` runs from it |

**You don't choose where a new test runs.** A test that imports `tests/hermes.ts` goes to macOS, and any other goes to
Linux. If yours needs Apple's tools (`xcrun`, `lipo`, CocoaPods) without Hermes, add its name to `APPLE` in
[scripts/test-files.mjs](scripts/test-files.mjs).

**A skipped test fails CI.** On your machine it is fine to skip a test because a tool is missing. In CI it usually means that
the test is on the wrong system, and the message names it.

**The macOS job can wait a while.** GitHub is sometimes short of Macs and cancels a job that waits about 15 minutes. CI
starts it again by itself, up to 8 attempts, so you don't need to do anything.

To run the same tests as one of the jobs:

```sh
npm test -- $(node scripts/test-files.mjs linux)    # or macos
```

## Where things are

| Path | What is in it |
|---|---|
| `packages/xtrjs/src` | The compiler, the `xtr` command (`init`, `doctor`, `build`, `compile`, `symbolicate`), the Babel plugin (`babel.cjs`) and the Metro integration (`metro/`) |
| `packages/xtrjs/types` | The prelude (`i32`, `f64`) and the JavaScript versions of `f64()` and `i32()` |
| `packages/xtrjs/cpp` | The fixed C ABI, the JSI installer, the `Xtr` TurboModule and the stub, shared by iOS and Android |
| `packages/xtrjs/ios`, `packages/xtrjs/Xtr.podspec` | The iOS installer, the Xcode build phase and the pod |
| `packages/xtrjs/android` | The Android library (Gradle, CMake, `XtrPackage`) |
| `packages/xtrjs/spm` | The React Native SwiftPM autolinking plugin |
| `examples/kernels` | Sample functions (`ema`, `rsi`, `i32ops`) used by the tests and benchmarks |
| `examples/rn-bench` | The React Native benchmark app (JavaScript against native) |
| `benchmarks` | Node and Hermes benchmarks |
| `docs`, `docs-site` | The documentation and its website |
| `tests` | The test suite (`npm test`) |

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
