# JavaScript API support in XTR

This page lists every ECMAScript 2025 language feature and built-in API (plus the TypeScript-only syntax that matters for the subset) and says what XTR does with it today, whether it is planned, or why it is out of scope. The language reference is [language.md](language.md); the order of work is in [roadmap.md](roadmap.md); each `TSNxxx` code has a page in [errors/](errors/README.md).

A feature enters XTR only if it meets both criteria:

1. **Same result as JavaScript.** The native code gives the same result as the same `*.xtr.ts` file running as JavaScript in Hermes, bit for bit — or the difference is small, known and documented in [Known differences](language.md#known-differences-between-javascript-and-native).
2. **Fast without a JavaScript engine.** It compiles to plain Rust (no interpreter, no garbage collector, no dynamic lookup), and crossing the JSI boundary does not cost more than the work it saves.

Everything below was checked against the compiler (`xtr compile` on one snippet per row, or reading `subset.ts`/`emit.ts`).

The TypeScript lib of `*.xtr.ts` files is `es2022` plus:

- `es2023.array`, for `findLast`/`findLastIndex` and the copies `toReversed`/`toSpliced`/`with`;
- `es2024.collection` (`Map.groupBy`), `es2024.string` (`isWellFormed`/`toWellFormed`) and `es2025.collection` (the `Set` methods), which XTR compiles and Hermes implements;
- `es2024.object` and `es2025.float16`, only to reject `Object.groupBy` and the `Float16` APIs with a `TSN` message that says why.

The TypeScript checker rejects other APIs added in ES2023–ES2025 first (`TS2550`/`TS2304`), before any `TSN` rule.

Which ES2023–ES2025 APIs Hermes has was checked in the real engine (the `hermesvm.framework` of React Native 0.88 and 0.89, `260318099.0.5` and `0.9`, the one the Hermes comparison tests use): 

- **Present:** the `Set` methods, `Map.groupBy`, `Object.groupBy`, `isWellFormed`/`toWellFormed`, `Promise.withResolvers`, `Promise.try` and `Iterator`.
- **Missing:** `Math.f16round`, `Float16Array`, `DataView.prototype.getFloat16`/`setFloat16`, `RegExp.escape`, `Array.fromAsync`, `ArrayBuffer.prototype.transfer` and `Array.prototype.toSorted`.

## Legend

| Status | Meaning |
|---|---|
| ✅ | Supported today. *Notes* say how it maps to Rust. |
| 🟡 | Planned. *Notes* say the main obstacle. |
| ⛔ | Out of scope, with the reason. "Discouraged" items are planned but costly; see their notes. |

The code after 🟡/⛔ is the diagnostic the compiler gives **today** for that construct (`TSN…` from the subset rules, `TS…` from the TypeScript checker).

## Summary

| Section | ✅ | 🟡 | ⛔ | Total |
|---|---:|---:|---:|---:|
| Syntax & statements | 43 | 3 | 16 | 62 |
| Operators | 28 | 0 | 7 | 35 |
| Number / numeric literals | 9 | 0 | 3 | 12 |
| Math | 36 | 0 | 1 | 37 |
| Number | 17 | 0 | 2 | 19 |
| BigInt | 0 | 0 | 6 | 6 |
| Boolean | 5 | 0 | 2 | 7 |
| TypedArrays | 45 | 5 | 18 | 68 |
| Array | 37 | 1 | 4 | 42 |
| String | 29 | 8 | 7 | 44 |
| Object / records | 16 | 0 | 15 | 31 |
| Map, Set, WeakMap, WeakSet, WeakRef | 16 | 0 | 5 | 21 |
| JSON | 2 | 0 | 1 | 3 |
| Date | 19 | 0 | 4 | 23 |
| Intl | 4 | 4 | 9 | 17 |
| Promise, async/await, generators, iterators | 3 | 0 | 13 | 16 |
| Error types, `try`/`catch`/`throw` | 6 | 3 | 2 | 11 |
| Symbol, Proxy, Reflect | 0 | 0 | 4 | 4 |
| Global functions and values | 8 | 0 | 3 | 11 |
| Functions, closures, classes | 13 | 5 | 6 | 24 |
| eval | 0 | 0 | 2 | 2 |
| Atomics and SharedArrayBuffer | 0 | 0 | 5 | 5 |
| console | 1 | 0 | 1 | 2 |
| Timers | 1 | 0 | 1 | 2 |
| DOM and Web APIs | 0 | 0 | 1 | 1 |
| **Total** | **338** | **29** | **138** | **505** |

Counts are rows of the tables below, by the first status in the row (a row may group several closely related methods); `tests/js-support.test.ts` recounts them.

## Areas in detail

<a id="numbers-done"></a>

### Numbers

- **Transcendental `Math`.** Hermes computes `Math.sin`, `Math.exp`, `Math.pow`… by calling the C library (`std::sin` → the platform `libm`: `libsystem_m` on iOS, bionic `libm` on Android). The generated Rust calls **the same C symbol** through `extern "C"` (not Rust's `f64::sin`, which is an LLVM intrinsic), behind a wrapper the optimizer cannot see through, so that `rustc`/LLVM never constant-folds a call with the build machine's `libm`. Then a device gives the same bits in Hermes and natively.
- **Node/Jest may differ in the last bit.** Jest runs the JavaScript version in V8, which ships its own fdlibm port. A test that compares transcendental results with `===` against values computed on a device can fail in Jest by one or two ulp (see *Known differences* in language.md). Measured on a Mac (libsystem_m vs Node): about 9 % of the results differ, by at most 2 ULP (`tan` and `atan2` the most). (`hermesc` may also fold literal-only expressions at build time on the build host; to check on a device with `tests/fixtures/transcendental.ts`.)
- **`Math.pow` and `**`** need the JavaScript special cases on top of C `pow` (`pow(1, NaN)` is `NaN` and `pow(±1, ±Infinity)` is `NaN` in JavaScript, `1` in C), exactly as Hermes wraps them.
- **Bitwise operators** map one to one to Rust on `i32` (shift counts masked with `& 31` in both); `>>>` gives an unsigned 32-bit value that does not fit in `i32`, so it is only accepted inside `| 0` (or as an `f64`).
- **`switch`** on `i32`, `f64`, `boolean` and `string` with JavaScript fall-through, compiled to a labeled block chain (Rust `match` does not fall through). **`do … while`** with `continue` jumping to the condition. **`for … of`** over a typed array reads the live length at each step, like the array iterator.

<a id="typed-arrays-done"></a>

### Typed arrays

- Every `%TypedArray%.prototype` method on `Float64Array` and `Int32Array`, then more element types (`Float32Array`, `Int8/16`, `Uint8/16/32`, `Uint8ClampedArray`). Writes must apply JavaScript's conversion (`ToInt8`, `ToUint8Clamp`… are modular or round-half-even, while Rust's `as` saturates), so each element type gets explicit conversion helpers.
- **Callbacks.** `map`, `filter`, `reduce`, `sort`, `find`, `every`… take an arrow function or a function expression written at the call site, or the name of a function of the file. The callback is compiled into the method's loop (no closure object, no boxing, no dynamic dispatch); it reads and writes outer variables exactly as in JavaScript, because it runs the same number of times in the same order, except a `sort` comparator, which cannot write them ([TSN034](errors/TSN034.md)). On **exported** functions function types are rejected by design ([TSN116](errors/TSN116.md): a JavaScript function cannot be called from native code without the JS thread); inside the file local functions and function values came with [closures](language.md#closures).
- `sort` with a comparator: ES2019 requires a stable sort, so with a consistent comparator the order is unique and identical; an inconsistent comparator gives an implementation-defined order that may differ (documented).
- `subarray` aliases the same buffer: allowed only where the borrow checker can see it (directly as an argument: `&mut a[s..e]`); storing it in a variable is an alias ([TSN017](errors/TSN017.md)).
- **Records** that hold arrays or other records are covered in [Dynamic data](#dynamic-data) below.

### Dynamic data

*Status:*

- **Done:** `Array<T>`, `Map`, `Set`, nested records and `Array`/`Map`/`Set` fields; classes and custom error classes ([Classes](language.md#classes)), including class fields that are collections.
- **Decided out:** typed arrays as elements of an `Array` or values of a `Map` ([TSN011](errors/TSN011.md)).
- **Pending:** records that contain themselves, and instances at the JSI boundary.
- **Checked** on the iOS simulator and the Android emulator against the same file run by Hermes ([measurements](measurements/checks-device-2026-12-12.md#second-round-the-last-string-features-leftovers-and-classes)).

- **Inside native code it is fine and fast.** `Array<T>` / `T[]` is a Rust `Vec<T>` (growable: `push`, `pop`, `splice`, `shift`…), with every `Array.prototype` method, callbacks as for typed arrays. `Map<K, V>` and `Set<T>` are an **insertion-ordered** hash map/set (an `IndexMap`-like structure written in the generated code: JavaScript iterates in insertion order, and deleting then re-adding moves a key to the end), with **SameValueZero** key equality: `NaN` equals `NaN`, and `-0` is normalized to `+0` on insertion (`map.set(-0, v)` stores key `+0`). Keys are `i32`, `f64` (hashed by normalized bits), `boolean` and `string` (hashed and compared by UTF-16 code units); records are rejected (see the note on identity below).
- **Element types.** `f64`, `i32`, `boolean`, strings, records and arrays, nested (a `Map` or a `Set` cannot yet be an array element or a `Map` value); instances of classes as array elements and `Map` values (shared references, as in JavaScript: `with`, `toSpliced`, `flat` and `new Map(m)` share the instances), not as `Map` keys or `Set` elements; typed arrays as parameters, results, locals and fields of records and classes (one owner), not as elements of an `Array` or values of a `Map` ([TSN011](errors/TSN011.md)). Records may contain arrays and other records (no longer flat): a record that owns a `Vec` stops being `Copy` and is moved/cloned explicitly; the aliasing rule ([TSN017](errors/TSN017.md)) still holds, so a JavaScript alias never becomes a native copy silently.
- **Object identity.** In JavaScript two equal records are different keys in a `Map`/`Set` (identity), while a native record is a value. Records as keys (and `indexOf`/`includes` on arrays of records, which compare identity) are therefore **rejected**; numeric and boolean keys first.
- **The real cost is the JSI boundary.** A JavaScript `Array`, `Map` or `Set` passed to or returned from an **exported** function is converted element by element on every call: O(n) property reads (or `Map` iteration through JSI calls) in, O(n) object creation out. There is no zero-copy view as for typed arrays. Allowed, but **discouraged for large data**: for bulk numeric data use typed arrays.
  - Costs per element, the matrix of parameter shapes and amounts of work, and the patterns that avoid the copy: [Designing functions that cross the boundary little](boundary.md).
  - The ESLint warning `xtrjs/boundary-cost` ([TSN140](boundary.md#tsn140), [TSN141](boundary.md#tsn141)) fires only where native code lost on both platforms measured: records and strings in an `Array` with at most one cheap pass, and records passed to functions without loops. `number[]`, `Map`, `Set` and `string` stay out.
- **Sparse arrays and holes** (`new Array(n)` without filling, `a[i] = x` past the end) have no `Vec` equivalent: `new Array(n)` is rejected in favor of `Array.from({ length: n }, …)`/`fill`, and writes past `length` throw a catchable `RangeError` natively (JS grows the array with holes) — documented difference.
- **Objects with dynamic keys** (`Record<string, T>`, index signatures) are *not* supported, by decision: a plain object does not behave like a `Map` (integer-like keys are enumerated first in ascending order, then the others in insertion order; `"__proto__"` and inherited names are special). `Record<K, V>` is [TSN011](errors/TSN011.md) with a message that says to use `Map<K, V>`, which keeps every key in insertion order.

<a id="strings-done"></a>

### Strings

- **Representation.** JavaScript strings are sequences of UTF-16 code units: `length`, indices, `charCodeAt`, `slice` and comparison count code units, and lone surrogates are valid. A Rust `String` (UTF-8) cannot hold a lone surrogate and indexes bytes, so a XTR string is `TsnStr` (a shared `Arc` of UTF-16 code units): shared on assignment, appended in place when not shared, `Send` for `async` exports. A string parameter of a synchronous export may still be the JavaScript string itself until its code units are first read (next point).
- **Conversion cost.** A `string` parameter of a synchronous export is **copied only when native code reads its characters**. Until then native code holds a reference to the JavaScript string (`XtrStringRef`): its `length` is read without a copy (`jsi::String::length`), and returning it unchanged, or comparing two strings of different lengths, copies nothing (the bridge returns the same `jsi::String`). The first read copies it once, as UTF-16, from Hermes's own buffer (`jsi::String::getStringData`, one callback with a direct pointer; `utf8()` would be lossy for lone surrogates). A string that outlives the call (kept in a class instance, a `Map`, a record field of the result) is copied when the call returns, still on the JavaScript thread. Everything else is still copied, O(n) per crossing: strings created natively (results such as `toUpperCase()`, built with `createFromUtf16`), strings inside other values (`string[]`, record fields, `Map` keys) and every string parameter of an `async` export (copied on the JavaScript thread before the call leaves it).
  Measured on the host (Hermes 0.9, M-series), passing a 2.2 M-unit string through: 1837 → 0.34 µs per call, `length` 261 → 0.31 µs; on the iOS simulator 2577 → 0.28 µs and 684 → 0.27 µs ([measurements](measurements/boundary-strings-typed-2026-12-13.md)). A string that is read pays the same copy as before: `toUpperCase` or `split` cost the same.
- **Number → string** (`toString`, template literals, `String(x)`) follows the ECMAScript `Number::toString` algorithm (shortest round-trip digits, JS exponent rules); `toFixed`/`toExponential`/`toPrecision` round the exact decimal value; `parseFloat`/`parseInt`/`Number(s)` are correctly rounded. All compared bit for bit with Node.
- **Case mapping, `normalize`** depend on Unicode tables: ASCII natively, the rest with **the platform function Hermes calls**, from native code on any thread (CoreFoundation on iOS; on Android the same Java method `AndroidUnicodeUtils` through JNI), and the runtime (`XtrHost.string_op`) only where neither exists ([measurements/hermes-platform-2026-12-12.md](measurements/hermes-platform-2026-12-12.md)).
- **`string[]`.** Strings are `Array` elements (every method; `join`, `sort()` by code units, `split`), also across JSI (each element a `XTR_STRING16` inside the `XTR_LIST`).
- **Strings inside other values.** `Map<string, V>`, `Set<string>` and `Map<K, string>` (keys hashed and compared by UTF-16 code units, in insertion order; reading a key or a value shares the `TsnStr`), string record fields (also optional, `name?: string`), and all of them across JSI (`XTR_STRING16` inside the registry's value trees: parameters, results, nested values, async exports, written-back parameters and `console`). No ABI change: string keys reuse the existing codes, and records with a string field go through the registry's value tree like the other non-flat records.
- **`for … of` over a string** gives code points (a surrogate pair together, a lone surrogate alone), like `String.prototype[Symbol.iterator]`. **`encodeURI*`/`decodeURI*`** follow the spec's Encode/Decode, including `URIError` for a lone surrogate or a malformed `%` sequence, with Hermes's messages. Checked on the iOS simulator and the Android emulator, as the rest of this section (string `Map`/`Set` keys and values, string record fields across JSI in parameters, results, async exports, written-back parameters and `console`).
- **`Record<string, T>`: decided out** (see *Objects with dynamic keys* in [Dynamic data](#dynamic-data) above): use `Map`.
- **RegExp: decided, out for now** (see [RegExp](#regexp)): only a port of Hermes's own engine would be exact.

<a id="date-done"></a>

### Date

Supported; see [Dates](language.md#dates). Checked against Hermes in the same app on the iOS simulator and the Android emulator (React Native 0.88): every getter, setter, text format and `Date.parse` case, local time around every transition from 1880 to 2040 in six time zones, the version detection and the boundary (identity, `setTime` written back, dates from `async` exports): no differences. [Measurements](measurements/checks-device-2026-12-12.md#third-round-date-and-the-second-batch-of-classes).

- `Date` is a time value (`f64` milliseconds since the epoch, `NaN` when invalid) in a shared, mutable object (`TsnDate`): copying a `Date` shares it, `===` compares identity, as in JavaScript. The spec's `MakeDay`, `MakeTime`, `YearFromTime`… are ported from Hermes: **UTC methods are exact**.
- **Local time** calls the same libc function as Hermes (`localtime_r`, in the same process, with the same time zone) with **the same rule as the Hermes that runs the app**: Hermes changed it in `hermes-v260318099.0.9` (React Native 0.89), from "standard offset now + 1 h when `tm_isdst`" (with an equivalent year outside 1970–2038) to the total offset `localtime_r` gives (local mean time before 1883…). The bridge reads the version (`HermesInternal.getRuntimeProperties()`) and passes it to the native code. Compared with real the Hermes of React Native 0.88 and 0.89 on the host in 13 time zones. Hermes's offset cache (`LocalTimeOffsetCache`) is ported line by line for both rules: the native code asks `localtime_r` for the same instants, in the same order, as Hermes ([measurements/hermes-platform-2026-12-12.md](measurements/hermes-platform-2026-12-12.md)).
- **`Date.parse` / `new Date(string)`** port Hermes's parser: the ISO format with Hermes's leniency (`2020-13-01` overflows into the next year instead of `NaN`) and its fallback formats (`toString`/`toUTCString` output, `GMT±hhmm`, the US time zone abbreviations). V8 differs on several of them.
- **Text**: `toString`, `toDateString`, `toTimeString`, `toUTCString`, `toISOString` in Hermes's exact format (no time zone name in parentheses; `RangeError: Date value out of bounds`).
- **Across JSI** a `Date` is the same JavaScript object both ways (ids per call, `setTime` on the caller's object when the native code changed it). Inside a written-back parameter, dates are compared by id and the slots get the same objects JavaScript would (checked on the iOS simulator and the Android emulator, like the `async` case below). A `Date` parameter of an `async` export can be read (also formatted with `toLocale*String` or `Intl.DateTimeFormat`) before the first `await` (the bridge reads its time at the call, like the JavaScript version); changing it, reading it later, storing or returning it, and Dates inside other parameters of an `async` export are [TSN072](errors/TSN072.md); `toLocale*String` goes through [Intl](#intl).

<a id="intl-done-host-verified-against-the-real-hermes-05-and-09-checked-on-the-ios-simulator-and-the-android-emulator"></a>

### Intl

Compared with the real the Hermes of React Native 0.88 and 0.89 on the host, and checked on the iOS simulator and the Android emulator.

- Hermes implements `Intl` with the platform (Foundation on iOS, ICU/`java.text` through JNI on Android) and the device's language, region, time zone and locale data. Reproducing that natively (the same platform calls with Hermes's exact option mapping, on both platforms and every OS version) was rejected: any difference shows as a different string. **Decided:** the native code asks the runtime for each locale operation (`XtrHost.intl`), which runs the same JavaScript method; the result is Hermes's by construction. Cost if wrong (if a later Hermes needed the operations off the JavaScript thread): each operation crosses JSI (1.5 µs for `nf.format(x)` against 1.1 µs in Hermes, measured on the host) and from an `async` function it waits for the JavaScript thread (about 60 µs per operation); the alternative native formatter would have to be written per platform.
- Hermes for React Native 0.88/0.89 has `Intl.Collator`, `DateTimeFormat`, `NumberFormat` and `getCanonicalLocales`, checked in the real `hermesvm.framework` (the iOS build has no `NumberFormat.prototype.formatToParts`). `PluralRules`, `RelativeTimeFormat`, `ListFormat`, `Segmenter`, `DisplayNames`, `Locale`, `supportedValuesOf` and `formatRange` are not in Hermes: ⛔ [TSN080](errors/TSN080.md) (by design: the JavaScript version would fail too).
- `locales` is one string or `undefined`; `options` is an object literal written in the call (any number, boolean or string expressions as values), built for JavaScript field by field. Lists of locales, options in variables, `resolvedOptions`, `formatToParts`, `getCanonicalLocales`/`supportedLocalesOf` and Intl objects in collections are [TSN081](errors/TSN081.md) (pending). Details in [language.md](language.md#intl-and-locale-dependent-methods).

<a id="promise--async-done-checked-on-the-ios-simulator-and-the-android-emulator"></a>

### Promise / async

Checked on the iOS simulator and the Android emulator.

- An exported `async function` returning `Promise<T>` runs on a worker thread of a fixed pool (2–4 threads); the bridge returns a `Promise` and resolves or rejects it on the JavaScript thread through the TurboModule's `CallInvoker::invokeAsync`. Details in [language.md](language.md#async-functions).
- **Arguments are copied** on the JavaScript thread before the call returns (JavaScript keeps running and could write or detach the typed arrays): one `memcpy` per array argument. Writable (in-place) array parameters, and `Array`/`Map`/`Set`/record parameters the function changes, are rejected in `async` exports ([TSN010](errors/TSN010.md)). Records are already copies. Strings, `Array`, `Map`, `Set` and nested records are copied the same way into memory owned by the call, decoded and computed on the worker, and their result is taken from the worker's output arena and turned into JavaScript values on the JavaScript thread. In `Promise.all` the calls take and return `Map` and `Set` too: the native maps are `Send` and `Sync` (their iteration counter is an `Arc<AtomicU32>`), so two parallel calls can read the same map.
- `await` of another XTR `async` function is a direct call on the same worker thread. `Promise.all([...])` over XTR `async` calls runs them in parallel on the pool (the waiting thread also runs calls, so nesting never deadlocks); the first error by element order is thrown, as in JavaScript when the bodies have no timers. `race`/`any` depend on timing and `allSettled` on error values: out.
- Timers: only `await new Promise((resolve) => setTimeout(resolve, ms))`, which sleeps the worker thread.
- `console` inside async code is sent to the JavaScript thread and awaited: same output and order as JavaScript within one call, and a console that throws is catchable as before.
- Not planned: awaiting a JavaScript promise or calling JavaScript from the worker thread, `.then` callbacks (use `await`). An error thrown by the `async` function rejects the promise with an error of the same class and message; a Rust panic (a bug: none is left in valid code, see [the panic inventory](measurements/panics-2026-12-13.md)) rejects it with an `Error`; too deep a recursion on the worker thread rejects it with JavaScript's `RangeError`.
- Timing differs: in JavaScript (Debug, Jest) the body runs on the JS thread, synchronously until the first `await`. Results are the same; only scheduling differs (documented in language.md).

## Scope decisions

Dynamic data (`Array<T>`, `Map`, `Set`, nested records) is supported (see [Dynamic data](#dynamic-data)). DOM/Web APIs and `eval` are out by decision. Besides those, these are out of scope or discouraged for now, and why:

| Item | Decision | Reason |
|---|---|---|
| `Array`/`Map`/`Set` parameters and results of **exported** functions | 🟡 allowed, **discouraged** for large data | Converted element by element on every call (no zero-copy); the `xtrjs/boundary-cost` ESLint rule warns on the costliest shapes (see [boundary.md](boundary.md)). |
| Objects with dynamic keys (`Record<string, T>`, index signatures) | ⛔ TSN011 (by decision) | JavaScript's property order (integer-like keys first, ascending, then insertion order) and `"__proto__"` would need a second, object-like map type next to `Map`; `Map` says the same thing without the surprises, and the error message points to it. |
| `WeakMap`, `WeakSet` | ⛔ | Keys are JavaScript objects held weakly: needs the GC and object identity; records are values natively. |
| Records as `Map`/`Set` keys, `indexOf`/`includes` on arrays of records | ⛔ | JavaScript compares object identity, native code compares values: results would differ. For a key of several parts, build a string with a template (`` m.get(`${r},${c}`) ?? 0 ``), see [language.md](language.md#map-and-set). |
| Classes | ✅ inside the file | Instances are references with identity, as in JavaScript: natively an `Rc` of one struct per hierarchy, with a tag for the class (see [Classes](language.md#classes)). Instances of exported classes keep their state natively across calls and cross as parameters (see [Exported classes](language.md#exported-classes-state-across-calls)); other crossings are [TSN063](errors/TSN063.md). |
| Generators and iterator objects | ⛔ | Need suspended state machines and the iterator protocol; `for … of` over typed arrays (the useful case) is desugared to an index loop instead. |
| `Symbol`, `Proxy`, `Reflect` | ⛔ | Metaprogramming over dynamic objects; nothing to compile to static Rust. |
| `WeakRef`, `FinalizationRegistry` | ⛔ | Observe the garbage collector; native code has no GC. |
| `Atomics`, `SharedArrayBuffer` | ⛔ | Shared memory between JS agents; React Native has one JS thread and Hermes does not provide them (to re-check). Native parallelism comes through `async` exports. |
| `BigInt` | ⛔ for now, candidate for a later `i64` type | Arbitrary precision values on the heap. A future `i64` type could use the same trick as `i32`: only `BigInt.asIntN(64, …)` forms, plus `BigInt64Array`; JSI `BigInt` only converts to 64 bits. |
| Throwing values that are not errors (`throw 1`) | ⛔ by design ([TSN009](errors/TSN009.md)) | A caught value would need a dynamic type; with only errors thrown, a `catch` variable is always an error (natively its class and message). `try`/`catch`/`finally`, `throw` and the error classes are supported: see *Error types*. |
| `typeof`, `instanceof` (except on a caught error and class instances), `in` | ⛔ | Every value has one static type; these have nothing to test. The exceptions: `e instanceof RangeError` tests the class of a caught error, and `x instanceof C` the class of an instance. `undefined` and `null` are supported as the optional types `T \| undefined`, `T \| null`, `T \| null \| undefined` (an `Option` natively), with `??`, `?.` and narrowing: see [undefined and null](language.md#undefined-and-null). |
| Assignments inside expressions (`x = y` as a value) | ⛔ for now | Keeps evaluation order trivially identical; write them as statements. `++`/`--` inside an expression are supported (`xs[i++]`, `c.n++ + 1`): Rust evaluates the operands left to right like JavaScript, and the place is evaluated once. |
| Timers, Web APIs | ⛔ | Host APIs, not ECMAScript; they need the JS thread or the event loop. (`console.log`/`info`/`warn`/`error`/`debug` are supported: native code calls back into the runtime's console on the JS thread; `await new Promise((r) => setTimeout(r, ms))` in an async function sleeps the worker thread, see Timers.) |

## Syntax & statements

| API | Status | Notes |
|---|---|---|
| `function` declaration (top level) | ✅ | Rust `fn`; exported ones also get a C ABI wrapper and a JSI entry in `global.__xtr`. |
| `export function` | ✅ | Named exports only. |
| `export default` | ⛔ TSN044 | The exported name is the key in `global.__xtr`. |
| `import` between `*.xtr.ts` files | ✅ | Named imports of functions, records, unions and literal types, constants, exported classes and custom error classes, also renamed and `import type`; all the files go into one crate, a call is a direct Rust call (the same code as a call within one file). Debug and Release fall back to JavaScript together with the files a file imports (one hash per file and its imports). See [Imports between files](language.md#imports-between-files). |
| `import * as ns` from a `*.xtr.ts` file | ✅ | Used as `ns.f(…)`, `ns.T`, `ns.K`: rewritten into named imports before compiling (same positions in errors). |
| `export { … } from`, `export * from`, `export { importedName }` | ✅ | Re-exports of `*.xtr.ts` files (barrels), also renamed; types with `type` ([TSN044](errors/TSN044.md)). The re-exported function is the declaring file's native export. |
| `import` from other modules (also `import type` from a `.ts` file), `import = require` | ⛔ TSN100 | Other modules run only in JavaScript, and the fallback check cannot follow a type into a `.ts` file ([TSN100](errors/TSN100.md)). The exception is `Store`, `Table` and the types `Row`, `Rows` and `Transient` from `xtrjs/store` ([Stores](store.md)). |
| Default imports, export lists of local declarations (`export { f }`) | ⛔ TS1192 / TSN044 | A `*.xtr.ts` file has only named exports on its declarations ([TSN044](errors/TSN044.md)). |
| Importing generic functions or records, `export * as ns`, a namespace as a value | 🟡 TSN101 | Generics are copied per file; natively there is no namespace object ([TSN101](errors/TSN101.md)). |
| Top-level `const` of a number, boolean or string | ✅ | A Rust `const` (a string: its literal where it is used). Values: literals, other constants, `NaN`, `Infinity`, `Math`/`Number` constants and `+ - * /` of `f64` ones; calls and `**` are [TSN102](errors/TSN102.md) (build-time vs run-time `libm`). See [Top-level constants](language.md#top-level-constants). |
| Top-level `let`, top-level objects (`const xs = [1, 2]`, `new Map()`) | ⛔ TSN064 | Module state: JavaScript code could change it, native code would keep its own copy. |
| `const`, `let` | ✅ | `let`/`let mut`; must be initialized ([TSN012](errors/TSN012.md)). |
| `var` | ⛔ TSN019 | Function scope and hoisting do not match Rust. |
| Block `{ }` | ✅ | Rust block, same scoping as `let`/`const`. |
| `if` / `else` | ✅ | The condition follows JavaScript's ToBoolean (see *Truthiness* under [Boolean](#boolean)). |
| `for (init; cond; step)` | ✅ | Desugared to `loop`/`while`. |
| `while` | ✅ | |
| `do … while` | ✅ | Labeled `loop` that checks the condition at the top of every step but the first, so `continue` evaluates it. |
| `for … of` (typed arrays) | ✅ | Index loop re-reading the length and the element each step, like the array iterator. Reassigning the iterated variable in the body: [TSN032](errors/TSN032.md); `for (v of a)` with an existing variable: TSN099. |
| `for … of` over `Array`, `Map`, `Set` (incl. `for (const [k, v] of map)`) | ✅ | `Vec` index loop (live length); `Map`/`Set` iteration by insertion index, seeing entries added during the loop and skipping deleted ones, like JS. |
| `for … of` over a `string` | ✅ | Code points, like `String.prototype[Symbol.iterator]`: a surrogate pair together, a lone surrogate alone; iterates the string the loop started with (reassigning the variable does not change it). |
| `for … in` | ⛔ TSN099 | Enumerates object keys as strings; use `Map` and `for … of`. |
| `for await … of` | ⛔ TSN010 | Async iteration (see Promise). |
| `switch` / `case` / `default` | ✅ | On `i32`, `f64`, `boolean` and `string`. `case` values evaluated in order and compared with `===`; `default` anywhere; fall-through. Labeled block with the index of the starting clause. A `let`/`const` directly in a clause: [TSN031](errors/TSN031.md). |
| `break`, `continue` | ✅ | |
| Labeled statements, `break label`, `continue label` | ✅ | Rust labels (`'a: loop`, `'a: { … }`); every `break`/`continue` is emitted with its label. |
| `return` | ✅ | Arrays/records: only local values ([TSN017](errors/TSN017.md)). |
| `const r = a[i]` (a local naming a part) | ✅ | The same object, as in JS: a Rust reference (`&T`/`&mut T`, inferred), checked at compile time ([TSN095](errors/TSN095.md); for class fields [TSN065](errors/TSN065.md)); see [language.md](language.md#a-local-that-names-a-part). |
| Expression statement | ✅ | Assignments, calls, `++`/`--`. |
| Empty statement `;` | ✅ | Does nothing, like JS: a stray `;` anywhere, including `};` after a function, a type or a class, and an empty loop body `for (…);`. (`if (c);` is rejected by TypeScript itself, TS1313.) |
| `debugger` | ⛔ TSN099 | No debugger natively. |
| `with` | ⛔ TS1101 | Not allowed in strict mode. |
| `try` / `catch` / `finally`, `throw` | ✅ | Errors are values natively (`Result` and labeled blocks, no unwinding); see *Error types* and [Errors](language.md#errors). |
| Swap `[a, b] = [b, a]` | ✅ | `std::mem::swap`, no copy of array elements. |
| Array destructuring `const [a, , b = 0] = arr` (also in parameters and `for … of`) | ✅ | Index reads on a `Vec` or a typed array; a default applies past the end, like JS; without a default a missing element is `undefined` in JS; natively also `undefined` if the element type allows it, otherwise a catchable `TypeError` from XTR (documented). Elements that are objects: [TSN017](errors/TSN017.md); rest (`...r`) and nested patterns: TSN099. |
| Object destructuring `const { x, y: b = 0 } = p` (also in parameters and `for … of`) | ✅ | Field reads on a record (numbers, booleans and strings; object fields: [TSN017](errors/TSN017.md)). A default only for an optional field (`x?: T`). Rest (`...r`) and nested patterns: TSN099. |
| Default parameters `f(x = 1)` | ✅ | The default applies only to `undefined` and is evaluated when the function starts, in order. Calls (also from JavaScript to an exported function) can leave trailing ones out. |
| Optional parameters `f(x?: T)` | ✅ | `T \| undefined` (`Option<T>`); calls can leave them out. |
| Rest parameters `...xs: T[]` | ✅ / 🟡 TSN099 | In functions (top-level, local, exported, async): an `Array<T>` that the call builds from the extra arguments, as in JS; without spreads and when the function does not change it, a Rust array on the stack (`&[a, b]`, no allocation: measured the same cost as a plain call). An exported one is called from JavaScript with the arguments one by one (a wrapper with the same `name` and `length` passes the Array to the bridge). Methods and constructors: [TSN099](errors/TSN099.md); a function with a rest parameter used as a value: [TSN118](errors/TSN118.md). |
| Spread in calls `f(...a)` | ✅ / ⛔ TSN099 | Into a rest parameter, mixed with plain arguments (`f(x, ...a, y, ...b)`): the Array of the rest parameter, built like `[...a, y, ...b]` (arrays, typed arrays, strings, `Map`/`Set` iteration; spreading a variable of records or arrays is [TSN017](errors/TSN017.md)). Spreading into fixed parameters depends on the length at run time: [TSN099](errors/TSN099.md). Also `Math.max`, `Math.min`, `Math.hypot` and `push`. Above Hermes's argument limit (its register stack: 130,991 arguments for a function, 131,003 for `Math`/`push`/`unshift`, 130,994 for `Array.of`) natively the same `RangeError` with Hermes's message; a deep JavaScript stack lowers Hermes's limit (see [Known differences](language.md#known-differences-between-javascript-and-native)). |
| Generators `function*`, `yield` | ⛔ TSN011/TSN099 | See *Scope decisions*. |
| `async function`, `await` | ✅ | Top-level `async function f(…): Promise<T>`; `await` of XTR async functions only. See [Promise / async](#promise--async-done-checked-on-the-ios-simulator-and-the-android-emulator). |
| Top-level `await` | ⛔ TSN010 | No module evaluation. |
| Strict mode | ✅ | Files are modules; TypeScript strict. |
| **TypeScript-only syntax** | | |
| Type annotations (`number`, `i32`, `f64`, `boolean`, `void`, typed arrays, records) | ✅ | Required on parameters and return types. |
| `type R = { … }` (record) | ✅ | `#[repr(C)] struct`. `export type` allowed. |
| `type Meters = f64` (alias of a scalar) | ⛔ TSN045 | Would look like a new type but is not one in TypeScript. |
| `interface` | ✅ / ⛔ TSN045 | An interface that is a plain list of fields (`interface P { x: f64 }`) is a record, exactly like `type P = { x: f64 }` (the same JavaScript object). `extends`, methods and a second declaration of the same name (TypeScript would merge them) are [TSN045](errors/TSN045.md). |
| `enum` / `const enum` | ✅ / ⛔ TSN099, TSN120 | Numeric (automatic, explicit, computed from literals and earlier members) and string enums: each member is its value natively (an `f64` literal, an `i32` where one is expected, or a string), `E` is `f64` or `string`, `E.A` as a type is that literal (record fields, tags of discriminated unions). Reverse mapping `E[x]` as in JS (the last member with that value; `undefined` for other numbers, used like a read that may not exist). In JavaScript the object Babel makes (React Native's preset compiles `const enum` like `enum`), the same values; at the boundary plain numbers (unchecked, like JS) and strings (checked like a union of literals); in `JSON.parse`, only the members of a numeric enum too. Heterogeneous enums ([TSN120](errors/TSN120.md)), `declare enum`, merged declarations, values Babel and tsc would not compute alike, `-0`, enums inside functions, the enum object as a value and an exhaustive `switch` over a numeric enum at the end of a function without `default` are [TSN099](errors/TSN099.md). See [Enums](language.md#enums). |
| Generics `<T>` (functions, methods, classes, type aliases, interfaces) | ✅ / 🟡 TSN083 | Monomorphized: one copy per list of concrete type arguments, made before every other pass, so each copy is compiled and checked as ordinary code (see [Generics](language.md#generics)). Type arguments written or inferred; where TypeScript infers `number`, `i32`/`f64` come from the annotations around the call, and a mix of `i32` and numbers (or a decimal literal) is `number`. Exported generic functions are ⛔ TSN082 (no concrete type); static members of generic classes, overridden generic methods, generic callbacks by name, ambiguous `instanceof` and polymorphic recursion are TSN083. |
| `T \| undefined`, `T \| null`, `T \| null \| undefined` | ✅ | `Option<T>`, or `TsnNu<T>` (three states) for both; narrowing is TypeScript's own. See [undefined and null](language.md#undefined-and-null). |
| Literal types and unions of literals (`'bus' \| 'train'`, `1 \| -1`, `true`) | ✅ | The primitive natively; exhaustive `switch` as TypeScript checks it. At the boundary a value outside the literals throws an `Error` (TypeScript cannot check it at run time). See [Unions and literal types](language.md#unions-and-literal-types). |
| Discriminated unions of records (`{ kind: 'a'; … } \| { kind: 'b'; … }`) | ✅ / ⛔ TSN121 | A Rust `enum`; narrowing is TypeScript's own (`if`, `switch`, early `return`). Every record needs a literal tag field ([TSN121](errors/TSN121.md), by design). Literal fields are constants ([TSN123](errors/TSN123.md)). Parameters, results, record and class fields, elements, `console`, the boundary; changed (written-back) parameters holding them: [TSN124](errors/TSN124.md). |
| Unions of different primitive types (`string \| f64`), records with primitives, `null`/`undefined` alone | 🟡 TSN120 | Would need a tagged value and `typeof` checks; use a discriminated union of records. |
| Tuple types `[f64, f64]`, `readonly [string, i32]` | ✅ / 🟡 TSN122 | A Rust tuple: literals, constant index, `length`, destructuring, parameters, results, fields, elements, `Map` entries (`[...m.entries()]`, `Array.from(m)`, `new Map(pairs)`); a JavaScript `Array` of exactly that length at the boundary. Variable index, element writes, optional/rest elements: [TSN122](errors/TSN122.md). |
| `T[]`, `Array<T>`, `readonly T[]`, `ReadonlyArray<T>`, `Map<K, V>`, `Set<T>` | ✅ | `Vec<T>`, insertion-ordered map/set; see [Dynamic data](#dynamic-data). A typed array inside one of them is [TSN011](errors/TSN011.md). |
| `Record<K, V>`, index signatures `{ [k: string]: V }` | ⛔ TSN011 | An object as a dictionary orders integer-like keys first (see *Scope decisions*); the message points to `Map<K, V>`. |
| `as` casts | 🟡 TSN099 | A no-op in JavaScript: `x as i32` would not convert. Use `i32(x)`/`f64(x)`. Accepted forms: `JSON.parse(text) as T` and `(e as Error).message`. |
| Non-null `x!` | ✅ | The value. Without one: used at once as an object (`x!.p`, `x!.m()`, `m.get(k)!.push(v)`, `x![i]`), the same catchable `TypeError` as Hermes, with its message (checked on the iOS simulator and the Android emulator); elsewhere a catchable `TypeError` from XTR with the expression and its line (`XTR: non-null assertion failed: a[i]! is undefined (file.xtr.ts:3)`) — JavaScript would go on with `undefined` (documented difference). `a[i]!` compiles wherever a proven `a[i]` does. See [language.md](language.md#non-null-assertions--and-elements-that-may-not-exist). |
| `satisfies` | ⛔ TSN099 | No structural checks to make. |
| `namespace`, `declare`, decorators | ⛔ TSN099 | Not part of the subset. |
| `any` | ⛔ TSN001 | By design. |

## Operators

| API | Status | Notes |
|---|---|---|
| `+ - * / %` on `f64` | ✅ | Rust `f64` ops, IEEE 754, same bits (`%` is `fmod`, like JS). |
| `+ - / %` on `i32` inside `\| 0` | ✅ | `wrapping_add/sub`, `tsn_idiv`/`tsn_irem`. Where an `i32` is required and there is no `\| 0`: [TSN021](errors/TSN021.md)/[TSN023](errors/TSN023.md); anywhere else the operation is on numbers, as JavaScript. |
| `*` on `i32` | ✅ | `Math.imul` → `wrapping_mul`; bare `*` where an `i32` is required is [TSN022](errors/TSN022.md); elsewhere a number. |
| Unary `-` | ✅ | Numbers: `-x`; `i32`: `(-x) \| 0` → `wrapping_neg`; `-x` where an `i32` is required: [TSN024](errors/TSN024.md); elsewhere a number (`-0` included). |
| Unary `+` | ✅ | Identity on `f64` and `i32`; on a `boolean` it is [TSN013](errors/TSN013.md) (write `Number(b)`). |
| `**` | ✅ | On numbers (an `i32` operand is converted), exactly `Math.pow`. |
| `++`, `--` (statement) | ✅ | `+= 1`; on `i32` they wrap natively past 2^31 (known difference). |
| `++`, `--` inside an expression | ✅ | On a variable, a record field, a class field or accessor (also `this.n++`): the old value (`x++`) or the new one (`++x`), the place evaluated once, operands left to right as in JavaScript. On an element of a typed array or of an array of numbers (`a[i]++`, `++a[i]`, as a statement or a value): computed with numbers and stored with the element's conversion, the value is JavaScript's (`++a[i]` on an `Int8Array` holding `127` gives `128`); `a[i]!++` (what TypeScript asks for with `noUncheckedIndexedAccess`) is the same; checked on the iOS simulator and the Android emulator. |
| `=` | ✅ (statement) | As an expression value: ⛔ TSN099. |
| `+= -= *= /= %=` on `f64` | ✅ | Also on `Float64Array` elements and local record fields. |
| Compound arithmetic assignment on `i32` | ⛔ TSN027 | `+= -= *= /= %=`: write `x = (x + y) \| 0`. The bitwise ones are allowed (below). |
| `**=` | ✅ | On `f64` variables, `Float64Array` elements and local record fields. |
| `< <= > >=` | ✅ | `f64` and `i32`; `NaN` compares false. |
| `===`, `!==` | ✅ | Numbers, booleans and strings. Records: [TSN013](errors/TSN013.md) (identity vs copy). |
| `==`, `!=` | ⛔ TSN003 | By design. The exception is a comparison with `null`/`undefined` (`x == null`: either of them), which is exact and allowed. |
| `&&`, `\|\|`, `!` | ✅ | With JavaScript's truthiness: `a \|\| b` and `a && b` return the operand (see *Truthiness* under [Boolean](#boolean)). |
| `&&=`, `\|\|=` | ✅ | On `boolean` variables and record fields: `if x { x = y }` (the right side is evaluated only when JavaScript evaluates it). |
| `??`, `??=` | ✅ | On optionals (`match`); the right side runs only when JavaScript runs it. On a value that is never `undefined`/`null`, the left side. |
| `?.` | ✅ | Field, method call and index (`p?.x`, `a?.find(cb)`, `a?.[i]`); the chain stops at the first `undefined`/`null`. On a value that is not optional it is `.`. Not yet to change an object ([TSN099](errors/TSN099.md)). |
| `? :` | ✅ | `if c { a } else { b }`; only the chosen branch runs. |
| `x \| 0` | ✅ | Identity on `i32`; on a number, JavaScript's `ToInt32` (`tsn_to_int32`: modulo 2^32, `NaN`/`±Infinity` → 0). |
| `&`, `\|`, `^` | ✅ | Rust `& \| ^` on `i32`. Each operand may be a modular chain like inside `\| 0` (`(a + b) & 0xff`); a number operand goes through `ToInt32`, as in JavaScript. |
| `~` | ✅ | Rust `!x` on `i32`. |
| `<<`, `>>` | ✅ | `wrapping_shl`/`wrapping_shr` (count masked `& 31`, like JS; negative counts too). |
| `>>>` | ✅ | The result is a uint32, so `a >>> b` is an **`f64`** (`(a as u32 >> n) as f64`, the exact JS value); `(a >>> b) \| 0` or `>>>` inside another bitwise operator gives its bits as an `i32`. Using it directly as an `i32` is [TSN013](errors/TSN013.md). |
| `&= \|= ^= <<= >>= >>>=` | ✅ | On `i32` variables, `Int32Array` elements and local record fields; on number variables and elements of `Float64Array`, `Float32Array` and `number[]` (the result stored as a number). `>>>=` on an `i32` is [TSN027](errors/TSN027.md) (write `x = (x >>> y) \| 0`). |
| Comma `,` | ✅ | Only between statements: in `for` init/update (`i++, j--`) and expression statements. As a value: ⛔. |
| `typeof` | ⛔ TSN008/TSN099 | Static types. |
| `instanceof` | ✅ on a caught error and between classes of the file | `e instanceof <ErrorClass>` (also a custom error class) with the variable of a `catch` (Rust: a test of the error's class), and `x instanceof C` with `x` an instance of a class of the file (a test of its tag). Anything else is [TSN048](errors/TSN048.md): every other value has one static type. |
| `in` | ⛔ TSN008 | Static shapes. |
| `delete` | ⛔ TSN004 | Fixed shapes. |
| `void expr` | ⛔ TSN099 | No use. |
| `super`, `this` | ✅ in classes | In the members of a class (and arrow functions inside them); outside a class `this` is [TSN005](errors/TSN005.md). See [Classes](language.md#classes). |
| `new.target` | ⛔ TSN099 | No use without dynamic class objects. |
| String `+` (concatenation) | ✅ | UTF-16; a chain writes one buffer, `+=` appends in place. See [String](#string). |

## Number / numeric literals

| API | Status | Notes |
|---|---|---|
| Decimal literals `1`, `1.5` | ✅ | Typed by context (`i32` or number); `f64` text is re-parsed by rustc with correct rounding, same double as JS. |
| Exponent `1e300`, `1.5e-7` | ✅ | Same. |
| Hexadecimal `0xff` | ✅ | |
| Binary `0b101`, octal `0o17` | ✅ | |
| Numeric separators `1_000` | ✅ | |
| Legacy octal `017` | ⛔ TS1121 | Not allowed in strict mode. |
| `i32` literal out of range | ⛔ TSN014 | Where an `i32` is required it must fit in 32 bits; elsewhere (`a & 0xffffffff`) it is a number. |
| `-0` | ✅ | `-0.0_f64`. |
| `NaN`, `Infinity` | ✅ | `NaN` is Hermes's constant (`0xfff8…`, with the sign bit), `Infinity` is `f64::INFINITY`. The sign of a `NaN` shows in typed-array bytes and in Android's `Intl` (`-NaN`); a `NaN` returned through the bridge loses it (Hermes canonicalizes JSI numbers): see [Known differences](language.md#known-differences-between-javascript-and-native). |
| BigInt literal `1n` | ⛔ TSN099 | See *BigInt*. |
| `f64(x)` (prelude) | ✅ | `x as f64`, exact. |
| `i32(x)` (prelude) | ✅ | `x as i32` (truncate, saturate, NaN → 0); in JS the prelude does the same. |

## Math

| API | Status | Notes |
|---|---|---|
| `Math.abs` | ✅ | `f64::abs`; on `i32` inside `\| 0` → `wrapping_abs` ([TSN025](errors/TSN025.md)). |
| `Math.sqrt` | ✅ | `f64::sqrt`: correctly rounded by IEEE 754, same bits everywhere. |
| `Math.floor` | ✅ | `f64::floor`; identity on `i32`. |
| `Math.ceil` | ✅ | `f64::ceil`; keeps `-0`. |
| `Math.trunc` | ✅ | `f64::trunc`. |
| `Math.round` | ✅ | `tsn_round`, Hermes's algorithm (halves toward +∞, `-0` kept, ≥ 2^52 unchanged). |
| `Math.sign` | ✅ | `tsn_sign`; `i32::signum` on `i32`. |
| `Math.hypot` | ✅ | `tsn_hypot`: the Hermes/V8 algorithm (Kahan sum of scaled squares), not the system `hypot`. Also with spread (`Math.hypot(...v)`). |
| `Math.imul` | ✅ | `wrapping_mul`. |
| `Math.min`, `Math.max` (2 arguments) | ✅ | `tsn_min`/`tsn_max` (JS rules for `NaN` and `-0`); `i32::min/max`. |
| `Math.min`, `Math.max` (1 or 3+ arguments, 0 arguments) | ✅ | Left fold of the 2-argument version (every argument evaluated, in order); `Math.max()` is `-Infinity`, `Math.min()` is `Infinity`. All `i32` gives an `i32`; mixed, numbers. With spread (`Math.max(...xs)`, `Math.min(0, ...a, ...s)`): the same fold over every number, in order, without copying them. |
| `Math.PI`, `E`, `LN2`, `LN10`, `LOG2E`, `LOG10E`, `SQRT2`, `SQRT1_2` | ✅ | `std::f64::consts::*`, the same doubles. |
| `Math.fround` | ✅ | `(x as f32) as f64`: IEEE round-to-nearest-even, exact (f32 subnormals and overflow to `Infinity` included). |
| `Math.clz32` | ✅ | `(x as u32).leading_zeros()`, an `i32`; an `f64` argument goes through JavaScript's modular `ToUint32` (`tsn_to_int32`), not Rust's saturating `as`. |
| `Math.f16round` (ES2025) | ⛔ TSN099 | Not in Hermes (React Native 0.88/0.89, checked in the engine): the JavaScript side would throw a `TypeError`. Cheap natively (round to binary16 in software) once Hermes has it. |
| `Math.random` | ✅ (known difference) | Uniform in `[0, 1)` with 53 random bits, but **not the same sequence** as Hermes: natively a per-thread splitmix64 seeded from the OS (Hermes: its own engine, also randomly seeded, so its sequence is not reproducible either). See [Known differences](language.md#known-differences-between-javascript-and-native). |
| `Math.pow` | ✅ | Platform `pow` (same symbol as Hermes, through an opaque pointer) plus Hermes's `expOp` special cases: `y` NaN → `NaN`, `y == ±0` → `1`, `\|x\| == 1` and `y` infinite → `NaN`. Node/Jest (V8) may differ in the last bit. |
| `Math.exp` | ✅ | Same `libm` symbol as Hermes (`exp`), called through an opaque function pointer so it is never constant-folded or rewritten. Bit-identical to Hermes on the same device; V8 (Node/Jest) may differ in the last bits (≤ 2 ULP measured). |
| `Math.expm1` | ✅ | Same as `exp`. |
| `Math.log` | ✅ | Same as `exp`. |
| `Math.log1p` | ✅ | Same as `exp`. |
| `Math.log2` | ✅ | Same as `exp`. |
| `Math.log10` | ✅ | Same as `exp`. |
| `Math.sin` | ✅ | Same as `exp`. |
| `Math.cos` | ✅ | Same as `exp`. |
| `Math.tan` | ✅ | Same as `exp`. |
| `Math.asin` | ✅ | Same as `exp`. |
| `Math.acos` | ✅ | Same as `exp`. |
| `Math.atan` | ✅ | Same as `exp`. |
| `Math.atan2` | ✅ | Same as `exp`. |
| `Math.sinh` | ✅ | Same as `exp`. |
| `Math.cosh` | ✅ | Same as `exp`. |
| `Math.tanh` | ✅ | Same as `exp`. |
| `Math.asinh` | ✅ | Same as `exp`. |
| `Math.acosh` | ✅ | Same as `exp`. |
| `Math.atanh` | ✅ | Same as `exp`. |
| `Math.cbrt` | ✅ | Same as `exp`. |

## Number

| API | Status | Notes |
|---|---|---|
| `number` type | ✅ | The same type as `f64` (a double), with JavaScript's results for every operation. `i32` → `number` is implicit (exact); `number` → `i32` only where the compiler proves an integer in range, else [TSN110](errors/TSN110.md). Loop counters, integer `const`s and `++` counters are 64-bit integers internally when that gives the same double (see [Numbers](language.md#numbers)). |
| `Number.EPSILON` | ✅ | `f64::EPSILON`, same double. |
| `Number.MAX_VALUE` | ✅ | `f64::MAX`. |
| `Number.MIN_VALUE` | ✅ | Smallest subnormal (`5e-324`, `f64::from_bits(1)`), **not** Rust's `f64::MIN_POSITIVE`. |
| `Number.MAX_SAFE_INTEGER`, `MIN_SAFE_INTEGER` | ✅ | `±(2^53 − 1)` as `f64`. |
| `Number.POSITIVE_INFINITY`, `NEGATIVE_INFINITY`, `Number.NaN` | ✅ | Constants. |
| `Number.isNaN` | ✅ | `f64::is_nan`; on an `i32`, `false` (the argument is still evaluated). A `boolean` argument: [TSN013](errors/TSN013.md). |
| `Number.isFinite` | ✅ | `f64::is_finite`; on an `i32`, `true`. |
| `Number.isInteger` | ✅ | `x.is_finite() && x.trunc() == x`; on an `i32`, `true`. |
| `Number.isSafeInteger` | ✅ | Plus `abs ≤ 2^53 − 1`; on an `i32`, `true`. |
| `Number.parseFloat`, `Number.parseInt` | ✅ | Same as the globals. |
| `Number(x)` (from `i32`/`boolean`/`string`) | ✅ | Same as `f64(x)`; `true` → `1`; identity on `f64`; `Number()` is `0`. From a string: StringToNumber (trim of the JS white space, `0x`/`0o`/`0b`, `Infinity`, correctly rounded), bit for bit with Node. |
| `new Number(x)` | ⛔ TSN099 | Wrapper objects. |
| `Number.prototype.toString(radix)` | ✅ / 🟡 TSN099 | ✅ radix 10 (ECMAScript shortest round-trip format, bit for bit with Node) and any radix on an `i32`. 🟡 Other radices on an `f64`: the digits of a fraction are implementation-defined (copy Hermes's algorithm). |
| `Number.prototype.toFixed` | ✅ | Exact decimal expansion, ties up as the spec says (the same as Hermes on devices, ties included); out of range: `RangeError`. |
| `Number.prototype.toExponential` | ✅ | Same; without argument, the shortest digits. |
| `Number.prototype.toPrecision` | ✅ | Same as `toExponential`. |
| `Number.prototype.toLocaleString` | ✅ | Asked to the runtime ([Intl](language.md#intl-and-locale-dependent-methods)). |
| `Number.prototype.valueOf` | ⛔ TSN099 | No wrapper objects; no use. |

## BigInt

| API | Status | Notes |
|---|---|---|
| `bigint` type, literals `1n` | ⛔ TSN011/TSN099 | Deferred; candidate for a later `i64` type (see *Scope decisions*). Obstacle: arbitrary precision on the heap; JSI `BigInt` converts only to/from 64 bits. |
| `BigInt(x)` | ⛔ TSN099 | Same. |
| `BigInt.asIntN` | ⛔ TSN099 | Would be the `i64` wrapping form (like `\| 0` for `i32`). |
| `BigInt.asUintN` | ⛔ TSN099 | Same, `u64`. |
| `BigInt.prototype.toString`, `toLocaleString`, `valueOf` | ⛔ TSN099 | Same. |
| Operators on `bigint` (`+ - * / % ** & \| ^ << >> ~`) | ⛔ TSN011 | Same; `/` truncates and throws on zero in JS. |

## Boolean

| API | Status | Notes |
|---|---|---|
| `boolean` type, `true`, `false` | ✅ | Rust `bool`. |
| `!`, `&&`, `\|\|`, `===`, `!==` | ✅ | See *Operators*. |
| Truthiness (`if (n)`, `!s`, `while (x)`, `c ? a : b`) | ✅ | ToBoolean of JavaScript: a number is false for `0`, `-0` and `NaN`, a string when empty, an optional when `undefined`/`null` (else by its type), an object always true. `a \|\| b` and `a && b` return the operand (short-circuit). A condition that can only be an object, or `\|\|`/`&&` with two different types: [TSN013](errors/TSN013.md). ESLint `xtrjs/prefer-nullish` suggests `??` for `x \|\| d` on an optional number or string. |
| `Boolean(x)` | ✅ | On `f64`: `x != 0 && !x.is_nan()`; on `i32`: `x != 0`; identity on `boolean`; `Boolean()` is `false`. Arrays and records: [TSN013](errors/TSN013.md) (always `true` in JavaScript). |
| `new Boolean(x)` | ⛔ TSN099 | Wrapper objects. |
| `Boolean.prototype.toString` | ✅ | `"true"`/`"false"`. |
| `Boolean.prototype.valueOf` | ⛔ TSN099 | No use. |

## TypedArrays

### Element types and constructors

| API | Status | Notes |
|---|---|---|
| `Float64Array` | ✅ | Parameter `&[f64]`/`&mut [f64]` over the JS `ArrayBuffer` (zero copy); local/return `Vec<f64>`, returned without a copy: the JS `ArrayBuffer` wraps the native buffer (`jsi::MutableBuffer`, size reported as external memory), also inside a returned record. Returning a parameter as is: [TSN017](errors/TSN017.md) (JS would return the same object). |
| `Int32Array` | ✅ | Same with `i32`. |
| `Float32Array` | ✅ | `&[f32]`/`Vec<f32>`. Writes take an `f64` and round with `as f32` (nearest, ties to even, same as JS); reads widen to `f64` exactly. |
| `Int8Array`, `Int16Array` | ✅ | `&[i8]`/`&[i16]`. Writes of an `f64` apply JS's modular `ToInt8`/`ToInt16` (through `ToInt32`; Rust `as` from `f64` saturates); of an `i32`, `as` (modular). Reads are `i32`. |
| `Uint8Array`, `Uint16Array` | ✅ | Same, modular `ToUint8`/`ToUint16`. |
| `Uint32Array` | ✅ | Reads are `f64` (values up to 2^32 − 1 do not fit in `i32`); as an operand of a bitwise operator an element is its 32 bits (`ToInt32`), so `(h ^ u[i]) \| 0` is exact. |
| `Uint8ClampedArray` | ✅ | `ToUint8Clamp`: `NaN`/negatives 0, ≥ 255 255, otherwise `round_ties_even` (not `Math.round`); an `i32` is clamped. |
| `Float16Array` (ES2025) | ⛔ TSN099 | Not in Hermes (React Native 0.88/0.89, checked in the engine): `new Float16Array` would throw a `ReferenceError` in JavaScript. Once Hermes has it: a `u16` buffer with software binary16 conversion. |
| `BigInt64Array`, `BigUint64Array` | ⛔ TSN011 | With `BigInt`. |
| `new T(n)` | ✅ | `vec![0; n]`; negative `n` throws `RangeError`, like JS (catchable, with Hermes's message). |
| `new T()` | ✅ | Empty `Vec`. |
| `new T(typedArray)` (copy, with conversion) | ✅ | Each element read and stored with the conversion of the target type (as above). |
| `new T([1, 2, 3])` (array literal) | ✅ | Any expressions as elements (each stored with the conversion of `T`); no spread or holes ([TSN028](errors/TSN028.md)). |
| `new T(buffer, byteOffset, length)` | ⛔ TSN030 | A view over another buffer is an alias (TSN017) and needs `ArrayBuffer`. |
| `new T(iterable)` | ⛔ TSN099 | No iterator protocol. |
| `T.from(typedArray, mapFn?)` | ✅ | Copy (also from an array literal) + optional inline `mapFn(v, i)`; the source values are read before the first call, as in JS. |
| `T.of(...)` | ✅ | Same as the literal form. |
| `T.BYTES_PER_ELEMENT`, `prototype.BYTES_PER_ELEMENT` | ✅ | `i32` constant. |

### `%TypedArray%.prototype`

| API | Status | Notes |
|---|---|---|
| `[i]` read / write | ✅ | A proven index (a loop over the array, a check before, `j < m` with `const m = (a.length - 1) \| 0`, or a guard such as `if (b.length < m) throw …` / `if (b.length !== n \|\| c.length !== n) return` before the loop) is a plain Rust index. Otherwise the read gives JavaScript's result where it is used (`NaN` in arithmetic, `"undefined"` in text, `?? d`, `T \| undefined`, Hermes's `TypeError` for `ps[i].x`) or is [TSN135](errors/TSN135.md); a write past the end is ignored, as in Hermes, and a negative or fractional index throws a catchable `RangeError` (`XTR: …`). See [language.md](language.md#non-null-assertions--and-elements-that-may-not-exist). |
| `length` | ✅ | `len() as i32`. |
| `at(i)` | ✅ | Negative index from the end. Out of range `undefined` on both sides (`T \| undefined`); `a.at(i)!` throws a catchable XTR `TypeError` when out of range. |
| `byteLength` | ✅ | `len * size` (`i32`). |
| `byteOffset` | ⛔ TSN099 | Natively a parameter is a slice without its offset in the JS buffer; the value would differ. |
| `buffer` | ⛔ TSN099 | Exposes the `ArrayBuffer` (aliasing). |
| `copyWithin` | ✅ | `slice::copy_within` with JS index clamping. As a statement (it returns the same array). |
| `entries()` | ✅ | Only as `for (const [i, v] of a.entries())`; elsewhere TSN099. |
| `keys()` | ✅ | Only in `for … of`. |
| `values()`, `[Symbol.iterator]` | ✅ | As `for (const v of a)` or `for (const v of a.values())`; elsewhere TSN099. |
| `every(cb)` | ✅ | Inlined callback `(v, i)`; stops at the first `false`. Predicates return a `boolean`. |
| `some(cb)` | ✅ | Same; stops at the first `true`. |
| `fill(v, start?, end?)` | ✅ | `slice::fill`; value converted once like a store. A statement, or a value on a new array (`new T(n).fill(1)`). |
| `filter(cb)` | ✅ | A new array of the kept elements (the values read before the call). |
| `find(cb)` | ✅ | `undefined` when nothing matches, on both sides (`T \| undefined`); `a.find(cb)!` throws a catchable XTR `TypeError` when nothing matches. |
| `findIndex(cb)` | ✅ | `-1` when not found: exact. |
| `findLast(cb)` (ES2023) | ✅ | Lib `es2023.array`; like `find`, from the end (`T \| undefined`). |
| `findLastIndex(cb)` (ES2023) | ✅ | From the end. |
| `forEach(cb)` | ✅ | Plain loop; a statement (it returns `undefined`). |
| `includes(v)` | ✅ | SameValueZero: finds `NaN`; with `fromIndex`. |
| `indexOf(v)` | ✅ | Strict equality: never finds `NaN`; with `fromIndex`. |
| `lastIndexOf(v)` | ✅ | Same as `indexOf`. |
| `join(sep)` | ✅ | `Number::toString` per element (a `Float32Array` element widened to `f64`, as JS). |
| `map(cb)` | ✅ | Same element type as the source; each result stored with the conversion of that type. Elements are read in each step (a callback that writes the array is seen, as in JS). |
| `reduce(cb, init)` | ✅ | Left fold; the accumulator is a number, a boolean or a record (from `init`, the context or the first parameter's annotation). Without `init` an empty array throws `TypeError`, like JS (catchable). |
| `reduceRight(cb, init)` | ✅ | Same, from the right. |
| `reverse()` | ✅ | In place: a parameter becomes writable. |
| `set(source, offset?)` | ✅ | From a typed array of any type (converted), a view or an array literal. The same array (`a.set(a.subarray(…), k)`) is `copy_within`, as JS. Out of bounds: `RangeError`, like JS (catchable). |
| `slice(start?, end?)` | ✅ | New array, JS index clamping. |
| `sort()` | ✅ | Numeric order with `-0` before `+0` and every `NaN` last (not Rust's `total_cmp`, which puts `-NaN` first). |
| `sort(cmp)` | ✅ | Like the spec: a copy of the values is sorted, then written back. Own stable merge sort that never panics (Rust's `sort_by` may panic on an inconsistent order). Same result as JS for a consistent comparator **without ties between different values**; with ties Hermes may differ (its comparator sort is a quicksort, not stable) and with an inconsistent comparator the order is unspecified (documented). `a - b` between `i32` is computed in `f64`. |
| `subarray(start?, end?)` | ✅ | A view (`&a[s..e]`/`&mut a[s..e]`, the same memory as JS): only as the receiver of a method, a `for … of` iterable, the source of `set` or a function argument; stored or returned it is an alias (TSN017). Two views of one array passed to a call where one is written: TSN016 even if disjoint. |
| `toLocaleString()` | 🟡 TSN099 | Calls each element's `toLocaleString`; use `map((x) => x.toLocaleString()).join()`. |
| `toReversed()` (ES2023) | ⛔ TSN099 | Hermes does not implement it on typed arrays (checked in its source for React Native 0.88/0.89, which has the `Array` one): the JavaScript side would throw. Use `slice()` then `reverse()`. |
| `toSorted(cmp?)` (ES2023) | ⛔ TSN099 | Same: not in Hermes. Use `slice()` then `sort()`. |
| `toString()` | ✅ | Same as `join(",")`. |
| `with(i, v)` (ES2023) | ⛔ TSN099 | Same: not in Hermes. Copy and write the element. |

### ArrayBuffer and DataView

| API | Status | Notes |
|---|---|---|
| `ArrayBuffer` type, `new ArrayBuffer(n)` | ⛔ TSN011/TSN099 | Several views over one buffer are aliases the borrow checker cannot see; ownership is shared with the JS GC. |
| `ArrayBuffer.isView` | ⛔ TSN099 | Static types. |
| `ArrayBuffer.prototype.byteLength`, `slice` | ⛔ TSN099 | With `ArrayBuffer`. |
| Resizable buffers (`resize`, `maxByteLength`, `resizable`) (ES2024) | ⛔ TS2550 | Resizing a buffer native code may be reading through a slice; use `Array<T>` for growable data. |
| `transfer`, `transferToFixedLength`, `detached` (ES2024) | ⛔ TS2550 | Detaching a buffer native code is reading is unsafe across JSI. |
| `SharedArrayBuffer` | ⛔ TSN099 | See *Atomics*. |
| `DataView` constructor | 🟡 TSN099 | Useful for binary parsing; obstacle: it aliases the buffer of another array. Plan: a read-only view over a `Uint8Array` parameter only. |
| `DataView.prototype.getInt8/getUint8/getInt16/getUint16/getInt32/getUint32` | 🟡 TSN099 | `from_le_bytes`/`from_be_bytes` with the `littleEndian` flag (default big-endian). |
| `DataView.prototype.getFloat32/getFloat64` | 🟡 TSN099 | Same; exact. |
| `DataView.prototype.getFloat16/setFloat16` (ES2025) | ⛔ TSN099 | Not in Hermes (React Native 0.88/0.89); `DataView` itself is not supported yet either. |
| `DataView.prototype.getBigInt64/getBigUint64` | ⛔ TSN099 | With `BigInt`. |
| `DataView.prototype.set*` | 🟡 TSN099 | Writable view: aliasing rules as for writable parameters. |
| `DataView.prototype.buffer/byteLength/byteOffset` | ⛔ TSN099 | As for typed arrays. |

## Array

Done for numbers, booleans, strings, records and arrays as elements. `Array<T>`/`T[]` is a Rust `Vec<T>`: growable, fast inside a kernel, with callbacks as for typed arrays.

- **Boundary cost:** an `Array` passed to or returned from an exported function is copied element by element on every call (see [boundary.md](boundary.md)); for large numeric data use typed arrays.
- **Sharing:** the rules of [language.md](language.md#one-object-one-owner) keep JavaScript's shared references and native values equal: a changed parameter is written back into the caller's objects, storing a variable moves it ([TSN017](errors/TSN017.md), [TSN046](errors/TSN046.md)).
- **Equality** in `indexOf`/`includes` is numeric, boolean or string (code unit by code unit); arrays of records compare identity in JavaScript: ⛔.

| API | Status | Notes |
|---|---|---|
| `T[]`, `Array<T>`, `ReadonlyArray<T>` types | ✅ | `Vec<T>`; parameters are `&[T]`, or `&mut Vec<T>` when the function changes them (written back into the same JS array, see [Changing a parameter](language.md#changing-a-parameter)). At the boundary: element-by-element copy through the registry. |
| Array literal `[1, 2]` | ✅ | `vec![…]`; element type from the context or the first non-literal element. |
| Spread `[...a, x]` | ✅ | From arrays, typed arrays, strings (one element per code point, like the string iterator) and `Map`/`Set` iteration (`[...m.keys()]`, `[...s]`); spreading a variable that holds records or arrays is [TSN017](errors/TSN017.md) (shared references in JS). |
| `length` (read) | ✅ | `len() as i32`. |
| `length` (write) | ✅ | Shrinks (`truncate`); negative: `RangeError`; growing creates holes in JS (natively a catchable `RangeError`, documented). |
| Holes, sparse arrays, writes past `length` | ⛔ TSN028/TSN052 | No `Vec` equivalent: holes in literals and `new Array(n)` are rejected; a write at `length` appends, past it JS grows with holes and natively it throws a catchable `RangeError` (documented difference). |
| `new Array(n)`, `Array(n)` | ✅ / ⛔ TSN052 | Only as `new Array<T>(n).fill(v)` (also without `<T>`: the type of `v`; negative `n`: `RangeError`); alone it creates `n` holes. |
| `Array.from(arrayLike, mapFn?)` | ✅ | From arrays, typed arrays and `{ length: n }` with a map function (without one: [TSN052](errors/TSN052.md)); from a `Set` and from `m.keys()`/`m.values()`. |
| `Array.of` | ✅ | Same as a literal (also with spread). |
| `Array.fromAsync` (ES2024) | ⛔ TS2550 | Async iteration. |
| `Array.isArray` | ⛔ TSN099 | Static types. |
| `push` | ✅ | `Vec::push` (amortized O(1)); returns the new length; spread arguments. |
| `pop` | ✅ | `T \| undefined`: `undefined` when empty, as in JS; `a.pop()!` throws a catchable XTR `TypeError` when empty. |
| `shift` | ✅ | O(n) like JS; `T \| undefined` like `pop`. |
| `unshift` | ✅ | O(n). |
| `splice` | ✅ | Returns the removed elements; argument clamping as in the spec. |
| `toSpliced` (ES2023) | ✅ | `splice` on a copy, same argument clamping; Hermes implements it. Arrays of records or arrays: [TSN017](errors/TSN017.md) (shared references). |
| `concat` | ✅ | Arrays of the same element type and single values; arrays of records or arrays: [TSN017](errors/TSN017.md) (shallow copy). |
| `flat`, `flatMap` | ✅ | `flat(depth)` with a number literal (the type depends on it; `flat(Infinity)` is untyped in TypeScript too: TSN099): nested loops over `min(depth, levels)` levels. If what remains are objects, the result shares them in JS: [TSN017](errors/TSN017.md) unless the array is a new value (then they are moved). `flatMap(cb)`: the callback returns an array (a new value, moved into the result) or one element. |
| `at` | ✅ | Negative from the end; `undefined` out of range (`T \| undefined`); `!` throws a catchable XTR `TypeError`. |
| `copyWithin` | ✅ | `copy_within` with JS index clamping (strings cloned); a statement (it returns the same array). Arrays of records or arrays: [TSN017](errors/TSN017.md) (two positions would be one object in JS). |
| `entries`, `keys`, `values`, `[Symbol.iterator]` | ✅ | In `for … of` (`for (const [i, v] of a.entries())`). |
| `every`, `some` | ✅ | Inlined callbacks (as for typed arrays). |
| `fill` | ✅ | With a range; a record value on an array of records is [TSN017](errors/TSN017.md) (the same object in every slot in JS). |
| `filter` | ✅ | New `Vec`; arrays of records or arrays: [TSN017](errors/TSN017.md) (shared references). |
| `find`, `findLast` (ES2023) | ✅ | `undefined` when not found (`T \| undefined`); `!` throws a catchable XTR `TypeError`; a record or array result is borrowed (read it, do not store it). |
| `findIndex`, `findLastIndex` (ES2023) | ✅ | `-1` when not found: exact. |
| `forEach` | ✅ | Loop over the length at the start, like JS; the array cannot be shortened in the callback ([TSN051](errors/TSN051.md)). |
| `includes` | ✅ | SameValueZero (finds `NaN`); numbers, booleans and strings. |
| `indexOf`, `lastIndexOf` | ✅ | Strict equality (never finds `NaN`); numbers, booleans and strings only. |
| `join` | ✅ | Each element as JavaScript converts it (`Number::toString`, `true`/`false`); arrays of records or arrays TSN099. |
| `map` | ✅ | New `Vec<U>` (the element type may change); returning the element itself when it is a record: [TSN017](errors/TSN017.md). |
| `reduce`, `reduceRight` | ✅ | Empty without initial value throws `TypeError` (catchable natively too); the accumulator can be an array. |
| `reverse` | ✅ | In place. |
| `slice` | ✅ | New `Vec`, JS index clamping; arrays of records or arrays: [TSN017](errors/TSN017.md). |
| `sort()` without comparator | ✅ | By **string** conversion, code unit by code unit, stable (`[10, 9, 1].sort()` is `[1, 10, 9]`), with the exact `Number::toString`; `string[]` by code units; arrays of records or arrays TSN053. |
| `sort(cmp)` | ✅ | Stable merge sort; identical for consistent comparators (see [Typed arrays](#typed-arrays-done)). |
| `toReversed`, `with` (ES2023) | ✅ | New `Vec`; `with` out of range throws `RangeError` (Hermes's message, `invalid or out-of-range index`). Arrays of records or arrays: [TSN017](errors/TSN017.md). |
| `toSorted(cmp)` (ES2023) | ⛔ TSN099 | Hermes (React Native 0.88/0.89, checked in its source) does not implement `Array.prototype.toSorted`: the JavaScript side would throw. Use `slice()` then `sort()`. |
| `toString` | ✅ | Same as `join(",")`. |
| `toLocaleString` | 🟡 TSN099 | Not on the array itself; use `Array.from(a, (x) => x.toLocaleString()).join()`. |
| Arrays of strings, of arrays, of records | ✅ | `Vec<TsnStr>` (elements shared, like numbers copied), `Vec<Vec<T>>`, `Vec<P>`; storing a local moves it, parts of objects cannot be stored ([TSN017](errors/TSN017.md)). Arrays of maps or sets: 🟡 [TSN099](errors/TSN099.md); of typed arrays: ⛔ [TSN011](errors/TSN011.md) (see *Typed arrays inside other objects* in [language.md](language.md#typed-arrays-inside-other-objects)). |

## String

Done except what the rows say ([language.md](language.md#strings)). A string is UTF-16 code units natively (`TsnStr`, shared, appended in place), so every index, length and comparison is JavaScript's; it crosses JSI as UTF-16 (`getStringData`/`createFromUtf16`), without loss; a parameter is copied only when read (see [Strings](#strings-done)). Every ✅ row is compared with Node unit for unit in `tests/strings.test.ts` (ASCII, accents, emoji, lone surrogates, Unicode white space).

| API | Status | Notes |
|---|---|---|
| `string` type, literals | ✅ | `TsnStr` (`Arc<Vec<u16>>`): sharing on assignment, copy on write. Parameters, results, locals, `Array` elements, record fields, `Map`/`Set` keys and `Map` values. |
| Template literals `` `a${x}` `` | ✅ | One buffer per template; numbers with `Number::toString`. |
| Tagged templates | ⛔ TSN008 | The tag receives a frozen strings array with a `raw` property, cached per call site (identity): low value. |
| `String.raw` | 🟡 TSN008 | A tag: static at compile time, low value. |
| `+`, `+=` (concatenation) | ✅ | A chain `a + b + c` writes one buffer; `s += x` appends in place when `s` is not shared (linear loops). |
| `===`, `!==`, `<`, `<=`, `>`, `>=` | ✅ | Code-unit order (not UTF-8 byte order: they differ above U+FFFF vs U+E000–U+FFFF). |
| `length` | ✅ | Code units. |
| `[i]` index | ✅ | One code unit; out of range it is `undefined` in JS, and natively the same result where it is used (`'x' + s[i]` gives `xundefined`, `s[i] ?? d`, `string \| undefined`) or [TSN135](errors/TSN135.md). |
| `String(x)` | ✅ | Numbers with `Number::toString` (shortest round-trip, JS exponent rules), booleans, strings. |
| `String.fromCharCode` | ✅ | `ToUint16` of each argument (modular). |
| `String.fromCodePoint` | ✅ | An invalid code point throws `RangeError` (catchable). |
| `at` | ✅ | `string \| undefined`: `undefined` out of range on both sides. |
| `charAt` | ✅ | `""` out of range. |
| `charCodeAt` | ✅ | Code unit or `NaN` (`f64`). |
| `codePointAt` | ✅ | Pairs surrogates; `i32 \| undefined`, `undefined` out of range on both sides. |
| `concat` | ✅ | Same buffer as `+`. |
| `endsWith`, `startsWith` | ✅ | Code-unit comparison, positions clamped. |
| `includes`, `indexOf`, `lastIndexOf` | ✅ | Code-unit search; position clamping as in the spec (empty pattern included). |
| `isWellFormed`, `toWellFormed` (ES2024) | ✅ | Over the UTF-16 units: a lone surrogate (high without a low after it, or low without a high before it) makes it `false` and becomes U+FFFD; a well-formed string is returned shared, without a copy. |
| `localeCompare` | ✅ | Asked to the runtime; in a `sort` comparator 1.8 µs per comparison (a `Collator` 0.6 µs). |
| `match`, `matchAll`, `search` | ⛔ TSN008 | Depend on RegExp (see below). |
| `replace`, `replaceAll` | ✅ | String pattern and string replacement with `$&`, `` $` ``, `$'`, `$$`. A function replacer is TSN099 (later); a RegExp pattern TSN008. |
| `split` | ✅ | String separator (or none) and `limit` (ToUint32), exact; a RegExp separator is TSN008. |
| `normalize` | ✅ | Non-ASCII text: the platform function Hermes calls (`CFStringNormalize` on iOS, `java.text.Normalizer` through Hermes's own Java class on Android), else the runtime. Invalid form: `RangeError` with Hermes's message; with no form, or a form whose type only allows valid ones (`'NFD'`, `'NFC' | 'NFKD'`), it cannot throw, so the function can be used as a value (TSN118). |
| `padStart`, `padEnd` | ✅ | |
| `repeat` | ✅ | Negative count: `RangeError`. |
| `slice`, `substring` | ✅ | Code-unit indices with the spec's clamping (they differ for negatives and swapped bounds). |
| `substr` | ⛔ TSN099 | Annex B legacy; use `slice`. |
| `toLowerCase`, `toUpperCase` | ✅ | ASCII natively; other text with the platform function Hermes calls (`CFStringUppercase`/`Lowercase` on iOS, `String.toUpperCase(Locale.ENGLISH)` through Hermes's Java class on Android), else the runtime: the same tables as the engine (`ß` → `SS`, final sigma). `x = x.toUpperCase()` and `return x.toUpperCase()` reuse the buffer when it is not shared. |
| `toLocaleLowerCase`, `toLocaleUpperCase` | ✅ | Asked to the runtime (Turkish `i`, Lithuanian dots: the platform's). |
| `trim`, `trimStart`, `trimEnd` | ✅ | The JS white space set (U+FEFF, U+00A0, U+1680, U+2000–U+200A, U+202F, U+205F, U+3000 and line terminators; not U+180E or U+0085). |
| `toString`, `valueOf` | ✅ | Identity. |
| `[Symbol.iterator]` (`for … of` over code points) | ✅ | Only as `for (const c of s)`: code points, a surrogate pair together, a lone surrogate alone. |
| `anchor`, `big`, `blink`, `bold`, `fixed`, `fontcolor`, `fontsize`, `italics`, `link`, `small`, `strike`, `sub`, `sup` | ⛔ TSN099 | Annex B HTML methods. |
| `new String(x)` | ⛔ TSN099 | Wrapper objects. |

### RegExp

Decision: **out of the subset for now** ([TSN008](errors/TSN008.md)). Exactness needs an engine with ECMAScript semantics: backtracking order, lookbehind, backreferences, `lastIndex`, UTF-16 matching without the `u` flag and Unicode case folding with it. The Rust `regex` crate has different semantics (no backreferences or lookaround, leftmost-first over UTF-8); `regress` is an ECMAScript engine but not Hermes's, so its corner cases (and Unicode tables) are a second implementation to keep in step. The only way to be exact with Hermes is to port Hermes's own engine (`lib/Regex`, C++) to Rust or link it; that is a project of its own, planned *later* if there is demand. Meanwhile `indexOf`, `includes`, `startsWith`, `replaceAll` and loops over `charCodeAt` cover the common cases.

| API | Status | Notes |
|---|---|---|
| Regex literals `/a+/g`, `new RegExp(s, flags)` | 🟡 TSN008 | Port of Hermes's engine (see above). `new RegExp` with a non-literal pattern means compiling at run time. |
| `RegExp.prototype.exec` | 🟡 TSN008 | Returns an array with extra properties (`index`, `groups`) or `null`: needs a typed result shape. |
| `RegExp.prototype.test` | 🟡 TSN008 | Boolean result; the easiest entry point. |
| Flags `g`, `i`, `m`, `s`, `u`, `y`, `d` | 🟡 TSN008 | `i` with `u` uses Unicode case folding (table version). |
| Flag `v` (ES2024), modifiers `(?i:)`, duplicate named groups (ES2025) | 🟡 TSN008 | Only if Hermes supports them. |
| `lastIndex`, `source`, `flags`, `global`, `ignoreCase`, `multiline`, `sticky`, `unicode`, `unicodeSets`, `dotAll`, `hasIndices` | 🟡 TSN008 | `lastIndex` makes a regex stateful (a `g`/`y` regex object is mutable). |
| `RegExp.escape` (ES2025) | 🟡 TS2550 | Pure string function. |
| `Symbol.match/matchAll/replace/search/split` protocol | ⛔ TSN099 | Symbol-based protocol. |
| `RegExp.$1`…, `RegExp.lastMatch` | ⛔ TSN099 | Legacy global state. |

## Object / records

| API | Status | Notes |
|---|---|---|
| Record type `type P = { x: f64; … }` or `interface P { x: f64; … }` (fields `f64`, `i32`, `boolean`) | ✅ | `#[repr(C)] #[derive(Clone, Copy)] struct`, by value; the bridge reads/writes each field. |
| String fields (`name: string`, `name?: string`) | ✅ | A `TsnStr` field: the record is no longer `Copy` (`#[derive(Clone)]`, passed as `&P`, one owner like a record with an `Array` inside); reading the field shares the string. At the boundary the record goes through the registry's value tree (each string a `XTR_STRING16`), like other non-flat records; `console` receives a new object with the string fields. |
| Record literal `{ x: 1, y: 2 }` | ✅ | Typed by context ([TSN012](errors/TSN012.md)); fields in declaration order ([TSN047](errors/TSN047.md)). |
| Shorthand `{ x, y }` | ✅ | |
| Field read `p.x` | ✅ | Struct field. |
| Field write on a local record | ✅ | Also compound assignment and `++`. |
| Field write on a record parameter | ✅ | The parameter is `&mut P`; the bridge writes the changed fields back into the caller's object after the call (also when it throws). A field that is an object cannot be replaced ([TSN046](errors/TSN046.md)). See [Changing a parameter](language.md#changing-a-parameter). |
| Changed `Array`/`Map`/`Set`/record parameters (inferred, written back) | ✅ | Inferred like writable typed arrays (also through calls); `&mut T` natively, no copy between XTR functions. At the boundary the final state is written into the same JS objects, only the differences, keeping the identity of inner objects and the `Map`/`Set` order (`XTR_PARAM_WRITEBACK`). Inner objects cannot be replaced, removed or reordered ([TSN046](errors/TSN046.md)); aliasing is [TSN016](errors/TSN016.md) (a runtime `Error` from JS); not in async exports ([TSN010](errors/TSN010.md)); not an optional or default parameter ([TSN099](errors/TSN099.md)); optional fields and elements inside are written back. |
| Nested records (`type P = { q: Q }`) | ✅ | Still `Copy` when every field is a scalar or a `Copy` record; the bridge converts the inner object recursively. `const q = p.q` names the inner record itself, as in JS (a Rust reference; the outer record cannot change while `q` is in use, [TSN095](errors/TSN095.md)); storing it elsewhere is [TSN017](errors/TSN017.md). Records that contain themselves: [TSN045](errors/TSN045.md). |
| Arrays inside records (`Array<T>`, `Map`, `Set`, typed arrays) | ✅ | The record owns them (`#[derive(Clone)]`, passed as `&P`); storing a local moves it, parts cannot be stored elsewhere ([TSN017](errors/TSN017.md)). Typed-array fields (also of classes) are owned buffers: never views of another array, so they behave as JS; at the boundary copied in; out, the native buffer becomes the JavaScript `ArrayBuffer` without a copy (its size reported to the garbage collector); an export that changes a parameter holding one is 🟡 [TSN096](errors/TSN096.md). See [language.md](language.md#typed-arrays-inside-other-objects). |
| Records in arrays (`P[]`, array of structs) | ✅ | `Vec<P>`, fast inside native code; at the boundary each element is an object, copied on every call ([cost](boundary.md)) — for large data, one typed array per field. |
| Optional fields `a?: T` | ✅ | `T \| undefined`. A literal lists them too (`a: undefined`, [TSN047](errors/TSN047.md)): natively every field exists, so the JS object has the same keys. |
| `Pick`, `Omit`, `Partial`, `Readonly` of a record | ✅ | Only as a named record, `type Pos = Pick<Stop, 'lat' \| 'lon'>`: a new struct with the fields of the base, in its order. Written directly in an annotation: [TSN011](errors/TSN011.md). `Required` and other mapped types: [TSN045](errors/TSN045.md). |
| Methods, index signatures | ⛔ TSN045 | Fixed shape. |
| Spread `{ ...p, x: 1 }`, `{ id, ...a, ...b }` | ✅ / ⛔ TSN047, TSN017 | From a record built in XTR (a literal, a local or a call that gives one, a parameter of a non-exported function that always receives one); a value that may come from JavaScript, which can have extra keys or another key order, is [TSN047](errors/TSN047.md) (write the fields). Into a record type: field by field, evaluated left to right as in JS (each spread reads its fields when it is reached), later keys win; the keys must come out in the order of the declaration (a key that a spread does not have goes before or after it) and cover every field ([TSN047](errors/TSN047.md)). A narrowed union variant too. Rejected: a source that may be `undefined`, a class instance (JS copies its own fields only), an unnarrowed union, a source with fields the target does not have, an optional field replacing an earlier value (a JavaScript object without the key would keep it) ([TSN047](errors/TSN047.md)), and an object field (`Array`, record, `Map`…) copied from a source that is not new (the same object in JS, [TSN017](errors/TSN017.md)). Measured the same cost as writing the fields out. See [Spread in record literals](language.md#spread-in-record-literals). |
| Destructuring `const { x } = p` | ✅ | See *Syntax*. |
| Computed keys `{ [k]: v }`, getters/setters, methods in literals | ⛔ TSN047 | Dynamic shape. |
| Objects with dynamic keys (`Record<string, T>`, index signatures) | ⛔ TSN011 | Decided: JS property order (integer-like keys first, ascending; `__proto__`) would need a second map type; the message points to `Map`. |
| Record `===` | ⛔ TSN013 | JS compares identity, native has copies. |
| `Object.is` | ✅ | On `f64`: SameValue (`NaN` equals `NaN`, `-0` differs from `+0`); on `i32` and `boolean`: `==`. Both arguments of the same type; arrays and records: [TSN013](errors/TSN013.md) (identity in JavaScript). |
| `Object.assign` | ⛔ TSN099 | Dynamic. |
| `Object.create` | ⛔ TSN099 | Prototypes. |
| `Object.defineProperty`, `defineProperties` | ⛔ TSN099 | Property descriptors. |
| `Object.entries`, `keys`, `values` | ⛔ TSN099 | On a record the result is a fixed list known at compile time; no use without dynamic-key objects. |
| `Object.fromEntries` | ⛔ TSN099 | Dynamic. |
| `Object.freeze`, `isFrozen`, `seal`, `isSealed`, `preventExtensions`, `isExtensible` | ⛔ TSN099 | Integrity levels of dynamic objects. |
| `Object.getOwnPropertyDescriptor(s)`, `getOwnPropertyNames`, `getOwnPropertySymbols` | ⛔ TSN099 | Reflection. |
| `Object.getPrototypeOf`, `setPrototypeOf` | ⛔ TSN099 | Prototypes. |
| `Object.groupBy` (ES2024) | ⛔ TSN099 | An object with dynamic keys (out of the subset, see `Record<string, T>`); the message points to `Map.groupBy`, which gives the same groups in a `Map`. |
| `Object.hasOwn` | ⛔ TSN099 | Static shapes. |
| `Object.prototype.hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, `toString`, `toLocaleString`, `valueOf`, `__proto__`, `__defineGetter__`… | ⛔ TSN099 | Reflection / legacy. |

## Map, Set, WeakMap, WeakSet, WeakRef

`Map` and `Set` are done: an insertion-ordered hash map/set natively (`TsnMap`/`TsnSet`: entries in a vector, a hash index from the normalized key bits, no external crates), with SameValueZero keys (`NaN` equals `NaN`; `-0` is stored as `+0`). Keys: `i32`, `f64`, `boolean` and `string` (UTF-16 code units); values also `string`; record keys ⛔ (JS compares identity). Changing a collection while iterating it gives JavaScript's result (added entries visited, deleted ones skipped). At the JSI boundary a `Map`/`Set` is rebuilt element by element on every call (see [boundary.md](boundary.md)). `WeakMap`, `WeakSet`, `WeakRef` and `FinalizationRegistry` are ⛔.

| API | Status | Notes |
|---|---|---|
| `new Map()`, `new Map(entries)` | ✅ | Empty, typed by the type arguments or the annotation; from pairs written in place (`new Map<K, V>([[k1, v1], [k2, v2]])`: all evaluated first, then set in order, so a repeated key keeps its first position and its last value); from another `Map` or `m.entries()` (values that are objects: [TSN017](errors/TSN017.md), JS would share them). An array of pairs held in a variable (`[K, V][]`) works, its types inferred; `new Map(a.map((x) => [x, f(x)]))` is still TSN099. |
| `Map.prototype.get` | ✅ | `V \| undefined`: `undefined` for a missing key, as in JS; `m.get(k)!` throws a catchable XTR `TypeError` for a missing key; an array or record value can be read and changed in place (`m.get(k)!.push(x)`, `m.get(k)?.push(x)`, `m.get(k)!.x = 1`: `get_mut`, the object in the map), named by a local (`const v = m.get(k)!`, the same object), but not stored elsewhere ([TSN017](errors/TSN017.md)). |
| `Map.prototype.set` | ✅ | Existing key keeps its position; a statement (it returns the map). |
| `Map.prototype.has` | ✅ | |
| `Map.prototype.delete` | ✅ | Leaves a gap that a running iteration skips; gaps are compacted when no iteration runs. |
| `Map.prototype.clear` | ✅ | |
| `Map.prototype.size` | ✅ | `i32`. |
| `Map.prototype.forEach` | ✅ | Callback `(value, key)`; sees entries added during the loop. |
| `Map.prototype.keys`, `values`, `entries`, `[Symbol.iterator]` | ✅ | In `for … of` (`for (const [k, v] of m)`), `Array.from` and spread (keys and values). |
| `Map.groupBy` (ES2024) | ✅ | Over an `Array` or a typed array; the callback `(element, index)` returns the key (a number, boolean or string), once per element in order. Keys in order of first appearance (SameValueZero: `-0` is the key `0`), elements in order. Groups of records or arrays: [TSN017](errors/TSN017.md) (JavaScript puts the same objects in the groups); the array cannot change while the callback runs ([TSN051](errors/TSN051.md)). |
| `new Set()`, `new Set(iterable)` | ✅ | Empty, or from an `Array`, a typed array, another `Set`, `m.keys()` or `m.values()` (in iteration order). |
| `Set.prototype.add`, `has`, `delete`, `clear`, `size` | ✅ | Same rules as `Map`. |
| `Set.prototype.forEach`, `keys`, `values`, `entries`, `[Symbol.iterator]` | ✅ | Insertion order; `forEach` passes the element twice, like JS. |
| `Set.prototype.union`, `intersection`, `difference`, `symmetricDifference` (ES2025) | ✅ | The specification's algorithms: `union` is the receiver then the new elements of the argument; `intersection` walks the smaller set (the receiver when sizes are equal), so its order depends on the sizes; `difference` keeps the receiver's order; `symmetricDifference` is the receiver's elements not in the argument, then the argument's not in the receiver. The argument is another `Set` of the same element type ([TSN013](errors/TSN013.md) for a `Map` or other set-like object, or another element type). Elements are copied as stored, like Hermes, which keeps `-0` from `new Set(array)` (also across the bridge; V8 stores `0`: see [Known differences](language.md#known-differences-between-javascript-and-native)). Host, Apple M1 Pro, `benchmarks/sets/bench.ts`: 5–31 ns per element, 2.5–6.5× faster than Hermes. |
| `Set.prototype.isSubsetOf`, `isSupersetOf`, `isDisjointFrom` (ES2025) | ✅ | Exact, with the specification's size shortcuts; the argument as for `union`. 2–9 ns per element on the host, 2–14× faster than Hermes. |
| `string` keys and values (`Map<string, V>`, `Set<string>`, `Map<K, string>`) | ✅ | Hashed and compared by UTF-16 code units (`'a'` and `'A'`, a composed and a decomposed `é`, two lone surrogates are different keys, as in JS); reading a key or value shares the `TsnStr`; the map can change while a `for … of` over it runs, like with numbers. Hashed with a per-process secret seed (SipHash for strings, [benchmarks/hash](../benchmarks/hash/README.md)). At the JSI boundary (iOS simulator, measured before the seeded hashers): 240 ns per entry in, 345 out, about 100 ns more than numeric keys ([measurements](measurements/checks-device-2026-12-12.md#second-round-the-last-string-features-leftovers-and-classes)). |
| Records as keys | ⛔ TSN011 | JS compares object identity; native records are values. |
| `WeakMap` (`get`, `set`, `has`, `delete`) | ⛔ TSN099 | Keys are JS objects held weakly: needs the GC and identity. |
| `WeakSet` (`add`, `has`, `delete`) | ⛔ TSN099 | Same. |
| `WeakRef` (`deref`) | ⛔ TSN099 | Observes the GC. |
| `FinalizationRegistry` (`register`, `unregister`) | ⛔ TSN099 | Observes the GC. |

## JSON

| API | Status | Notes |
|---|---|---|
| `JSON.parse` | ✅ | With a type: `JSON.parse(s) as T` or a type from the context. Read natively into `T`; Hermes's `SyntaxError` messages; a valid text of another shape is a `TypeError` naming the place, also in the JavaScript version of the file (the Babel plugin adds the same check); a numeric `enum` accepts only its members. No type, or `Map`/`Set`/typed arrays/`Date`/classes: [TSN126](errors/TSN126.md); `reviver`: [TSN127](errors/TSN127.md). |
| `JSON.stringify` | ✅ | Every type of the language, with `space`; written natively by type, exactly as Hermes (number formatting, escaping, key order, `Map`/`Set` as `{}`, cycles and depth errors). Values that may be `undefined`, errors, `Intl`: [TSN125](errors/TSN125.md); `replacer`: [TSN127](errors/TSN127.md); classes whose key order depends on the compiler: [TSN128](errors/TSN128.md). A record `JSON.parse` read gives the same text natively and in JavaScript. |
| `JSON.rawJSON`, `JSON.isRawJSON` | ⛔ TS2339 | Not ES2025; dynamic. |

## Date

Done. **UTC** rows are spec arithmetic ported from Hermes (exact); **local** rows call the same libc `localtime_r` as Hermes with the rule of the Hermes version that runs (see [language.md](language.md#dates)); **string** rows port Hermes's formatter and parser.

| API | Status | Notes |
|---|---|---|
| `Date` type (crossing JSI) | ✅ | `TsnDate`, a shared mutable time value (`===` is identity). At the boundary the same JavaScript object both ways (`XTR_DATE`, ids per call; changes written back with `setTime`), also inside arrays, map values, records and optionals. `Date` as a `Map` key or `Set` element is TSN011 (JavaScript compares the objects, not the times); a class field of type `Date` (or `Date | undefined`) holds the same object, like JavaScript (not in a custom error class, TSN061); `d?.m()` on an optional `Date` too; a top-level `const d = new Date()` is module state ([TSN064](errors/TSN064.md)). Inside a written-back parameter: compared by id, the same objects as JavaScript. `async` exports: a `Date` parameter read before the first `await`; anything else with a `Date` parameter, and Dates inside other parameters, are [TSN072](errors/TSN072.md). |
| `new Date()`, `Date()` | ✅ | System clock, integer milliseconds (like Hermes). `Date()` is `new Date().toString()`. |
| `new Date(ms)`, `new Date(d)` | ✅ | `TimeClip`; `new Date(d)` copies the time value. |
| `new Date(y, m, d?, h?, min?, s?, ms?)` | ✅ | Local: `MakeDate` + `UTC(t)` with Hermes's rule (gaps and overlaps included). Years 0–99 are 1900–1999. |
| `new Date(string)` | ✅ | Same as `Date.parse`. |
| `Date.now` | ✅ | Same clock as Hermes (`system_clock`, integer ms); different instants. |
| `Date.UTC` | ✅ | Exact, with Hermes's quirk: with one argument, years 0–99 are not moved to 1900–1999 (V8 moves them). |
| `Date.parse` | ✅ | Hermes's parser, also its non-ISO formats; differs from V8 on several inputs (documented in language.md). |
| `getTime`, `valueOf`, `Number(d)`, `<`/`<=`/`>`/`>=` between dates | ✅ | Exact. Arithmetic goes through `getTime()` (`d1 - d2` is a TypeScript error, TS2362). |
| `getUTCFullYear`, `getUTCMonth`, `getUTCDate`, `getUTCDay`, `getUTCHours`, `getUTCMinutes`, `getUTCSeconds`, `getUTCMilliseconds` | ✅ | Exact (spec arithmetic). |
| `getFullYear`, `getMonth`, `getDate`, `getDay`, `getHours`, `getMinutes`, `getSeconds`, `getMilliseconds` | ✅ | Local, Hermes's rule and Hermes's offset cache (ported; per thread). |
| `getTimezoneOffset` | ✅ | Same source. |
| `setUTCFullYear`, `setUTCMonth`, `setUTCDate`, `setUTCHours`, `setUTCMinutes`, `setUTCSeconds`, `setUTCMilliseconds` | ✅ | Exact; change the shared object. |
| `setFullYear`, `setMonth`, `setDate`, `setHours`, `setMinutes`, `setSeconds`, `setMilliseconds` | ✅ | Local, Hermes's rule; `setFullYear` on an invalid date starts from `+0` local, as the spec says. |
| `setTime` | ✅ | Exact. |
| `toISOString` | ✅ | Exact; an invalid date throws `RangeError("Date value out of bounds")` (Hermes's message; V8 says "Invalid time value"). |
| `toUTCString` | ✅ | Hermes's format. |
| `toString`, `toDateString`, `toTimeString`, string concatenation and template literals | ✅ | Hermes's format: `GMT+0100` without a time zone name in parentheses (V8 adds one). |
| `toLocaleString`, `toLocaleDateString`, `toLocaleTimeString` | ✅ | Asked to the runtime, with the date's time value. |
| `toJSON` | ⛔ TSN071 | Returns `null` for an invalid date, which its TypeScript type (`string`) hides: use `toISOString()`. |
| `getYear`, `setYear`, `toGMTString` | ⛔ TSN071 | Annex B legacy. |
| `[Symbol.toPrimitive]` | ⛔ TSN099 | Symbols. |
| `Temporal` | ⛔ TS2304 | Not ES2025 and not in Hermes. |

## Intl

Every operation is asked to the runtime, which runs the same JavaScript method, so the result is Hermes's on that device ([language.md](language.md#intl-and-locale-dependent-methods)). Only what Hermes for React Native 0.88/0.89 has (checked in the real `hermesvm.framework`).

| API | Status | Notes |
|---|---|---|
| `Intl.getCanonicalLocales` | 🟡 TSN081 | Returns `string[]`; write the canonical tag in the source. |
| `Intl.supportedValuesOf` | ⛔ TSN080 | Not in Hermes. |
| `Intl.Collator`: `new`, `compare` | ✅ | One JavaScript object per exported call (keyed by locales and options). |
| `Intl.Collator`: `resolvedOptions`, `supportedLocalesOf` | 🟡 TSN081 | An object whose fields differ between iOS and Android; an array of tags. |
| `Intl.DateTimeFormat`: `new`, `format` | ✅ | `format` of a `Date`, a number or nothing (now). |
| `Intl.DateTimeFormat`: `formatToParts`, `resolvedOptions`, `supportedLocalesOf` | 🟡 TSN081 | Arrays of objects / platform-dependent objects. |
| `Intl.DateTimeFormat`: `formatRange`, `formatRangeToParts` | ⛔ TSN080 | Not in Hermes. |
| `Intl.NumberFormat`: `new`, `format` | ✅ | Options as an object literal in the call. |
| `Intl.NumberFormat`: `formatToParts`, `resolvedOptions`, `supportedLocalesOf` | 🟡 TSN081 | `formatToParts` is missing in Hermes on iOS. |
| `Intl.NumberFormat`: `formatRange`, `formatRangeToParts` | ⛔ TSN080 | Not in Hermes. |
| `Intl.PluralRules` (`select`, `selectRange`, `resolvedOptions`) | ⛔ TSN080 | Not in Hermes: nothing to be identical to. |
| `Intl.RelativeTimeFormat` (`format`, `formatToParts`) | ⛔ TSN080 | Same. |
| `Intl.ListFormat` (`format`, `formatToParts`) | ⛔ TSN080 | Same. |
| `Intl.Segmenter` (`segment`) | ⛔ TSN080 | Same. |
| `Intl.DisplayNames` (`of`) | ⛔ TSN080 | Same. |
| `Intl.Locale` (`maximize`, `minimize`, `baseName`, `language`, `region`, `script`, `calendar`…) | ⛔ TSN080 | Same. |
| `String.prototype.localeCompare`, `toLocaleLowerCase`, `toLocaleUpperCase`, `Number/Date.prototype.toLocale*` | ✅ | The rows in their sections; `locales` a string or `undefined`, `options` an object literal. |

## Promise, async/await, generators, iterators

| API | Status | Notes |
|---|---|---|
| Exported `async function` returning `Promise<T>` | ✅ | Worker thread (fixed pool) + `CallInvoker::invokeAsync`; arguments copied; no writable array parameters or changed `Array`/`Map`/`Set`/record parameters (TSN010). |
| `await` of a XTR `async` function | ✅ | Direct call on the same worker thread. |
| `await` of a JavaScript promise | ⛔ TSN010 | Needs the JS thread from a worker. |
| `Promise.all` | ✅ | `const [a, b] = await Promise.all([f(x), g(y)])` (or a statement) over XTR async calls with side-effect-free arguments: parallel on the pool; the first error by element order. |
| `Promise.allSettled` | ⛔ TSN010 | Rejection values need errors. |
| `Promise.race`, `Promise.any` | ⛔ TSN010 | The "first" one depends on timing, which differs between threads and the JS event loop; `any` also needs `AggregateError`. |
| `Promise.resolve` | ⛔ TSN010 | Nothing to wrap: an async function returns its value. |
| `Promise.reject` | ⛔ TSN010 | No error values. |
| `Promise.try` (ES2025), `Promise.withResolvers` (ES2024) | ⛔ TS2550 | Need callbacks across the boundary. |
| `new Promise(executor)` | ⛔ TSN010 | Callback-based. The one exception is the timer `await new Promise((resolve) => setTimeout(resolve, ms))` (see Timers). |
| `then`, `catch`, `finally` | ⛔ TSN010 | Callbacks; use `await`. |
| Generator functions, `yield`, `yield*` | ⛔ TSN011/TSN099 | See *Scope decisions*. |
| `Generator.prototype.next/return/throw` | ⛔ TSN099 | Same. |
| Async generators, `for await` | ⛔ TSN010 | Same. |
| Iterator protocol (`[Symbol.iterator]`, `next`) on user objects | ⛔ TSN099 | Same; `for … of` over typed arrays is a plain loop. |
| Iterator helpers (ES2025): `Iterator.from`, `map`, `filter`, `take`, `drop`, `flatMap`, `reduce`, `toArray`, `forEach`, `some`, `every`, `find` | ⛔ TS2304/TS2550 | Same; the typed-array methods cover the numeric cases. |

## Error types, `try`/`catch`/`throw`

Supported, with any `string` as the message ([language.md](language.md#errors)). Natively an error is a value: a function that can throw returns `Result<T, TsnErr>` (only those: the compiler infers them), `throw` is `return Err(…)` or a `break` to the enclosing `try`, and `finally` is a labeled block that resumes how it was left; unwinding is only used for stack overflow, the string length limit and Rust panics.

An error that is not caught reaches the app as a JavaScript error of the same class with the same `message`. Out of range, a wrong `!`, a narrowing a call undid and too deep a recursion are catchable JavaScript errors, not panics ([the panic inventory](measurements/panics-2026-12-13.md)); a Rust panic left (a bug) reaches the app as an `Error` and is not caught by a XTR `catch`.

| API | Status | Notes |
|---|---|---|
| `try` / `catch` / `finally` | ✅ | Optional binding, `catch (e: unknown)`, nesting; `finally` on `return`/`break`/`continue`/throw, and a `return`/`break`/`throw` inside it replaces the pending one, as in JS. Catches the errors JS itself throws (negative length → `RangeError`, `reduce` of an empty array → `TypeError`, `set` out of range → `RangeError`). |
| `throw` | ✅ | A new error (below) or the caught one (`throw e`). Other values: ⛔ [TSN009](errors/TSN009.md). |
| `Error`, `RangeError`, `TypeError`, `SyntaxError`, `ReferenceError`, `EvalError`, `URIError` (with or without `new`) | ✅ in a `throw` | Message: any `string` or none. Created elsewhere or `{ cause }`: [TSN049](errors/TSN049.md). At the JSI boundary the bridge creates `new <Class>(message)` with the message in UTF-16 (exact). |
| `e instanceof <ErrorClass>` | ✅ | On the variable of a `catch`; every error is an `Error`. |
| `message`, `name` of a caught error | ✅ | On `e` narrowed with `instanceof` or `(e as Error)`; for what a console threw, the runtime's own values. |
| `stack`, `toString()` of a caught error | 🟡 TSN048 | Inside native code there are no JavaScript frames. An uncaught error reaches JavaScript with a `stack` that starts with its XTR frames (function, `*.xtr.ts` file, line and column), followed by the JavaScript stack of the call ([crash-reporting.md](crash-reporting.md)). |
| Errors as values (variables, parameters, returns), `cause` | 🟡 TSN048/TSN049 | Need an error type in signatures. |
| Custom error classes (`class E extends Error`) | ✅ | Fields and a constructor; `instanceof`, `name`, `message` and the fields. An uncaught one reaches JavaScript as an instance of the same class of the module, built by its own constructor with the same arguments (`XTR_CUSTOM_ERROR`); hence its restrictions ([TSN062](errors/TSN062.md)). See [Custom error classes](language.md#custom-error-classes). |
| `AggregateError` | 🟡 TSN049 | Holds an array of errors. |
| `Error.captureStackTrace`, `Error.prototype.stack` (non-standard) | ⛔ TSN048 | Engine-specific. |
| Throwing values that are not errors (`throw 1`, `throw x`) | ⛔ TSN009 | By design: a `catch` variable is always an error. |

## Symbol, Proxy, Reflect

| API | Status | Notes |
|---|---|---|
| `Symbol()`, `Symbol.for`, `Symbol.keyFor`, `description` | ⛔ TSN099 | Metaprogramming; no dynamic objects. |
| Well-known symbols (`iterator`, `asyncIterator`, `hasInstance`, `isConcatSpreadable`, `match`, `matchAll`, `replace`, `search`, `species`, `split`, `toPrimitive`, `toStringTag`, `unscopables`) | ⛔ TSN099 | Same. |
| `Proxy`, `Proxy.revocable` | ⛔ TSN099 | Intercepts dynamic operations. |
| `Reflect.apply`, `construct`, `defineProperty`, `deleteProperty`, `get`, `getOwnPropertyDescriptor`, `getPrototypeOf`, `has`, `isExtensible`, `ownKeys`, `preventExtensions`, `set`, `setPrototypeOf` | ⛔ TSN099 | Reflection. |

## Global functions and values

| API | Status | Notes |
|---|---|---|
| `NaN`, `Infinity` | ✅ | Constants (reserved names, [TSN020](errors/TSN020.md)). |
| `undefined`, `null` | ✅ | Values of the optional types (`T \| undefined`, `T \| null`); see [undefined and null](language.md#undefined-and-null). |
| `isNaN(x)` | ✅ | On `f64`/`i32` only (no coercion from strings): same as `Number.isNaN`. |
| `isFinite(x)` | ✅ | Same as `Number.isFinite`. |
| `parseFloat(s)` | ✅ | The JS grammar (longest prefix, `Infinity`, JS white space), correctly rounded: bit for bit with Node. |
| `parseInt(s, radix?)` | ✅ | Exact up to 2^53 and in radices 2/4/8/16/32. Above 2^53 in other radices the spec lets engines approximate: natively digit by digit in doubles like Hermes, equal to Hermes on devices (V8 differs in the last bit: Known differences). |
| `encodeURIComponent`, `encodeURI` | ✅ | The spec's Encode: UTF-8 percent-encoding (upper-case hex) of every code point outside the unreserved set (`encodeURI` also keeps `;/?:@&=+$,#`); a lone surrogate throws a catchable `URIError` with Hermes's message, `Malformed encodeURI input` (V8 says `URI malformed`). |
| `decodeURIComponent`, `decodeURI` | ✅ | The spec's Decode: a `%` without two hex digits, or bytes that are not valid UTF-8 (overlong, surrogates, above U+10FFFF) throw a catchable `URIError`; `decodeURI` leaves the escapes of `;/?:@&=+$,#` as they are. The `URIError` message is Hermes's, `Malformed decodeURI input` (V8 says `URI malformed`). |
| `escape`, `unescape` | ⛔ TSN099 | Annex B legacy. |
| `globalThis` | ⛔ TS7017/TSN099 | Dynamic global object. |
| `structuredClone`, `queueMicrotask`, `atob`, `btoa` | ⛔ TS2304 | Host (HTML/Web) APIs, not ECMAScript. |

## Functions, closures, classes

| API | Status | Notes |
|---|---|---|
| Function declarations, calls, recursion, mutual recursion | ✅ | Rust `fn`; too deep a recursion throws the same `RangeError` as Hermes, catchable; only the depth differs (known difference). |
| Arrow functions / function expressions as callbacks to typed-array methods | ✅ | Written at the call site (or the name of a function of the file); compiled into the method's loop (inlined: a labeled block, `return` is `break`). They read and write outer variables like JavaScript (same calls, same order), except a `sort` comparator, which cannot write them ([TSN034](errors/TSN034.md)). |
| Local functions: nested declarations, local `const` arrows and function expressions | ✅ | Lifted to module functions; the variables they use are extra parameters (`&mut` when reassigned), so changes are seen both ways exactly as in JavaScript; recursion, hoisting, `this` of a method. Calling one before a `let`/`const` it uses exists: ⛔ [TSN117](errors/TSN117.md) (JavaScript throws). |
| Function types and functions as values (parameters, locals, record and class fields, optionals, returned closures) | ✅ | `TsnFn` (`Rc<dyn Fn>`), keeping copies of what it uses. Optional/rest parameters, generic function types, functions in `Array`/`Map`, throwing functions as values: 🟡 [TSN118](errors/TSN118.md). |
| Function values that share a number, boolean, string or function variable that changes (`let n = 0; return () => ++n;`) | ✅ | The variable lives in a shared cell (`Rc<Cell>` / `Rc<RefCell>`) only when a function value uses it and it changes; changes are seen both ways, as in JavaScript. |
| Function values that keep an array/record/`Map`/`Set`, or share a reassigned instance, optional or `Date` | 🟡 TSN115 | One owner per object natively; keep shared state in a class instance meanwhile. |
| Functions crossing JSI (exported parameters and results, records holding functions, `async` functions) | ⛔ TSN116 | A JS function cannot be called from native code without the JS thread and a JSI round-trip per call (more than the work it would save); a native closure cannot be called from JS; `async` code may run on a worker. Pass data. |
| Named function expressions; methods of a class used as values (`const g = obj.method`) | 🟡 TSN007 | The name is only visible inside the function; use a local function declaration. A method is wrapped in an arrow function (`() => obj.method()`). |
| `arguments` | ⛔ TSN099 | Dynamic. |
| `Function.prototype.call`, `apply`, `bind`, `toString`, `length`, `name` | ⛔ TSN099 | Reflection / `this`. |
| `this` | ✅ in classes | Inside the members of a class; elsewhere ⛔ [TSN005](errors/TSN005.md) (by design: no dynamic receiver). |
| `new Function(…)`, `Function(…)` | ⛔ TSN099 | Run-time code generation (like `eval`). |
| `class` declarations at the top level | ✅ | References with identity (`Rc`), see [Classes](language.md#classes). |
| `extends` (classes of the file), `super(…)`, `super.m()`, `super.x` and `super.x = …` on accessors of the parent, constructors, fields, `#private`, getters/setters, static methods, `static readonly` constants, `abstract`, overriding | ✅ | One struct per hierarchy with a class tag; overridden methods dispatch with a `match`. Reading a field before it has a value: [TSN060](errors/TSN060.md). |
| Class expressions, classes inside functions, decorators | 🟡 TSN006 | Need runtime class objects. Generic classes are supported (see *Generics* above). |
| Fields that are arrays, maps, sets or records | ✅ | The same object for every reference to the instance, as in JavaScript. Each operation borrows the field only while it runs; the compiler proves no borrow overlaps a conflicting one, through any chain of calls, or rejects with [TSN065](errors/TSN065.md). See [Classes](language.md#classes). |
| `x!:` fields, parameter properties, optional collection fields | 🟡 TSN061 | A field without a value is `undefined` in JavaScript. Optional collection fields wait for changes through optionals in general (`x!.push(v)` is TSN099 even on a local), and a narrowed field can be reset by any call before its use. |
| Static fields that change, `static readonly` objects, `static` blocks, top-level `let` | ⛔ by design ([TSN064](errors/TSN064.md)) | Module state: the JavaScript module and the native code would each keep a copy (the app reads the JavaScript one), and async calls run on other threads. `static readonly NAME = <literal>` constants are supported. |
| Exported classes (`export class`): state kept natively across calls; their instances as parameters of methods and exported functions | ✅ | JavaScript creates the instance with `new`; it lives natively, attached to the object (JSI native state), and is freed when the object is collected. Fields `#private` ([TSN090](errors/TSN090.md)); no `extends`, `abstract`, static or generic members yet ([TSN091](errors/TSN091.md)); state may hold cycles (freed by the cycle collection). A method call costs ~30 ns more than an exported function. See [Exported classes](language.md#exported-classes-state-across-calls). |
| Stores (`export class X extends Store`, with `subscribe` and `useStore`) | ✅ | An exported class that notifies its subscribers once per action from JavaScript, the same way in Debug and in Release; `useStore` (from `xtrjs/react`) renders a component again when its selector's result changes. Its rules: [TSN151](errors/TSN151.md). Without subscribers an action costs ~0.17 µs more than on the same class without `Store`. See [Stores](store.md). |
| Tables (`Table<T>`, `Row<T>`, `Rows<T>` in a store) | ✅ | A keyed collection of flat rows in a `#private` field of a store; reads are snapshots, frozen in JavaScript, and in Release an unchanged row keeps its object within a subscription; a recognised `sort(cmp).slice(0, n)` keeps the best n without a full sort. Rules: [TSN152](errors/TSN152.md), [TSN153](errors/TSN153.md), [TSN154](errors/TSN154.md). See [Tables](store.md#tables-keyed-rows). |
| Saving a store (`persist`, `flush`, `Transient<T>`) | ✅ | `persist(store, { name })` loads a store from a file at once and saves it after changes; Debug and Release write the same file, and another version of the app reads it with the conversions listed in the guide. A field that holds a function or a class instance must be `Transient<T>` ([TSN155](errors/TSN155.md)). The file is not encrypted. See [Saving a store](store.md#saving-a-store). |
| Instances as results of exported functions or methods, inside other values at the boundary, in `async` exports or `Promise.all`; instances of classes that are not exported | 🟡 TSN063 | A result needs the same JavaScript object for the same native instance; a class that is not exported would reach JavaScript without its class or identity; an `Rc` cannot move between threads. |
| Getters / setters in object literals | ⛔ TSN047 | Dynamic shape. |

## eval

| API | Status | Notes |
|---|---|---|
| `eval` | ⛔ TSN002 | By design: run-time code has no native equivalent. |
| `new Function`, `Function()` | ⛔ TSN099 | Same reason. |

## Atomics and SharedArrayBuffer

⛔: React Native runs one JavaScript thread, Hermes does not provide `SharedArrayBuffer` (to re-check for the target version), and native parallelism comes from `async` exports without sharing memory with JavaScript.

| API | Status | Notes |
|---|---|---|
| `SharedArrayBuffer` (`byteLength`, `slice`, `grow`, `growable`, `maxByteLength`) | ⛔ TSN099 | Shared memory with JS agents. |
| `Atomics.add`, `and`, `compareExchange`, `exchange`, `load`, `or`, `store`, `sub`, `xor` | ⛔ TSN099 | Same. |
| `Atomics.isLockFree` | ⛔ TSN099 | Same. |
| `Atomics.wait`, `waitAsync` (ES2024), `notify` | ⛔ TSN099/TS2550 | Blocking the JS thread. |
| `Atomics.pause` | ⛔ TS2339 | Not ES2025. |

## console

| API | Status | Notes |
|---|---|---|
| `console.log`, `info`, `warn`, `error`, `debug` | ✅ | Declared by the prelude. Natively the Rust code calls back into the runtime's own `globalThis.console[method]` through JSI (a host the bridge leaves on the JS thread during each call), with the arguments converted to JS values: numbers, booleans, strings (UTF-16, exact), typed arrays (copied) and records (a new object, string fields included). Same destination and formatting as JS; each call crosses JSI. Other arguments: TSN050. See [console](language.md#console). |
| `console.trace`, `table`, `assert`, `time`/`timeEnd`/`timeLog`, `count`/`countReset`, `group`/`groupEnd`, `dir`, `clear` | ⛔ TSN099 | Rarely useful in a kernel; `trace` and `time` would report the bridge, not the `*.xtr.ts` code. Can be added on demand, through the same host. |

## Timers

| API | Status | Notes |
|---|---|---|
| `await new Promise((resolve) => setTimeout(resolve, ms))` in an async function | ✅ | Sleeps the worker thread for `ms` (NaN or negative: 0); no callback. |
| `setTimeout` with a callback, `clearTimeout`, `setInterval`, `clearInterval`, `setImmediate`, `requestAnimationFrame`, `requestIdleCallback` | ⛔ TSN010/TS2304 | Callbacks on the JS event loop; write a loop with the timer wait instead of `setInterval`. |

## DOM and Web APIs

| API | Status | Notes |
|---|---|---|
| DOM, `fetch`, `XMLHttpRequest`, `WebSocket`, `URL`, `TextEncoder`/`TextDecoder`, `crypto`, `Blob`, `AbortController`, `performance`, … | ⛔ TS2304 | Not ECMAScript; host APIs with I/O and the event loop. Out of scope. |
