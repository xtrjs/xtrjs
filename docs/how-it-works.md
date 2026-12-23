# How XTR works

XTR compiles a typed subset of TypeScript to Rust and exposes it to React Native through JSI. You do not need this page to use it. Read it when you want to know what happens in your build.

## The core rule

**Native code gives exactly the result JavaScript gives, or the compiler rejects the code and says why.**

Every construct the subset accepts has the same meaning in JavaScript (Hermes) and in the generated Rust: numbers are IEEE doubles with JavaScript's `%`, `-0` and `NaN`; strings are UTF-16; `Map` keeps insertion order; errors have JavaScript's classes and Hermes's messages. Where the compiler cannot guarantee that, it stops with a `TSN` code that has a page in the [error reference](errors/README.md) and a fix in the message. A few differences cannot be ruled out by the compiler; they are listed in [Known differences](language.md#known-differences-between-javascript-and-native).

The test suite compares the JavaScript version and the native version of the same files on random and extreme inputs, on the host and on devices ([measurement notes](measurements)).

## What it is for, and what it is not for

- **For:** loops over typed arrays, numeric kernels, search over data kept in an exported class, parsing text into typed records, work long enough to move off the JavaScript thread with an `async` export.
- **Not for:** React components (they stay in JavaScript and call XTR functions), phone features such as the camera or location (use React Native's modules and pass the data in), or many tiny calls that each copy arrays of objects. See [Decisions](../docs-site/pages/decisions/index.md) and [when it pays off](../docs-site/pages/performance/index.md).

## Debug and Release

| | what runs | needs Rust |
|---|---|---|
| **Debug** (Metro, Fast Refresh) | the file as JavaScript in Hermes | no |
| **Release** | each export replaced by its native version, if the native library was built from the same version of the file | yes, on the build machine |
| **Release, fallback** | the JavaScript version (the file changed after the build, the kill switch, Expo Go) | — |
| **Jest, Vitest** | the file as JavaScript | no |

The choice is made per file (and the files it imports) by comparing a SHA-256 fingerprint compiled into the native library with the bundle's. `XTR_BUILD=always` runs native code in Debug too: see [Native code in Debug](#native-code-in-debug). To find out what runs and how to debug it, see [Debugging](debugging.md).

## The pieces

- **One package, `xtrjs`:** the Babel plugin (`xtrjs/babel`), the ESLint plugin (`xtrjs/eslint`), the `xtr` command (`init`, `doctor`, `build`, `compile`, `symbolicate`), the types (`xtrjs/types`), the iOS pod (autolinked, no Podfile line), the SwiftPM autolinking plugin and the Android library (autolinked). `xtrjs/metro` (`withXtr`) is still available as an alternative to the Babel plugin.
- **Compiler:** checks each file with the TypeScript checker in strict mode plus the subset rules, and emits a Rust crate with a fixed C ABI: a registration table that lists every exported function with its signature.
- **Babel plugin** (`xtrjs/babel`): validates `*.xtr.ts` files (errors appear in Metro and on the red screen with file, line, column and code) and, in Metro bundles, wraps each export so that it uses the native function only if the app was built with it from the same version of the file, and JavaScript otherwise.
- **ESLint plugin** (`xtrjs/eslint`): the editor shows every compiler error while you type. See [Editor and lint](tooling.md#editor-and-lint).
- **Xcode build phase and Gradle task:** Release builds compile the `*.xtr.ts` files with cargo (iOS: for the SDK and architectures being built; Android: with cargo-ndk for the ABIs in `reactNativeArchitectures`). If a build needs Rust and it is missing, the build fails with the fix.
- **Generic native glue:** a fixed JSI installer reads the registration table and installs `global.__xtr`, without changes to your `AppDelegate` or `MainApplication` (on iOS and Android, through a C++ TurboModule `Xtr` whose synchronous `install()` the bundle calls). Adding files or exports never needs `pod install` again.
- **Stores:** state kept in native code that re-renders React components when it changes, with keyed tables and saving to a file. See the [store reference](store.md).
- **Zero-copy arrays:** `Float64Array`/`Int32Array` arguments are read in place; returned arrays are wrapped without copying. See [Crossing the boundary](boundary.md).

### How it is installed

iOS and Android install the native functions the same way. XTR registers a native module named `Xtr` (a C++ TurboModule, registered when the app starts: from `+load` on iOS, from `JNI_OnLoad` of `libxtr.so` on Android). The production bundle calls its synchronous `install()` the first time a `*.xtr.ts` module is evaluated, which creates `global.__xtr` in that JavaScript runtime. If the module is missing, the build has no native code, or the kill switch is on, `install()` installs nothing and every `*.xtr.ts` uses its JavaScript version. It is tried once per runtime (a reload creates a new one).

So `global.__xtr` does not exist until the first `*.xtr.ts` module has been evaluated, and Release bundles use Metro's inline requires, which evaluate a module where its import is first *used*, not where it is written. Code that reads `global.__xtr` itself (like the check of the demo in [Setup in detail](getting-started.md#4-write-a-xtrts-file)) must use an import from a `*.xtr.ts` file first; otherwise it sees `undefined` and reports `js` even though the import is the native function. Calling the imported functions needs nothing special.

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

The demo's screen shows `implementation: js` with the same value, and the log shows `[xtr] kill switch on: global.__xtr is not installed; using JavaScript`. The bundle identifier of a new app is `org.reactjs.native.example.<AppName>`; check yours in Xcode (target › General) if you changed it.

**Android.** The equivalent of `-XTRDisabled YES` is a system property, read each time the app starts:

```sh
adb shell setprop debug.xtr.disabled 1      # restart the app: everything runs in JavaScript
adb shell setprop debug.xtr.disabled 0      # back to native (also reset by rebooting the device)
```

Logcat (`adb logcat -s xtr`) shows `[xtr] kill switch on: global.__xtr is not installed; using JavaScript`.

## How the plugin chooses JavaScript or native code

The Babel plugin has two modes. In `js` mode it validates the file and leaves the code as is (plus the local `f64()`/`i32()`). In `native` mode it also wraps each export so that it uses `global.__xtr.<name>` when the native function was built from the same version of the file (a SHA-256 fingerprint compiled into the library), and the JavaScript function otherwise.

It picks the mode like this:

1. The plugin option `mode: 'js' | 'native'` (`plugins: [['xtrjs/babel', { mode: 'native' }]]`) wins.
2. A bundler (Metro, or a caller that says `isDev`) gets `native`, in development and in production. Whether native code actually runs is decided by the app build (`XTR_BUILD`): a Debug build with `auto` has no native code, so every export uses JavaScript.
3. Anywhere else (Jest, other tools) only Babel's `production` environment means `native`.

Both modes produce the same results; `native` only lets the native function be used when the app has it.

## Limits

Be aware of these before using it:

- The language is a subset of TypeScript, kept to what gives the same result natively as in JavaScript: numbers (`f64`, `i32`), booleans, strings, typed arrays, `Array`, `Map`, `Set`, records, tuples, unions, enums, classes (also custom error classes), closures, generics, `Date`, `Intl` (asked to the runtime), `JSON`, `try`/`catch`/`throw` and exported `async` functions. Out for now or by design: RegExp, objects with dynamic keys (`Record<string, T>`: use `Map`), `BigInt`, generators and the iterator protocol, `Symbol`/`Proxy`/`Reflect`, `eval`, DOM/Web APIs and module state (top-level `let`). Every feature is listed in [js-support.md](js-support.md); see also [language.md](language.md) and the [error pages](errors/README.md).
- Functions do not cross the boundary: exported functions cannot take or return JavaScript callbacks, and `await` works only on XTR `async` functions, `Promise.all` of them and a `setTimeout` timer, not on JavaScript promises.
- Typed arrays cross without copying, but `Array`, `Map`, `Set`, records and strings are converted on every call (and changed parameters are written back): see [boundary.md](boundary.md) before exporting functions that take large data.
- Synchronous exports run on the JavaScript thread; `async` exports run on worker threads.
- A few behaviours differ and are documented (writing out of range or leaving holes throws natively, the depth of very deep recursion, error messages under Node or Jest…): see [Known differences](language.md#known-differences-between-javascript-and-native).
- One Rust static library per app: all `*.xtr.ts` files compile into one crate, so exported names must be unique across files.
- Intel simulators run JavaScript unless the `x86_64-apple-ios` Rust target is installed.
- After adding the Babel plugin or updating XTR, restart Metro once with `--reset-cache` (Metro's cache does not track Babel plugins).
- Swift Package Manager support depends on a React Native contract marked preview/unstable.
