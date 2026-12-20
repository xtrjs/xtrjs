# Crash reporting: Sentry, Crashlytics and Bugsnag with XTR

When native XTR code fails in your production app, the report should point at your `*.xtr.ts` file, not at generated
Rust. This page shows what XTR gives your crash reporter and how to set it up.

**You will learn**

- What an error thrown by native code looks like in your reports
- How to upload the symbols for native crashes (symbolicating means turning machine addresses back into names and lines)
- How to map a native frame back to your `*.xtr.ts` line

Two kinds of failure reach a crash reporter:

- **JavaScript errors thrown by native code**: a `throw new RangeError(…)` in your file, a custom error class, or an error
  JavaScript itself throws (`reduce` of an empty array, `toFixed(101)`, `x!` on `undefined`…). They reach your app as
  real JavaScript errors and are reported like any other. Their `stack` names the XTR function, the file and the line.
- **Native crashes**: what still kills the process in native code, such as running out of memory. The crash reporter's
  native SDK reports it with native frames. The Release build keeps line tables for the Rust code, so the frames can be
  symbolicated, and `npx xtr symbolicate` maps them back to the `*.xtr.ts` lines.

Rust panics are neither. XTR catches them, and they reach JavaScript as an `Error` whose message starts with
`Rust panic:`, without XTR frames (see [Errors](language.md#errors)).

## JavaScript errors from native code

You have nothing to set up for these.

### What you see

Say you have this file, `src/geometry.xtr.ts`:

```ts
function checkRadius(r: f64): void {
  if (r < 0) throw new RangeError('radius must be positive');   // line 5
}

export function areaOf(r: f64): f64 {
  checkRadius(r);                                                 // line 9
  return Math.PI * r * r;
}
```

Your app calls `areaOf(-1)`. In a Release build (native code), the error carries its XTR frames, innermost first, above
the frames Hermes adds:

```
RangeError: radius must be positive
    at checkRadius (src/geometry.xtr.ts:5:20)
    at areaOf (src/geometry.xtr.ts:9:3)
    at areaOf (native)
    at onPress (address at index.android.bundle:1:9876)
```

The class, `name` and `message` do not change: they are still the ones the JavaScript version gives. Only `stack` changes.

For comparison, where the file runs as JavaScript (Debug, or a build that fell back to JavaScript), Hermes gives bundle
frames, which the reporter maps to the file with the bundle's source map:

```
RangeError: radius must be positive
    at checkRadius (address at index.android.bundle:1:51234)
    at areaOf (address at index.android.bundle:1:51301)
    at onPress (address at index.android.bundle:1:9876)
```

And without XTR's frames, a Release build would give only the bridge's frame, so nothing would point at the file:

```
RangeError: radius must be positive
    at areaOf (native)
    at onPress (address at index.android.bundle:1:9876)
```

How to read the frames:

- **Frame names.** A function is named as in your file. A method is `Class.method`, and a getter or setter `get Class.x`
  or `set Class.x`. A constructor and the initializers of its fields are `Class`. A generic function is named without its
  type arguments (`first`, not `first<string>`). A callback (`xs.map((x) => …)`) counts as the function it is written in.
- **Which frames.** The first frame is where the error was created. Each frame after it is a call that the error passed
  through, in that function. `throw e` in a `catch` adds no frame: the error keeps the frames of where it was created, as
  in JavaScript. The frames stop at the exported function. Hermes's `at areaOf (native)` and the JavaScript callers follow
  unchanged. A very deep recursion keeps only the 64 innermost frames.
- **Paths.** Paths are relative to your app's root, the folder with `package.json` that `xtr build` compiles. They are the
  same on every machine, so the same error groups together across builds and CI runners.
- **Async exports.** An `async` export rejects with the same frames.
- **Custom error classes.** The JavaScript module recreates a custom error (`class InvalidStop extends Error`) with its own
  constructor. Its stack shows the XTR frames and then the native call; the frames of the module's internal error factory
  are left out.
- **Errors caught in native code** never reach JavaScript and cost nothing at the boundary.

### How Sentry, Crashlytics and Bugsnag read it

The frames use the format of Hermes and V8: `    at name (file:line:column)`, one per line, after the header `String(e)`.
Every JavaScript error reporter for React Native parses `error.stack` with that format:

- **Sentry** (`@sentry/react-native`) parses the XTR frames like any other frame: function `checkRadius`, file
  `src/geometry.xtr.ts`, line 5, column 20, in-app. Its `RewriteFrames` integration then rewrites the file name, as it
  does for every JavaScript frame:
  - A path with one folder is kept, with the prefix `app:///`: `src/geometry.xtr.ts` shows as
    `app:///src/geometry.xtr.ts`.
  - A path with two or more folders loses them: `src/geo/geometry.xtr.ts` shows as `app:///geometry.xtr.ts`. The line
    and the function name stay.
  - In an Expo app, the integration replaces the file of every JavaScript frame with the bundle's name
    (`app:///main.jsbundle` on iOS, `app:///index.android.bundle` on Android), XTR frames included. The function name
    stays, so read the XTR function from the frame.

  This is what the integration's code does (`rewriteframes.ts` in `@sentry/react-native`, read in December 2026); it was
  not checked against a Sentry project. No source map covers the XTR frames. Sentry groups an issue by its in-app
  frames, so an XTR error groups by its XTR functions. `at areaOf (native)` is kept as a frame with the file `native`.
- **Crashlytics** (`@react-native-firebase/crashlytics`, `recordError` or the global handler) and **Bugsnag**
  (`@bugsnag/react-native`) parse the same lines into file, line and function.

To check what your reporter receives, log an error's stack in a Release build:
`try { areaOf(-1); } catch (e) { console.log(e.stack); }`.

## Native crashes

### What can still crash natively

Very little. XTR turns JavaScript errors, out-of-range reads and [too-deep recursion](language.md#recursion) into
JavaScript errors, and catches Rust panics. What is left is an abort inside the Rust runtime, such as running out of
memory, or a panic while another panic is unwinding.

Your crash reporter's native SDK reports these: sentry-cocoa and sentry-native in `@sentry/react-native`, Crashlytics for
iOS and the Crashlytics NDK for Android, Bugsnag's iOS and NDK plugins. The report has native frames. Symbolicated, frames
of XTR code look like this (here, of a recursive function):

```
0  ExampleApp  xtr_out::tsn_with_site<f64>  (lib.rs:98)        ← inlined into the frame below
1  ExampleApp  xtr_out::deep         (lib.rs:3417)
2  ExampleApp  xtr_out::deep         (lib.rs:3417)
```

### Setting up Sentry

These are the steps of `@sentry/react-native` (`npx @sentry/wizard@latest -i reactNative` does them). Only the last step
of each list is about XTR.

**iOS**

1. The wizard adds an *Upload Debug Symbols to Sentry* build phase to the app target:
   `/bin/sh ../node_modules/@sentry/react-native/scripts/sentry-xcode-debug-files.sh`. It uploads the dSYMs (Apple's debug
   symbol files) of Release builds with `sentry-cli debug-files upload`. The app's dSYM already includes the XTR code.
2. Optional: `export SENTRY_INCLUDE_NATIVE_SOURCES=true` in `ios/.xcode.env`. This uploads the sources the dSYM names,
   including the generated `.xtr/crate/src/lib.rs`. Sentry then shows the code around each native frame, and that code
   includes the `/* xtr: … */` marks that name the `*.xtr.ts` line (see [Reading a native frame](#reading-a-native-frame)).

**Android**

1. `apply from: "../../node_modules/@sentry/react-native/sentry.gradle"` in `android/app/build.gradle` uploads the
   bundle's source maps (JavaScript errors).
2. For native symbols, add the Sentry Android Gradle plugin (`io.sentry.android.gradle`) and, in
   `android/app/build.gradle`:

   ```groovy
   sentry {
     uploadNativeSymbols = true
     includeNativeSources = true   // optional: lib.rs with its /* xtr: … */ marks
     autoInstallation { enabled = false }
   }
   ```

   It uploads the unstripped `.so` files of release builds, `libxtr.so` among them.

For Google Play's own crash reports (Android vitals), there is one more line: see
[Debug info in Release builds](#debug-info-in-release-builds).

**Crashlytics** reads the same files:

- **iOS.** Its *upload-symbols* run script uploads the app's dSYM, which already includes the XTR code.
- **Android.** `firebaseCrashlytics { nativeSymbolUploadEnabled true }` and the `uploadCrashlyticsSymbolFile<Variant>` task
  upload the unstripped libraries from `merged_native_libs`.

**Bugsnag**'s Gradle plugin (NDK symbols) and its dSYM upload work the same way.

**Checking locally, without uploading anything**

- **iOS: the dSYM has the XTR line tables.**

  ```sh
  dwarfdump --debug-line ExampleApp.app.dSYM | grep -m1 '.xtr/crate/src/lib.rs'
  ```

- **iOS: an address resolves to a line of lib.rs.** `-l` is the load address from the crash report, and the address is the
  frame's.

  ```sh
  atos -i -o ExampleApp.app.dSYM/Contents/Resources/DWARF/ExampleApp -l 0x100000000 0x100011bf8
  ```

- **Android: the unstripped .so has them.** `llvm-symbolizer` is the NDK's, in
  `$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/<host>/bin/`.

  ```sh
  llvm-dwarfdump --debug-line …/merged_native_libs/release/mergeReleaseNativeLibs/out/lib/arm64-v8a/libxtr.so | grep -m1 lib.rs
  llvm-symbolizer --obj=…/libxtr.so --inlining 0xa67e8
  ```

- **Either platform: what Sentry would accept.** If `sentry-cli` is installed, `sentry-cli debug-files check <file>` lists
  the debug information a file has. It reads locally and uploads nothing.

### Reading a native frame

A symbolicated native frame gives you a Rust function and a line of the generated `lib.rs`. To get back to your
`*.xtr.ts` line, paste the whole stack trace into `npx xtr symbolicate`. It takes a trace from Sentry, Crashlytics, `atos`
or `llvm-symbolizer`, and reads it from a file or from stdin:

```sh
$ pbpaste | npx xtr symbolicate          # in the app folder: uses .xtr/crate/src/lib.rs
1  ExampleApp  xtr_out::deep (lib.rs:3417) → deep (src/recursion.xtr.ts:71)
$ npx xtr symbolicate --lib path/to/lib.rs stack.txt
```

For each frame, it appends the XTR function and line:

- **A frame with a line of `lib.rs`.** It uses the last mark above that line in the same Rust function (marks are
  explained below).
- **A frame with only a function name**, mangled, demangled or legacy-mangled. This happens without debug info, or in a
  report that shows only the function. It uses the first line of that function.

Frames of the XTR runtime and of other code stay as they are.

**Use the `lib.rs` of the build that crashed.** `xtr build` regenerates it on every build. It is deterministic: the same
`*.xtr.ts` files and the same XTR version give the same `lib.rs`. So you can either keep `.xtr/crate/src/lib.rs` as a build
artifact of each release, or check out the release's commit and run `npx xtr build` to regenerate it. With
`SENTRY_INCLUDE_NATIVE_SOURCES` or `includeNativeSources`, Sentry keeps a copy with each upload.

**Reading it yourself.** Rust has no `#line` directive. Instead, the generated `lib.rs` marks the Rust of each line of your
file with a comment:

```rust
pub fn areaOf(mut r: f64) -> Result<f64, TsnErr> {
    /* xtr: areaOf @ src/geometry.xtr.ts:9 */
    tsn_with_site(checkRadius(r), &TSN_SITES[1])?;
    /* xtr: areaOf @ src/geometry.xtr.ts:10 */
    return Ok(((std::f64::consts::PI * r) * r));
}
```

A frame's line in `lib.rs` belongs to the last mark above it. Sentry's source context shows the marks, if you uploaded
sources.

The generated names are readable:

| In your file | Rust function (demangled) |
|---|---|
| `function areaOf` (exported, or the only one with that name) | `xtr_out::areaOf` |
| a non-exported function whose name another file also uses | `xtr_out::tsn_m<k>_areaOf` (`k`: the file's position in the build) |
| method `add` of class `Counter` | `xtr_out::tsn_k_Counter__m_add` (`__p…` if private; a method redefined in subclasses also has the dispatcher `__vm_add`) |
| getter, setter, static method `x` | `…__g_x`, `…__s_x`, `…__e_x` |
| constructor of `Counter` | `xtr_out::tsn_k_Counter__init` and `tsn_k_Counter__new` |
| constructor of a custom error class `E` | `xtr_out::tsn_k_E__err` |
| generic `first<T>` used with `string` | `xtr_out::first__str` (one copy per type) |
| an exported function, called from JavaScript | `xtr_out::ffi::xtr_areaOf`, the registry's wrapper, then the function itself |
| anything else named `tsn_…` or `xtr_…` | the XTR runtime (strings, arrays, errors), not your code |

Rust 1.100 mangles names (encodes them) in the v0 scheme (`_RNvCs…_7xtr_out6areaOf`). Sentry, `llvm-symbolizer` and
`rustfilt` demangle it; `atos` does not.

### Debug info in Release builds

You do not need this to set up your reporter. It explains where the symbols come from.

The crate that `xtr build` generates (`<app>/.xtr/crate/Cargo.toml`) builds with:

```toml
[profile.release]
opt-level = 3
panic = "unwind"
debug = "line-tables-only"
```

`line-tables-only` adds the line tables of `lib.rs` and the records of inlined functions to the objects of the static
library. Optimization is unchanged: the measured machine code is the same instruction for instruction (see
[Measurements](#measurements)). Nothing extra is installed on the phone:

- **iOS.** Xcode's linker does not copy DWARF (the debug information format) into the app binary. In a Release build with
  `DEBUG_INFORMATION_FORMAT = dwarf-with-dsym` (React Native's default), `dsymutil` reads it from `libxtr_app.a` when the
  app links and puts it in the app's dSYM, next to your Objective-C and Swift code. The XTR build phase writes
  `libxtr_app.a` to `CONFIGURATION_BUILD_DIR`, where it still is when `dsymutil` runs. No step is needed, with CocoaPods or
  SwiftPM. With `use_frameworks! :linkage => :dynamic`, the code is in the `Xtr` framework and in that framework's dSYM.
- **Android.** CMake links the static library into `libxtr.so`. The Android Gradle plugin builds the library's release
  variant as `RelWithDebInfo`, so the unstripped `libxtr.so` keeps the line tables and every name (only its dynamic symbol
  table is limited to `JNI_OnLoad` and the `Java_*` methods, by `android/src/main/cpp/libxtr.map`). The plugin strips the
  copy it packages into the APK or AAB. The unstripped copy stays in your app's build folder:

  ```
  android/app/build/intermediates/merged_native_libs/release/mergeReleaseNativeLibs/out/lib/<abi>/libxtr.so
  ```

  That copy is the one crash reporters upload (Sentry's and Crashlytics' Gradle plugins find it there). For Google Play's
  own crash reports (Android vitals), also add this to `android/app/build.gradle`:

  ```groovy
  android {
    buildTypes {
      release {
        ndk { debugSymbolLevel 'FULL' }   // native-debug-symbols.zip in the AAB
      }
    }
  }
  ```

## How it works

This is how XTR puts your file and line into an error's `stack`.

- **The compiler.** It records a site for every place where an error is created (`throw`, and the errors JavaScript throws
  by itself) and for every call through which an error can pass. A site holds the function, the file and the position. All
  sites go in one static table at the end of the generated `lib.rs` (`TSN_SITES`).
- **Native code.** On the error path only, an error appends the address of each site it passes (`TsnErr::en`, marked
  `#[cold]`). On the success path, a call that can throw is still the same test of its `Result` as before.
- **The boundary.** When the error leaves the exported function, the registry formats its frames into `XtrAbiError.stack`.
- **The bridge.** The bridge creates the JavaScript error exactly as before. It then calls `globalThis.__xtrStack`, defined
  by the JavaScript wrapper of each `*.xtr.ts` file in the bundle, which sets `stack` to:
  - the header `String(e)`;
  - the XTR frames;
  - the frames of a `new Error()` created at the native call: `at areaOf (native)` and its callers.

  If anything in that step fails, the error is thrown unchanged.

## Measurements

The generated crate is `xtr_out`; the app build copies its static library as `libxtr_app.a`.

Measured on the host (Apple M1 Pro, Rust 1.100.1, Xcode 27.2, NDK 30) with the 35 `*.xtr.ts` files of `examples/rn-bench`
(about 6,000 lines, 581 exports) and with `tests/fixtures/stack.ts`.

| | without line tables | with `line-tables-only` |
|---|---:|---:|
| `libxtr_out.a`, iOS (`aarch64-apple-ios`) | 23.4 MB | 45.1 MB |
| Clean `cargo build --release` for iOS (two runs) | 17.9 s, 16.8 s | 20.2 s, 18.3 s (+9–13 %) |
| Linked iOS binary, stripped (what ships) | 3,865,056 B | 3,865,056 B (same instructions) |
| App dSYM | 6.1 MB | 21.7 MB |
| Android `libxtr.so`-like library (`stack.ts`), unstripped / stripped | 7.5 MB / 1,584,576 B | 8.6 MB / 1,584,576 B (same `.text` bytes) |

- **No runtime cost from the line tables.** The disassembly of the linked binary is the same, instruction for instruction,
  with and without them. Only the names the linker picks for identical folded functions differ.
- **No runtime cost from the frames.** `node benchmarks/errors/bench.ts`, 10 M values that never throw, gave the same times
  without and with the frames, within ±3 % noise (`sumChecked` 0.95–0.97 ns per element in both).
- **Size of the frames.** The site table and the `en(…)` calls on error paths add 33 KB (0.9 %) to the stripped iOS binary
  of `rn-bench`, with 384 sites.
- **The error conversion is shared.** The conversion of a JavaScript error at the boundary is one cold function, not a copy
  in each of the 581 exports.
- **`lib.rs` is about 23 % larger** because of the `/* xtr: … */` marks. They are comments: they do not change compile time
  measurably, and they do not change the binary.
