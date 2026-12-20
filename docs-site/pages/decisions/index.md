# Design decisions

The decisions that shape what XTR accepts and how it behaves, and why. Each one links to the reference that has the details.

[[toc]]

<a id="exact-or-reject"></a>

## Exact JavaScript, or rejected

**Decision.** Native code gives exactly the result the same file gives as JavaScript in Hermes, bit for bit, or the compiler rejects the code with a `TSN` code that says why and what to write instead.

**Why.** The same file runs as JavaScript in Debug, in Jest and as the Release fallback, and natively in Release. If the two could disagree, a bug would appear only in production builds, on some devices, and no test written in JavaScript would catch it. So a feature enters the language only when its meaning can be the same on both sides, and the test suite compares both on random and extreme inputs, on the host and on devices.

**What it costs.** Some correct programs need a small change (a default for an element that may be missing, an explicit integer conversion, a `default:` in a `switch`). The [gallery](../examples/fixes.md) shows the common ones. The few differences the compiler cannot rule out are documented one by one in [Known differences](../../../docs/language.md#known-differences-between-javascript-and-native).

<a id="numbers"></a>

## `number` is a double; `i32` and `f64` are optional

**Decision.** Write `number`, as in any TypeScript: it is an IEEE double natively too, with JavaScript's `%`, `/`, `-0` and `NaN`. `f64` is the same type. `i32` exists for code that wants 32-bit wrapping arithmetic. `i32` → number is implicit (exact); number → `i32` only where the compiler proves an integer in range, otherwise [TSN110](../../../docs/errors/TSN110.md) and you write `i32(x)` (truncate and saturate) or `x | 0` (wrap, like JavaScript).

**Why.** The first version required choosing `i32` or `f64` everywhere; it was the most common obstacle in the first real migration. JavaScript converts a number to an integer differently depending on the method (truncate, wrap modulo 2^32, or throw), so the conversion has to be said, not guessed. Loop counters and integer constants that the compiler can follow are stored as 64-bit integers internally, only where they give the same double, so loops over `number` cost the same as over `i32` (host: a sum over a `Float64Array` within 1 % of the `i32` loop). See [Numbers](../../../docs/language.md#numbers).

<a id="a-failed--throws-option-c"></a>

## A failed `!` throws

**Decision.** `a[i]!`, `m.get(k)!`, `a.find(cb)!` and every other `x!` compile. If there is no value at run time, it never crashes and never carries on with another value: where Hermes throws (the value is used at once as an object) it throws Hermes's own `TypeError` with Hermes's message; elsewhere it throws a catchable `TypeError` that names the expression and the line, `XTR: non-null assertion failed: a[i]! is undefined (file.xtr.ts:3)`.

**Why.** Code written for `noUncheckedIndexedAccess` uses `!` everywhere (Praça's four files had 29 rejections without this, 0 with it). JavaScript would carry on with `undefined`, which a native `number` cannot hold; a native panic would crash the app. A catchable error at the line is the closest exact-or-explicit behaviour. It is a documented difference.

**What it costs.** On unproven table lookups (`nodeX[edgeA[e]!]!`), 23 % slower than the old panic on the host, because an early return in a loop costs more than a panic. With a proven index nothing is added. See [Non-null assertions](../../../docs/language.md#non-null-assertions--and-elements-that-may-not-exist).

<a id="truthiness"></a>

## Truthiness is exact, with an ESLint hint

**Decision.** `if (n)`, `!s`, `a || b` and `a && b` work with JavaScript's truthiness on numbers (`0`, `-0`, `NaN`), strings (`''`) and optionals, and `a || b` returns the operand JavaScript returns. Only conditions that are always objects, and `||`/`&&` with two different types, are rejected ([TSN013](../../../docs/errors/TSN013.md)).

**Why.** Real code uses truthiness constantly, and the native result can be made exact. The usual mistake is not a difference between the builds but a JavaScript one: `m.get(k) || 0` also replaces a stored `0`. That is a lint warning, `xtrjs/prefer-nullish`, with an editor suggestion to use `??`, not a compile error ([Editor and lint](../../../docs/getting-started.md#editor-and-lint)).

<a id="no-react-components"></a>

## No React components in XTR

**Decision.** `*.xtr.ts` files hold functions, records, classes and constants that compute. Components, hooks and JSX stay in JavaScript and call XTR functions.

**Why.** Rendering belongs to React and runs in JavaScript; native XTR code has no access to React, the component tree or the scheduler, and a component compiled to native code would still have to cross back to JavaScript for every render. The gain is in the work a component triggers (a search, a layout computation, parsing), which is exactly what an exported function or class does. A `*.xtr.ts` file is a `.ts` file, not `.tsx`, and imports only other `*.xtr.ts` files ([Imports](../../../docs/language.md#imports-between-files)).

<a id="phone-features"></a>

## Phone features through JavaScript, for now

**Decision.** XTR only computes. Camera, location, sensors and Bluetooth are used from JavaScript through React Native's native modules (Turbo Modules, Expo Modules, Nitro), and the data is passed to XTR functions (as typed arrays, for large data).

**Why.** Reaching platform APIs from XTR code breaks the exactness rule: Debug runs the file as JavaScript, so such a function would need a second, JavaScript implementation, and XTR could not guarantee that the two agree. Two ideas are noted for later: declaring a function in a `*.xtr.ts` file and implementing it in Rust, Swift or Kotlin, and XTR libraries that process high-rate data (sensors, audio) natively without crossing to JavaScript ([roadmap](../../../docs/roadmap.md)).

<a id="only-hermes-built-ins"></a>

## Built-ins: only what Hermes has; polyfills later

**Decision.** A standard API that Hermes does not implement is rejected, even if it would be easy to write natively (`Float16Array`, `Math.f16round`, `Intl.PluralRules`, `Array.prototype.toSorted` in the Hermes of React Native 0.88/0.89). What Hermes has was checked in the real engine.

**Why.** Debug runs the file in Hermes: the JavaScript version would throw where the native one works. Later, a spec-exact polyfill installed only when Hermes lacks the API could make both agree; open questions are that it changes globals for the whole app and may clash with the app's own polyfills (core-js). XTR-only utilities that are not standard would go in a `xtrjs/std` module, not in globals.

<a id="spread-limit-option-b"></a>

## Spread near Hermes's argument limit

**Decision.** A call with a spread (`f(...xs)`, `Math.max(...xs)`) throws Hermes's `RangeError`, with Hermes's message, only above the number of arguments Hermes never accepts (130,991 for a function call, 131,003 for `Math.max`/`min`/`hypot`, `push`, `unshift`; measured in the Hermes of React Native 0.88 and 0.89). Below that it works natively.

**Why.** Hermes's real limit is lower by whatever its stack already holds (about 20 arguments per enclosing call), which native code cannot know. Throwing at Hermes's fixed maximum is exact far from the limit and costs one comparison; in a narrow band near it, a deep JavaScript stack throws where native code does not. On the devices JavaScript stopped at 130,674 arguments (iPhone and simulators) and 130,669 (moto g8 plus), native code at 130,991 ([device round](../../../docs/measurements/devices-2026-12-13.md#the-spread-limit-on-the-devices)). Pass large arrays as an array parameter instead of spreading them.

<a id="regexp-later"></a>

## RegExp later

**Decision.** Regular expressions are rejected for now ([TSN008](../../../docs/errors/TSN008.md)).

**Why.** They are exact only with Hermes's own engine: matches, captures, flags and errors differ between engines. That means porting Hermes's regular-expression engine to Rust, or calling it. String methods cover most parsing meanwhile ([fix](../examples/fixes.md#tsn008)).

<a id="nitro-later"></a>

## Nitro later

**Decision.** XTR keeps its own JSI bridge. Nitro Modules are revisited when XTR libraries for others are built.

**Why.** The bridge already works and is checked on devices, and the language work happens inside Rust, where Nitro does not help. Nitro's shared core would replace a runtime package of XTR's own, and it brings external memory reporting, callbacks across the boundary, variants and tuples. Switching costs an extra C++ layer between Rust and JavaScript, a third-party dependency, and a new device check of the whole boundary. The plan is a short study and a speed comparison first.

<a id="platform-functions-first"></a>

## Platform functions first

**Decision.** Where Hermes calls a platform function, native code calls the same one directly instead of reimplementing it or asking JavaScript: the platform `libm` for transcendental `Math` functions, CoreFoundation on iOS and Hermes's own Java class on Android for case mapping and `normalize`, `localtime_r` with Hermes's offset cache for local-time `Date`.

**Why.** The same function gives the same bits as Hermes on that device by construction, and it works on any thread, so `async` workers do not need the JavaScript thread. Where a faithful port would be very large (`localeCompare`, `Intl.Collator`, the formatters), native code asks the runtime to run the JavaScript method, which is exact but saves nothing: keep locale formatting in JavaScript or outside hot loops ([boundary guide](../../../docs/boundary.md#5-avoiding-round-trips-to-the-runtime), [findings](../../../docs/measurements/hermes-platform-2026-12-12.md)).

<a id="strings-returned-without-a-copy-pending-hermes"></a>

## Strings returned without a copy: pending Hermes

**Decision.** A string built natively (`toUpperCase`, `slice`, a concatenation) is copied once into Hermes's heap when it is returned. A string parameter is not copied unless native code reads its characters, and returning it unchanged copies nothing.

**Why.** JSI can create strings only by copying (`createFromAscii`/`Utf8`/`Utf16`); there is no way to adopt a native buffer as a string, as there is for `ArrayBuffer`. Hermes has external strings internally but does not expose them through JSI. Calling Hermes's internal API was ruled out (it would tie XTR to one Hermes version); proposing a JSI API upstream is the option on the table. The copy matters only for strings of megabytes ([boundary guide](../../../docs/boundary.md)).

<a id="deep-recursion"></a>

## Deep recursion: the same error, at another depth

**Decision.** Too deep a recursion throws `RangeError: Maximum call stack size exceeded`, catchable in XTR, natively as in JavaScript. It never overflows the native stack. Only the depth differs.

**Why.** Hermes counts its own register stack (about 10,900 calls of a function without parameters); native code's limit is the thread's native stack, which allows far deeper recursion. Only functions in a cycle of the call graph check the stack, every 16 levels, so ordinary code pays nothing (host: `fib` 1.18 → 1.23 ns per call). A documented difference: keep recursion depth bounded ([Recursion](../../../docs/language.md#recursion), [panic inventory](../../../docs/measurements/panics-2026-12-13.md)).

<a id="json-parse-typed"></a>

## JSON.parse reads into the declared type

**Decision.** `JSON.parse(text) as T` reads the text straight into `T` natively. Valid JSON of another shape throws a `TypeError` naming the place. The JavaScript version of the file does the same: the Babel plugin replaces each `JSON.parse` of a `*.xtr.ts` file with a check generated from the type, so Debug and Release accept the same texts, throw the same error and give the same value (declared fields only, in declaration order). A parsed record can be written back with `JSON.stringify` and gives the same text both ways. A numeric `enum` in the type accepts only its members (TypeScript would accept any number).

**Why.** Reading into the type avoids building JavaScript objects and crossing them, and gives typed native records. The alternative, accepting any shape, has no native representation. Checking in JavaScript too keeps Debug and Release the same, at a cost in Debug only (about 1 ms for 70 KB in Hermes from source); declare the loose type if the data can be loose ([example](../examples/json.md)). Enum members are checked because the code that reads the value expects one of them (a `switch` over the enum); data with other numbers, such as flag combinations, is declared as `number`.

<a id="state-in-classes"></a>

## State lives in exported classes

**Decision.** Module state (a top-level `let`, a top-level object) is rejected ([TSN064](../../../docs/errors/TSN064.md)); state across calls is an exported class instance kept natively, with `#private` fields.

**Why.** A top-level `let` would exist twice, in the JavaScript module and in Rust, and Debug, Release and a module that fell back to JavaScript would each see another copy. A class is what TypeScript code already uses for data plus operations, and a native instance attached to a JavaScript object keeps identity and `instanceof` exact ([Exported classes](../../../docs/language.md#exported-classes-state-across-calls)).
