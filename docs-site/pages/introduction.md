# What XTR is

XTR compiles a typed subset of TypeScript to Rust and exposes it to React Native through JSI. You put CPU-bound code (indicators, geometry, search over an index, parsing) in files named `*.xtr.ts`, and import them like any other module.

## The core rule

**Native code gives exactly the result JavaScript gives, or the compiler rejects the code and says why.**

Every construct the subset accepts has the same meaning in JavaScript (Hermes) and in the generated Rust: numbers are IEEE doubles with JavaScript's `%`, `-0` and `NaN`; strings are UTF-16; `Map` keeps insertion order; errors have JavaScript's classes and Hermes's messages. Where the compiler cannot guarantee that, it stops with a `TSN` code that has a page in the [error reference](../../docs/errors/README.md) and a fix in the message. A few differences cannot be ruled out by the compiler; they are listed in [Known differences](../../docs/language.md#known-differences-between-javascript-and-native).

The test suite compares the JavaScript version and the native version of the same files on random and extreme inputs, on the host and on devices ([measurement notes](./measurements/index.md)).

## How a file runs

| | what runs | needs Rust |
|---|---|---|
| **Debug** (Metro, Fast Refresh) | the file as JavaScript in Hermes | no |
| **Release** | each export replaced by its native version, if the native library was built from the same version of the file | yes, on the build machine |
| **Release, fallback** | the JavaScript version (the file changed after the build, the kill switch, Expo Go) | — |
| **Jest, Vitest** | the file as JavaScript | no |

The choice is made per file (and the files it imports) by comparing a SHA-256 fingerprint compiled into the native library with the bundle's. `XTR_BUILD=always` runs native code in Debug too; see [Native code in Debug](../../docs/getting-started.md#native-code-in-debug).

## What it is for, and what it is not for

- **For:** loops over typed arrays, numeric kernels, search over data kept in an exported class, parsing text into typed records, work long enough to move off the JavaScript thread with an `async` export.
- **Not for:** React components (they stay in JavaScript and call XTR functions), phone features such as the camera or location (use React Native's modules and pass the data in), or many tiny calls that each copy arrays of objects. See [Decisions](./decisions/index.md) and [when it pays off](./performance/index.md).

## Where to go next

1. [Getting started](../../docs/getting-started.md): requirements, install, `xtr init`, `xtr doctor`, the first function in Debug and Release.
2. [Examples](./examples/index.md): realistic files, each compiled and run natively by the test suite.
3. [Language reference](../../docs/language.md) and [JavaScript support](../../docs/js-support.md): what you can write.
