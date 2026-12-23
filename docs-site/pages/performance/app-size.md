# App size

Here you learn how much XTR adds to your app's size.

All your `*.xtr.ts` files compile into **one** Rust static library, linked into the app (iOS) or into `libxtr.so` (Android). There is a fixed part that every app pays, and a part that grows with the code you write. Debug builds have no native code by default: an empty library is written in a fraction of a second.

## What every app pays

If you install xtrjs, your app gets its native code, with or without `*.xtr.ts` files and with or without a
store: the shared C++ (`cpp/`), and on Android `libxtr.so`. Measured on 2026-12-17 for an app with one exported function,
stripped as it ships, with stores, persistence and `erase` (before the hashers of `Map`, `Set` and `Table` were seeded):

| | size |
|---|---:|
| iOS arm64: the C++ and the app's Rust library, after the linker's dead-strip | 608,688 B |
| iOS arm64, without native code (Debug, or no `*.xtr.ts`) | 309,744 B |
| Android arm64-v8a: `libxtr.so` with the app's Rust library | 718,696 B |
| Android arm64-v8a, without native code | 380,520 B |

- **What the store adds:** about 68 KB on iOS and 116 KB on Android of the sizes above. That is the store's bridge and the
  files of persisted stores.

Larger examples:

| other measurements | size |
|---|---|
| iOS, the stripped binary of `examples/rn-bench`: 35 files, about 6,000 lines, 581 exports | **3,865,056 bytes** (3.9 MB) |
| Android, a `libxtr.so`-like library of one test file, stripped, before the export list described below | 1,584,576 bytes |

Source: the [crash-reporting measurements](../../../docs/crash-reporting.md#measurements) (host: an Apple M1 Pro, Rust 1.100.1, Xcode 27.2, NDK 30).

## Android: one library per ABI

An ABI is a processor type. If you upload an **Android App Bundle** (AAB) to Google Play, it is split per ABI, so each phone downloads only its own. A universal APK carries all of them.

The Gradle task builds `lib/<abi>/libxtr.so` for each ABI in `reactNativeArchitectures` (by default `armeabi-v7a`, `arm64-v8a`, `x86` and `x86_64`). For local builds you can build fewer ABIs (`reactNativeArchitectures`, or `run-android --active-arch-only`).

## Debug info is not shipped

Release builds keep line tables for the Rust code (`debug = "line-tables-only"`) so crash reporters can symbolicate native frames (turn them back into names and lines). They do not ship in your app:

- **iOS:** the DWARF (debug information) goes into the app's **dSYM**, which you upload to your crash reporter; the binary in the app is stripped. For `rn-bench` the dSYM grew from 6.1 MB to 21.7 MB with the line tables, while the stripped binary stayed at the same 3,865,056 bytes, instruction for instruction.
- **Android:** the Android Gradle plugin strips the copy of `libxtr.so` it packages; the unstripped one stays in the build folder (or in `native-debug-symbols.zip` of the AAB with `debugSymbolLevel 'FULL'`).

See [Crash reporting](../../../docs/crash-reporting.md#debug-info-in-release-builds).

## What grows the binary

- Code you write: each export, and each copy of a generic function for the types it is used with.
- Error paths: the stack frames of errors (a table of sites) added 33 KB (0.9 %) to the stripped `rn-bench` binary, and moving the conversion of errors into one shared function saved 148 KB.

## Why the fixed part is there

- **The store, even if you use none:** the module installs the files object when React Native starts, so the linker cannot tell that nothing uses it. There is no build flag to leave it out: an app built without it would run every store in JavaScript without saying so.
- **Exports:** `libxtr.so` exports only `JNI_OnLoad` and the `Java_*` native methods
  (`android/src/main/cpp/libxtr.map`), so the release build's `--gc-sections` drops the code nobody reaches, most of it
  from the Rust static library. The unstripped library keeps every name for crash reporters.

## How it was measured

React Native 0.88.1's headers, Rust 1.100.1, on an Apple M1 Pro. iOS: Apple clang 21 with
`-Os` for `arm64-apple-ios16.0`, a dynamic library that exports only a function creating the module as
`ios/XtrInstaller.mm` does, linked with `-dead_strip` and `strip -x`. Android: NDK 30 (clang 21) with the flags of
`android/CMakeLists.txt` (RelWithDebInfo: `-O2 -g`, `--gc-sections`, `libc++_shared`), then
`llvm-strip --strip-unneeded` as the Android Gradle plugin does. React Native's own libraries are not counted, nor
the Objective-C and Java glue (a few KB).
