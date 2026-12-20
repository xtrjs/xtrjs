# Contributing to XTR

Thanks for helping. XTR is in **public beta**: the language subset, the generated code and the integration can still
change between releases.

## Before you start

- **Bugs:** open an issue with the bug form. The most useful report has a `*.xtr.ts` file as small as possible, what
  JavaScript (Debug) gives and what native (Release) gives, and the output of `npx xtr doctor`.
- **A result that differs between Debug and Release is always a bug.** The compiler must reject any code whose native
  result is not exactly the JavaScript (Hermes) one, so report it even if the difference looks small.
- **Larger changes** (a new language feature, a new API, a change in the boundary): open an issue first, so we can
  agree on the approach before you write the code. [docs/roadmap.md](docs/roadmap.md) lists what is pending, and the
  [error pages](docs/errors/README.md) marked *pending* are features not implemented yet: good places to start.

## Development setup

Requirements: Node ≥ 22.18 and Rust (`cargo`). For the iOS parts: Xcode (and CocoaPods only if the app you try uses it). For the Android parts: the Android SDK, NDK 28
or newer, JDK 17 or newer and [cargo-ndk](https://github.com/bbqsrc/cargo-ndk).

```sh
npm install
npm install --prefix examples/rn-bench --ignore-scripts   # React Native headers, Metro and Babel used by the tests
npm test
```

Tests that need a tool you do not have (the NDK, cargo-ndk, Hermes from the React Native cache) are skipped and say why.
CI runs the whole suite on macOS with the iOS and Android toolchains.

To try a change in a real app, build the tarball and install it there:

```sh
npm run pack:local                                   # dist/xtrjs-<version>-local.<date>.tgz
cd /path/to/app && npm install /path/to/xtrjs/dist/xtrjs-*.tgz
```

## Pull requests

- One topic per pull request, with tests. A new language feature needs tests that compare the JavaScript and the
  generated Rust on ordinary and extreme inputs, as the existing ones do.
- A change to what the compiler accepts or rejects updates [docs/js-support.md](docs/js-support.md) and, for a new or
  changed error code, its page in [docs/errors](docs/errors/README.md).
- A change that can affect speed across the boundary comes with before and after numbers (see
  [docs/measurements](docs/measurements)).
- Add a line to the `Unreleased` section of [CHANGELOG.md](CHANGELOG.md).
- Documentation and code comments are in English.

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
