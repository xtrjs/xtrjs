# Roadmap

What is still pending. What already works is described in [language.md](language.md) and
[js-support.md](js-support.md); every restriction the compiler reports today has a page in
[docs/errors](errors/README.md), and the ones marked *pending* there are features not implemented yet. Contributions are
welcome: open an issue before starting on a larger item.

## Language

- [ ] **Forms still rejected** (each code's page says what is missing): named function expressions and methods as values
  ([TSN007](errors/TSN007.md)), some generic forms ([TSN083](errors/TSN083.md)), exported classes with `extends`,
  `abstract`, static or generic methods ([TSN091](errors/TSN091.md)), some import forms ([TSN101](errors/TSN101.md)),
  top-level constants computed with calls or `**` ([TSN102](errors/TSN102.md)), some uses of local functions and
  function values ([TSN118](errors/TSN118.md)), records that contain themselves ([TSN045](errors/TSN045.md)), exports
  that change a parameter holding a typed array ([TSN096](errors/TSN096.md)) or a union, tuple or literal type
  ([TSN124](errors/TSN124.md)), returning instances of exported classes ([TSN063](errors/TSN063.md)), and rest or
  nested destructuring patterns.
- [ ] **Stores, next stage**: tables whose rows are not flat records ([TSN153](errors/TSN153.md)). What stores do today
  is in [Stores](store.md).
- [ ] **`export default` with `xtr compile`.** Babel/Metro rejects it (TSN044); `xtr compile` accepts it.
- [ ] **`DataView`** and a possible **`i64`** type (only the `BigInt.asIntN(64, …)` forms and `BigInt64Array`).
- [ ] **RegExp.** Exact only by porting Hermes's own engine to Rust (or calling it), so that matches, captures, flags and
  errors are Hermes's. Until real code needs it, string methods cover most parsing ([TSN008](errors/TSN008.md)).
- [ ] **`'use xtr'` directive.** A plain `.ts` file whose first statement is `'use xtr'` would be compiled exactly like
  a `*.xtr.ts` file. JavaScript ignores the directive, so the JavaScript version runs unchanged.
- [ ] **Standard APIs that Hermes lacks.** Today a built-in that Hermes does not implement is rejected, because Debug
  (JavaScript in Hermes) would throw while Release (native) would work. A spec-exact polyfill, installed only when
  Hermes lacks the API, would let both agree. Open question: it changes globals for the whole app and may clash with
  the app's own polyfills.

## Boundary and native code

- [ ] **Strings returned without a copy.** JSI can only create a string by copying it into Hermes's heap; there is no
  JSI way to adopt a native buffer, as `MutableBuffer` does for `ArrayBuffer`. Needs a new JSI/Hermes API.
- [ ] **Nitro Modules as the boundary.** To revisit when XTR libraries for others are built: Nitro's shared core would
  replace our own runtime package. Start with a study and a speed comparison of both paths.
- [ ] **Phone features from XTR** (idea). Today XTR only computes; camera, location, sensors and Bluetooth are used from
  JavaScript and their data passed to XTR functions. To explore: functions declared in a `*.xtr.ts` file and
  implemented in Rust, Swift or Kotlin, and XTR libraries that process high-rate sensor or audio data natively.

## Compatibility

- [ ] CocoaPods with `use_frameworks!`.
- [ ] Native code in the Intel-simulator slice when the Rust target `x86_64-apple-ios` is not installed (today that
  slice runs JavaScript).
- [ ] EAS Build: not verified on EAS's servers (Expo SDK 58 and 59 work with local builds).
- [ ] TypeScript 7.
- [ ] Tests that need React Native headers read them from `examples/rn-bench/node_modules`; make them independent of the
  example.

## Project

- [ ] CI building the example app in Release on iOS and Android and running it on a simulator and an emulator. CI
  already runs the whole test suite on macOS, including the native libraries built with cargo and cargo-ndk.
- [ ] The documentation on its own domain (today [xtrjs.github.io/xtrjs](https://xtrjs.github.io/xtrjs/)).
- [ ] Publishing to the npm registry. Releases already publish a tarball on GitHub ([releasing.md](releasing.md)); the
  npm step is ready in the workflow and off.
- [ ] The prelude as an import (`import { f64 } from 'xtrjs'`) instead of a global. Meanwhile the global stays for types,
  and its two values (`i32`, `f64`) are rejected outside `*.xtr.ts` files ([TSN150](errors/TSN150.md)).

## Open questions

- **A `.xtr` extension** instead of `.xtr.ts`. TypeScript, editors, Metro, Babel and Jest would need extra setup for it.
