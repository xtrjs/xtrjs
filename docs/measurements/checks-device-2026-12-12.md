# Device checks of collections, strings, `Date`, `async`, `undefined`/`null` and write-back (2026-12-12)

> **A chronological log.** Each round reflects the compiler at that time; claims that a later change replaced are marked
> **Superseded**. For what XTR does today, see the [language reference](../language.md). The times also predate the
> seeded hashers of `Map`, `Set` and `Table`: those with string keys are lower than today's
> ([before and after](../../benchmarks/hash/README.md)).

App: `examples/rn-bench` (React Native 0.88.1, Hermes, registry ABI 7), rebuilt on the single package: the
pod and the Android library come from `packages/xtrjs` through autolinking (`react-native.config.js`), the
Babel plugin picks `global.__xtr.<fn>`. Fixtures: `examples/rn-bench/checks/*.xtr.ts`, with identical
JavaScript copies in `checks/js/` (the reference). Harness: `checks/run.ts` (`MODE=checks sh scripts/run-sim.sh`,
`MODE=checks sh scripts/run-emu.sh`). Every case runs the native export and the JavaScript copy and compares a
canonical description (values with `Object.is`, keys and order of `Map`/`Set`, identity of nested objects,
error class and message, the path of boundary errors).

- **iOS**: simulator iPhone 18 Pro Max (arm64 on an Apple Silicon Mac), Release.
- **Android**: emulator AVD Pixel_10, API 37, arm64-v8a, 2 GB, `-gpu host`, Release (NDK 30.0.16248370).
  The Mac was short of memory during this run (several GB of swap): the emulator's timings are 5–100× the
  simulator's and are not reported as costs; its behavioural results are.

## Results

| Area | iOS | Android |
|---|---|---|
| Install (ABI 7, combined module) | 77/77 exports native, `global.__xtr installed (89 functions)` | 77/77 native |
| `Array`/`Map`/`Set`/nested records/`string[]` | 22 equal, 0 differences (+13 native-only error-path checks) | same |
| Strings | 98 equal, 0 differences after the `parseInt` fix | same |
| Async | 20 equal, 0 differences | 0 differences (2 timing checks off: emulator) |
| `undefined`/`null` | 33 equal, 0 differences (+8 error-path checks) | same |
| Write-back | 18 equal, 0 differences (+4 aliasing/identity checks) | same |
| Reload with calls in flight (Debug, `XTR_BUILD=always`) | ~35 reloads in 40 s, one process, no crash | 2 reloads with a 30 s native wait in flight, no crash |
| LogBox for a `*.xtr.ts` outside the subset (Debug) | "Failed to compile", annotated code frame with `TSN008` and help | same |

Found and fixed (with regression tests):

- `xs?.[i] ?? d` and `a[i]?.x` panicked natively out of range; JavaScript gives `undefined`.
- `parseInt` above 2^53 in radices other than 2, 4, 8, 16 and 32 differed from Hermes, which accumulates digit by
  digit in doubles (radix 10 too, until Hermes `d4914febb4`, newer than React Native 0.88/0.89): 315 of 1506
  radix-36 strings, 272 radix-23 strings and 45 radix-10 strings. Now the same algorithm: 0 differences.

Strings, compared with Hermes over sweeps: about 5,500 values through `toFixed`/`toExponential`/`toPrecision`
(every digit count) and `String(x)`, including the ties `(2.5).toFixed(0)`, `(0.125).toFixed(2)`,
`(1.005).toFixed(2)`: identical. `parseFloat`/`Number`, UTF-16 round trips (lone surrogates, `'\0'`, 90,000
units) and error messages (`message16`): identical. Case mapping and `normalize` of non-ASCII text: identical.

## Costs (iOS simulator, Release, ns per element; JavaScript is the same function run by Hermes)

| Case | Native | JavaScript |
|---|---|---|
| `f64[]` in | 49 | 15 |
| `f64[]` in and out | 92 | 33 |
| record `{x, y}[]` in | 168 | 20 |
| record `{x, y}[]` out | 224 | 133 |
| `Map<f64, f64>` in | 157 | 354 |
| `Map<f64, f64>` out | 171 | 89 |
| `Set<f64>` in | 109 | 85 |
| `string[]` in | 119 | 13 |
| `string[]` out | 171 | 58 |
| `string` round trip (90,000 units) | 0.7 per unit | — |
| `toUpperCase`, ASCII (per call) | 39 | 74 |
| `toUpperCase`, non-ASCII (per call, through the runtime) | 622 | 284 |
| `normalize('NFD')` (per call, through the runtime) | 752 | 360 |

Write-back (changed parameters), per element:

| Case | Native | JavaScript |
|---|---|---|
| `f64[]`, read only | 47.5 | — |
| `f64[]`, one element changed | 53.3 | — |
| `f64[]`, every element changed | 79.4 | — |
| `f64[]` grown with `push` | 54 | 37 |
| record `{x, y}[]`, read only | 166 | — |
| record `{x, y}[]`, every element changed | 512 | — |
| `Map` of 100,000 entries, 4 changed | 161 per entry | — |

Async:

| Case | Native | JavaScript |
|---|---|---|
| Round trip of an empty async call | 14.2 µs | 3.3 µs |
| `Promise.all` of 3 calls of ~125 ms | 126 ms (2.96× faster than in sequence) | not parallel |
| Longest gap of a 16 ms `setInterval` during a 245 ms call | 16.7–17.5 ms (one frame) | 87–89 ms (blocked) |
| `await new Promise((r) => setTimeout(r, 200))` | 201–209 ms | same |

Microtasks after `invokeAsync` run in the same order as in JavaScript (`then`, microtask, promise, after
`await`, timeout). `console` lines from worker threads reach `os_log` and `logcat` (`ReactNativeJS`, `W` for
`console.warn`).

## Second round: the last string features, leftovers and classes

Same app, devices and method. New fixtures (each with an identical JavaScript copy in
`checks/js/`): `checks/texts4.xtr.ts` (string `Map`/`Set` keys and values, `Map<K, string | undefined>`, string
record fields — optional, nested, arrays of records, an `interface` — across JSI in parameters, results, async exports,
written-back parameters and `console`; `for … of` over a string; `encodeURI*`/`decodeURI*`), `checks/leftovers.xtr.ts`
(`m.get(k)!.push`/`?.push`, also on a `Map<i32, f64[]>` parameter written back; `flat`, `flatMap`, `copyWithin`,
`toReversed`, `toSpliced`, `with`; `new Map(pairs)`, `new Map(m)`, `new Set(…)`; `Map`/`Set` arguments and results in
`Promise.all`) and `checks/classes.xtr.ts` (classes used inside exported functions; custom error classes thrown
uncaught to JavaScript from sync and async exports). `console` is compared by replacing `console.log/info/warn` in the
app during the call and describing the arguments each method receives. A custom error is described by its prototype
(which class of its own module), `instanceof` with each class of the module and the built-in ones, `name`, own
`message`, own fields and `stack`.

| Area | iOS | Android |
|---|---|---|
| Install | 145/145 exports native, `global.__xtr installed (157 functions)` | same |
| Earlier areas (2–6) | unchanged: 0 differences | same |
| Strings, last features | 159 equal, 0 differences after the `URIError` fix (+9 native-only error-path checks) | same |
| Leftovers | 49 equal, 0 differences (+1 documented: `m.get(k)!` without the key) | same |
| Classes and custom errors | 47 equal, 0 differences | same |

Found and fixed (with a regression test):

- The `URIError` message of `encodeURI*`/`decodeURI*` was V8's (`URI malformed`). Hermes says `Malformed encodeURI input`
  (both encoders) and `Malformed decodeURI input` (both decoders): 44 differences, now 0.

Checked and equal to JavaScript, among others: the order of string keys after `delete` + `set`, lone surrogates and
`''` as keys, `undefined` values of `Map<i32, string | undefined>`, the keys of a record with an absent optional field,
the identity of the records, arrays and maps inside a written-back `T4Team` and of the arrays inside a written-back
`Map<i32, f64[]>`, `with` out of range (uncaught and caught: the same `RangeError` message as Hermes), the custom error's
prototype being the module's own class (`instanceof` the exported class, not the JavaScript copy's), `stack` present.
Two error classes with the same name in two files of the app are TSN006 (the error factory finds a class by name).

Documented difference, unchanged: `m.get(k)!.push(x)` without the key is a panic (an `Error` in JavaScript, not
catchable natively); JavaScript throws a `TypeError`. See *`x!` without a value* in language.md.

> **Superseded** (fourth round): it is now the same `TypeError` as Hermes, not a panic.

Costs (iOS simulator, Release, ns per entry; Android timings are behaviour only, as above):

| Case | Native | JavaScript |
|---|---|---|
| `Map<string, f64>` in (100,000 keys `k0`…) | 240 | 84 |
| `Map<string, f64>` out | 345 | 171 |
| `Set<string>` in | 207 | — |
| `Map<string, f64>` written back, 3 changes | 290 | — |
| for comparison, `Map<f64, f64>` in / out | 145 / 178 | 361 / 94 |
| `Map<i32, f64[]>` of 10,000 keys, one `get(k)!.push` written back | 574 | — |
| `encodeURIComponent` of a short non-ASCII string (per call) | 161 | 213 |
| A built-in `RangeError` thrown to JavaScript (per call) | 63 µs | 0.9 µs |
| A custom error thrown to JavaScript (per call) | 69 µs | 2.3 µs |

A string key costs about 100 ns more per entry than a numeric one each way (one `jsi::String` read or creation in
UTF-16). An error that crosses JSI costs about 60 µs on the simulator whatever its class (creating the `jsi::JSError`,
which reads the error's message and stack, and the C++ exception); the custom error's factory (`JSON.parse` and
`new E(...)`) adds about 6 µs. Fine for errors; not a way to return values.

## Third round: `Date` and the second batch of classes

Same app, devices and method. New fixtures (each with an identical JavaScript copy in
`checks/js/`):

- `checks/dates.xtr.ts`: the cases of `tests/fixtures/dates.ts` (every getter, the text formats, local constructors,
  `Date.UTC`, every setter, `Date.parse`, identity, `Date.now`), the crossings of `tests/fixtures/crossings-dates.ts`
  (dates with string operations, in `Map<string, …>`, arrays, records and class fields, `Map<string, Date>` fields) and
  the boundary of `tests/fixtures/ffi_dates.ts` (the same object both ways, `setTime` written back, new dates, also
  inside arrays, records, optionals and a received `Map<string, Date>`), plus dates returned by `async` exports and local
  time computed on worker threads.
- `checks/classes3.xtr.ts`: `tests/fixtures/classes2.ts` (collection fields — arrays, `Map`, `Set`, records, instances,
  cyclic graphs, a 200,000-node chain —, `x++`/`--x` inside expressions, `super.x` and `super.x = …` on accessors).

The harness takes the transitions of the process's time zone from Hermes itself (1880–1969 sampled daily, 1969–2040
every 6 hours, each found to the millisecond by bisection) and compares, natively and in JavaScript, every field and
text of 7 instants around each transition and of instants every 7 years from 1600 to 2400 and at the ends of the time
range (about 3,000 instants), the local constructor and the local setters for 30 wall times around each transition (in
the gap and in the repeated hour) and in far years (1 to 275760), and `Date.parse` of the text Hermes writes in that
zone. The time zone of the app process is set without touching the simulator's or the emulator's: `TZ_APP=<zone>`
(iOS: `SIMCTL_CHILD_TZ`; Android: the `tz` extra, `Os.setenv("TZ")` in `MainActivity` before React Native starts, which
bionic reads before `persist.sys.timezone`). `MODE=dates` runs only these two areas.

| Area | iOS | Android |
|---|---|---|
| Install | 197/197 exports native (209 functions) | 198/198 (210, with one cost export added after the iOS full run) |
| Earlier areas | unchanged: 0 differences | same |
| `HermesInternal` version | `260318099.0.5` → the React Native 0.88 local-time rule | same |
| Dates, device zone (Europe/Lisbon, 308 transitions) | 97 equal, 0 differences (+3 native-only error-path checks) | same |
| Dates, `TZ` = America/New_York, Australia/Lord_Howe, America/Sao_Paulo, Asia/Kolkata, Pacific/Chatham | 0 differences in each | same |
| Classes, second batch | 46 equal, 0 differences | same |

Nothing differed, so nothing was fixed. Checked and equal to Hermes, among others: the old local-time rule chosen from the
version (`new Date(1900, 0, 1).getTimezoneOffset()` is 0 in Lisbon and 300 in New York, the standard offset now, not
the local mean time the 0.89 rule gives), the equivalent-year mapping outside 1970–2038 (in São Paulo the old rule
puts "transitions" at `2038-01-19T03:14:07.001Z` and at each 1 January after 2038: the native code has the same ones),
Lord Howe's 30-minute daylight saving time, Chatham's +12:45/+13:45, wall times in the gap and in the repeated hour
through the constructor and `setHours`, `toString`/`toDateString`/`toTimeString`/`toUTCString`/`toISOString` and a date
in a template, `Date.parse` of Hermes's own output in each zone, `RangeError: Date value out of bounds` thrown uncaught
across JSI (class and message), `Invalid Date`, dates at ±8.64e15 and one millisecond beyond. At the boundary: the same
object passed twice is `===` natively, `setTime` reaches the caller's object (also inside an array, a record, a
`Map<string, Date>` value and before an error), a date with its own properties keeps them, new dates are created once
(`r[0] === r[1]` for the same date returned twice, also from an `async` export and inside `Map<string, Date>` results),
a value that is not a `Date` gives an `Error` with its path. `Date.now()` natively is an integer between two JavaScript
reads, never going backwards, in 2,000 calls. Classes: identical results for every input of `tests/classes2.test.ts`,
and 2,000 calls building and dropping a cyclic graph through collection fields.

Costs (iOS simulator, Release, ns per call or element; Android behaviour only, as above, with its numbers only where
they show something the simulator does not):

| Case | Native | JavaScript |
|---|---|---|
| `getUTCHours` | 54 | 108 |
| `getHours` (local) | 11,300–12,800 (Android: 820–1,600) | 430–500 (Android: 430–610) |
| 17 fields and 6 texts of one instant, local time | 158,000–176,000 | 4,400–4,800 |
| `Date.now()` (per call through JSI) | 99–104 | 41–58 |
| A new `Date` returned (per call) | 416–427 | 45–48 |
| `Date[]` in, one changed (per element) | 580–608 | — |
| `c3Stacks(12)`: a class with array fields (per call) | 583 | 2,944 |

Local time is the outlier. The native code calls `localtime_r` for every local field (the rule is to call the same
function as Hermes), and on the iOS simulator one `localtime_r` costs about 11 µs (on the Mac, outside the simulator,
about 0.3 µs; on the Android emulator, about 1 µs). Hermes keeps an offset cache and calls it rarely, so local-time code
is 25× slower natively than in Hermes on the simulator and about 2× on the emulator (UTC methods are 2× faster
natively). Not measured on a physical iPhone. A port of Hermes's `LocalTimeOffsetCache` would remove it; it was not
done here, because the cache's reset points decide the result when the zone changes while the app runs (see *Dates:
Hermes's offset cache* in language.md).

> **Superseded** (sixth round): the offset cache is ported, and local time no longer has this cost.

## Fourth round: `Intl`, `x!` without a value, `a[i]++` as a value, `Date` in written-back and `async` parameters

Same app, devices and method. New fixtures (each with an identical JavaScript copy in
`checks/js/`):

- `checks/intl.xtr.ts`: the cases of `tests/fixtures/ffi_intl.ts` and more: `Number#toLocaleString`, `localeCompare`,
  `toLocaleUpperCase`/`toLocaleLowerCase`, `Date#toLocale*String`, `Intl.NumberFormat` (currency, percent, compact, unit),
  `Intl.DateTimeFormat` (styles, fields, time zones, eras) and `Intl.Collator` (sensitivity, numeric, case first,
  punctuation) with literal options in 12 locales (es-ES, pt-PT, en-US, ar-EG, ja-JP, de-CH, tr-TR, zh-Hans-CN, hi-IN, fr-CA,
  he-IL, en), sorting with `Collator#compare` and `localeCompare` (26 hand-picked strings and 500 random ones), Intl errors
  caught (`RangeError`, class and message: digits out of range, an unknown time zone, an invalid date, a bad locale tag, a
  missing or invalid currency, an unknown unit, `dateStyle` with `year`) and uncaught across JSI, Intl objects as class
  fields, parameters and results, the async path (`async` exports, `Promise.all`, a `Date` parameter formatted before the
  first `await` and changed by the caller after the call, a rejected promise), 8 `async` exports of 300 formats each started
  together while the JavaScript thread is busy for 100 ms (no deadlock, a 60 s guard), and the costs.
- `checks/leftovers4.xtr.ts`: `tests/fixtures/non_null.ts` (`m.get(k)!.push`, `x!.p`, `x!.p = v`, `x!.p += v`, `x!.m()`,
  `a.find(cb)!.x`, `a.at(i)!.x`, `s!.length`, `xs![0]`; caught, and uncaught from sync and `async` exports), the cases of
  `tests/increment-elem.test.ts` (`a[i]++`/`++a[i]`/`a[i]--` as values on `f64[]`, `i32[]`, `Int8Array`,
  `Uint8ClampedArray`, `Float32Array`, `Uint32Array`, a `Float64Array` parameter and an array inside a record) and the
  `Date` cases of `tests/fixtures/ffi_dates.ts` (push, reorder, fields and `Map` values of written-back parameters, with
  the identity of every date; `Date` parameters of `async` exports read before the first `await`, also local time and
  `Intl.DateTimeFormat`, with the caller changing the date right after the call).

`MODE=updated` runs only these two areas. The app's locale can be changed without touching the device's: `LOCALE_APP=<tag>`
(iOS: the `-AppleLocale`/`-AppleLanguages` launch arguments; Android: the `locale` extra, `Locale.setDefault` in
`MainActivity` before React Native starts, which Hermes's Android `Intl` reads).

The new areas were also run with pt-PT, ar-EG and ja-JP as the app locale.

| Area | iOS | Android |
|---|---|---|
| Install | 243/243 exports native | same |
| Earlier areas | unchanged: 0 differences | same |
| `m.get(k)!.push` without the key (`rsAddForced`) | was the documented panic; now the same `TypeError` as Hermes, checked as equal | same |
| Intl, device locale (iOS: en-PT; Android: en-US) | 122 equal, 0 differences | 122 equal, 0 differences after the `NaN` fix (2 before) |
| Intl, app locale pt-PT, ar-EG, ja-JP | 0 differences in each (only the region changes: the app bundle has only English, so Foundation keeps `en`: en-PT, en-EG, en-JP) | 0 differences in each (the whole locale: Arabic digits with ar-EG) |
| `x!`, `a[i]++`, `Date` in written-back and `async` parameters | 63 equal, 0 differences | same |

Found and fixed (with a regression test, `tests/intl-jsi.test.ts`):

- **The sign of `NaN` in Android's `Intl`.** Hermes on Android formats a `NaN` with its sign bit (`(NaN).toLocaleString()`
  is `-NaN`, `Intl.NumberFormat` too, also inside an error message), and Hermes's own `NaN` has it (`0xfff8000000000000`:
  the global, `0/0`), while every number that enters Hermes through JSI is canonicalized to `0x7ff8…`. So a `NaN` passed
  by JavaScript to a native export and formatted there was `NaN`, and `-NaN` in the JavaScript copy (`inNumbers(NaN)`,
  `inAsync(NaN)`). Now a locale operation whose number is a `NaN` with the sign runs through a small JavaScript
  function that puts Hermes's own `NaN` in that place (the native code cannot pass it through JSI), and `NaN` in the native
  code is Hermes's constant (`0xfff8…`, it was `f64::NAN`). Checked on the host through `Intl` for 23 operations
  (`Math.*`, arithmetic, negation) and on the emulator: 0 differences. A `NaN` returned to JavaScript still arrives as
  `0x7ff8…` (Hermes canonicalizes it): documented in language.md, *The bits of a `NaN`*. iOS formats `NaN` without the
  sign, so it never showed there.

Checked and equal to Hermes, among others: the error messages of Hermes's Android `Intl` (they include a Java stack trace,
`com.facebook.hermes.intl.JSRangeErrorException: … at com.facebook.hermes.intl.OptionHelpers…`, identical on both sides),
`İ`/`ı` and Lithuanian/Turkish/Azeri/Greek case mapping, `ß` vs `ss`, lone surrogates in `localeCompare`, the sort order
of 500 random strings with five collators, `Date` formatting in five time zones, the 8 concurrent `async` exports
(identical results, no deadlock), uncaught `RangeError`s across JSI (class and message), `x!` messages (`Cannot read
property 'push' of undefined`, `Cannot read property 'length' of null`, the `set` form for `x!.p = v`…), the
`a[i]++` conversions (`Int8Array` 127 → -128, `Uint8ClampedArray` 254.5 → 255, `Float32Array` rounding, `Uint32Array`
wrap), every date's identity after `r4Agenda`/`r4Rotate`/`r4InMap`, and the time an `async` export reads from a `Date`
the caller changes right after the call.

Costs (iOS simulator, Release; JavaScript is the same function run by Hermes; Android timings are behaviour only):

| Case | Native | JavaScript |
|---|---|---|
| `nf.format(x)`, one `Intl.NumberFormat` (per call) | 1.06–1.10 µs | 0.67 µs |
| `x.toLocaleString('de-DE')` (per call; Hermes builds a formatter each time) | 24.3–25.5 µs | 22.8–24.5 µs |
| `sort` with `localeCompare`, 2,000 strings (per element, about 11 comparisons) | 14.0–15.2 µs | 11.1–11.4 µs |
| `sort` with `Collator#compare`, 2,000 strings (per element) | 7.0–7.4 µs | 5.1–5.5 µs |
| `nf.format(x)` from an `async` export (per call: to the JavaScript thread and back) | 45–50 µs | — |
| Longest gap of a 5 ms `setInterval` while a worker formats 2,000 numbers (98–101 ms) | 17–23 ms | — |

Per comparison: about 1.4 µs natively against 1.0 µs with `localeCompare`, 0.67 µs against 0.5 µs with a `Collator`, the
same ratios as on the host. A locale operation from a worker thread costs 45–50 µs on the simulator (60 µs on the
host): it waits for the JavaScript thread, which runs the operations between its own tasks (the interval above still
ticked, with gaps of up to 17–23 ms). On the Android emulator the same is about 0.5 ms per operation under swap; as with
local time, keep locale operations out of hot loops of `async` functions.

## Fifth round: exported classes, imports between `*.xtr.ts`, constants, destructuring, derived types, typed-array fields and borrows

Same app, devices and method. New fixtures (each with an identical JavaScript copy in
`checks/js/`):

- `checks/state.xtr.ts`: exported classes. A graph (`StGraph`) with `Float64Array` and `Map` fields, getters, a
  setter, `static readonly` constants, methods that read, write back into a typed array, throw a custom error class
  (`StNoRoute`) or a `RangeError`, and take another instance (`unite`, `same`) or an optional one; an instance passed to an
  exported function (`stDegree`); a counter (`StCounter`); a big block (`StBlock`, `n` numbers); a mesh (`StMesh`) with
  typed-array fields, a borrowed row of a record array and destructuring of a field (`const { id, weight } = this.#table[i]`).
  Also, from the app: a method called on `{}`, a detached method, a getter on `{}`, an instance of another class, a plain
  object passed as an instance, a JavaScript subclass of the class (each must be the same `TypeError` natively), many
  instances created and dropped (`MODE=memory`) and instances alive while the runtime reloads (`MODE=reload`).
- `checks/geo5.xtr.ts` and `checks/routes5.xtr.ts`: one module importing types, constants and functions from another
  (also renamed, `import { g5Haversine as dist }`), a private helper with the same name in both, and the fallback of each
  file on its own (`MODE=crash`).
- `checks/conveniences.xtr.ts`: module constants, destructuring (records, arrays, parameters, `for … of`), `Pick`, `Omit`,
  `Partial`, `Readonly` aliases, typed arrays inside records (results, parameters, written back), borrows (`const row =
  table[i]` read and changed in place, a `Map` value borrowed) and `a[i - 1]` on `i32` without `| 0`.

`MODE=state` runs these three areas.

| Area | iOS | Android |
|---|---|---|
| Install | 288/288 exports native (330 functions: with constructors, methods and accessors) | same |
| Exported classes | 25 equal, 0 differences; 6 checked natively only (below) | same |
| Imports between files | 11 equal, 0 differences | same |
| Constants, destructuring, derived types, typed-array fields, borrows | 31 equal, 0 differences | same |
| Fallback per file (`MODE=crash`, Release with a bundle built after changing the sources) | `routes5` changed: `routes5` 0/9 native (warning in the log), `geo5` 4/4 native; `geo5` and `state` changed: `geo5` 0/4, `routes5` 0/9 (it imports `geo5`), `state` 0/8 (the whole class in JavaScript), `conveniences` native. Results equal in every case | not repeated (same bundle code) |
| Reload with live instances (Debug, `XTR_BUILD=always`, 20 instances of 4 MB plus a graph alive at each reload) | 66 reloads in 70 s, one process, no crash; memory steady at ~400 MB (the instances of each destroyed runtime are freed) | — |
| Many big instances (`MODE=memory`, 4 × 150 `StBlock(250_000)`, 2 MB each) | without JavaScript garbage, 186 MB → 1.2 GB; with garbage, back to ~205 MB after the first round | without JavaScript garbage the system killed the app at 1 GB (`lowmemorykiller`) |

Checked natively only (JavaScript cannot be compared there): a method, getter or detached method called on `{}`, an
instance of another class and a plain object passed as an instance are a `TypeError` naming the parameter (`"this" must
be an instance of StGraph created natively`); Hermes running the JavaScript gives other `TypeError`s (`undefined is not a
function`…). An instance of the **JavaScript copy** of the class passed to a native method (mixing the two builds, which
an app does not do) is the same `TypeError` natively and works in JavaScript. A JavaScript subclass of the class (`class
Mine extends StGraph`, with its own method) is equal on both sides: `instanceof`, inherited methods and getters, the
instance passed to an exported function and to itself.

Found:

- **Native memory is invisible to Hermes's collector** (the lifetime of exported instances, [language.md](../language.md#exported-classes-state-across-calls)): an app that creates big
  instances in a loop without allocating in JavaScript grows until the system kills it. Fix planned, not done:
  `setExternalMemoryPressure` with the instance's size after each constructor.
  **Superseded** (seventh round): done.
- **`a[i]!++`** (what TypeScript asks for with `noUncheckedIndexedAccess`, as in Praça) was `TSN099`. Fixed: the `!` of an
  element under `++`/`--` is ignored (`tests/increment-elem.test.ts`).

Costs (iOS simulator, Release; JavaScript is the same class or function run by Hermes, whose `#private` fields Babel turns
into `WeakMap`s; Android timings are behaviour only):

| Case | Native | JavaScript |
|---|---|---|
| Method call on kept state, `c.sum(x)` | 146 ns | 251 ns |
| Exported function `stFlatSum(n, x)` | 125 ns | 21 ns |
| BFS on a 64-node graph kept in the instance | 2.1 µs | 18.6 µs |
| `new StCounter()` | 492 ns | 195 ns |
| `r5Length`, 10 000 points through an imported `g5Haversine` (per point) | 68.5 ns | 436 ns |

## Sixth round: `number`, truthiness, unions and tuples, closures, platform functions, JSON

Same app, devices and method. The emulator ran without memory pressure this time, so its
timings are reported next to the simulator's. New fixtures, each with an identical JavaScript copy in `checks/js/`; the
first twelve are the host fixtures with their exports prefixed (every name in `global.__xtr` is shared by the app):

- `checks/n6number.xtr.ts`, `n6truthiness.xtr.ts`, `n6unions.xtr.ts`: `tests/fixtures/number.ts`, `truthiness.ts`,
  `unions_number.ts`, with the inputs of `tests/number.test.ts` and `tests/truthiness.test.ts` (0, -0, NaN, ±Infinity, '',
  `undefined`, 2^31, 2^53 + 2…).
- `checks/u6unions.xtr.ts`, `u6boundary.xtr.ts`, `u6tuples.xtr.ts`: `unions.ts`, `ffi_unions.ts` (the boundary
  scenario of `tests/unions.test.ts`: parameters, results, fields, elements, `Map` values, optionals, `console`, an
  `async` export, and 13 values outside the types) and `tuples.ts`.
- `checks/k6closures.xtr.ts`: `closures.ts` with the five input rows of `tests/closures.test.ts`.
- `checks/p6platform.xtr.ts`, `p6cache.xtr.ts`: `platform.ts` (every code point U+0000–U+10FFFF with upper, lower
  and the four forms, context texts, the bad-form error, in-place forms, closures) and `dates-cache.ts` (the
  3000-operation local-time sequence).
- `checks/j6json.xtr.ts`, `j6uses.xtr.ts`, `j6closures.xtr.ts`: `json.ts`, `json_uses.ts`, `json_closures.ts` with the
  cases of `tests/json.test.ts` (stringify of every type, `space`, cycles and the 512-level limit, valid parse texts, the
  61 syntax-error texts, typed parse in closures, written-back parameters, `async`).
- `checks/x6extra.xtr.ts`: costs and what the host fixtures do not cover — index loops with `number` and with `i32`,
  `getHours` loops, local constructors, `toUpperCase` of 2.2 M ASCII units in place and with a copy, about 66 KB of JSON
  (412 stops) both ways, and the platform functions (case mapping, `normalize`, local time) from `async` workers.

`MODE=sixth` runs these areas, `MODE=hours6` only local time (for `TZ_APP`), `MODE=memory6` the 2.2 M-unit case
mapping and 20,000 `async` calls while the process is sampled from outside. For Android's runtime path the library now
reads `debug.xtr.unicode` (`UNICODE_RUNTIME=1` in `run-emu.sh` sets it to `runtime` before the launch and clears it
after): with it, `JNI_OnLoad` skips `AndroidUnicodeUtils` and the bridge asks `String.prototype`, as when the class is
missing.

| Area | iOS | Android |
|---|---|---|
| Install | 440/440 exports native (482 functions) | same |
| Earlier areas (rounds 1–5) | unchanged: 0 differences | same |
| `number` | 122 equal, 0 differences | same |
| Truthiness (`\|\|`, `&&`, `!`, `if`, `?:`, loops) and `number` with unions | 658 equal, 0 differences; 3 documented (below) | same |
| Literal types, discriminated unions, tuples | 41 equal, 0 differences; 15 values outside the type, each an `Error` natively | same |
| Closures | 110 equal, 0 differences | same |
| Platform functions and local time | 156 equal, 0 differences | same |
| Same, runtime path (`debug.xtr.unicode=runtime`) | — | 156 equal, 0 differences |
| Local time, `TZ` = Europe/Lisbon (device), America/New_York, Australia/Lord_Howe, America/Sao_Paulo, Asia/Kolkata, Pacific/Chatham | 14 equal, 0 differences in each | same |
| JSON | 115 equal, 0 differences; 5 documented (a valid JSON of another shape) | same |

Nothing differed, so nothing in the compiler was fixed. Documented, not bugs:

- `un6Truthiness(-1)`, `(2.5)`, `(NaN)`: `bits[k % 2]` with an index that is not an element is `undefined` in JavaScript and a
  panic natively (`index -1 is not an array index`), the known out-of-range divergence at the time.
  **Superseded:** native code now gives the JavaScript result here. The host test
  only passes integers ≥ 0.
- Values outside a type crossing JSI are an `Error` with the path, from sync and `async` exports (`"m" must be 'walk' |
  'bus' | 'train'`, `"t.meters" must be a number (f64)`, `"p" must have 2 elements ([f64, f64]), not 3`, `"z.c" must be 0`
  for `-0`, `"m[0].value.kind"` for a `Map` value, the promise rejected for `async`); JavaScript goes on with
  `undefined`/`NaN`.
- `JSON.parse` of a valid JSON of another shape is a `TypeError` with the path natively (`at $.legs: expected an
  array, got the number 5`, `at $ expected an array of 3 elements, got an array of 2 elements`, a literal outside the
  union); JavaScript returns an object of the other shape.

Checked and equal to Hermes, among others: 0, -0, NaN and '' through every truthiness form, the counters saturating at
±2^53, `Map` keys 0/-0/NaN; tuples and literal fields read back with `Object.keys` order, the `console` lines of union
records; shared counters, comparators and hoisted functions; no export of the closures fixture receives or returns a
function (TSN116 keeps them out at compile time) and all 22 are native. Case mapping and the four normalizations of
every code point (39,491 lines that change) are identical to Hermes on both platforms — iOS's CoreFoundation and
Android's `java.text` —, sync and from `async` workers. The cache sequence (5 seeds × 3000 operations) and local time
from closures and from workers are equal in the six zones; the native cache is per thread and sees only native queries,
Hermes's has seen every earlier JavaScript `Date` call of the run. JSON: the SyntaxError messages of Hermes for the 61
texts (also `'['.repeat(100000)`), what only Hermes accepts (`1.`, `-01`), `TypeError: cyclical structure in JSON
object`, `RangeError: Maximum nesting level in JSON stringifyer exceeded` at 512, `space` as number, string, clamp and
`'\t'`, `Date`s and typed arrays. The class key order is the one the compiler assumes with the app's real Babel config
(`j6Classes`: base fields, subclass fields, the `undefined` field left out), and `#secret` is not written.

Platform specifics:

- **iOS** links CoreFoundation with no project change: the Release binary imports `_CFStringUppercase`,
  `_CFStringLowercase`, `_CFStringNormalize`, `_localtime_r` and `_tzset`; `CoreFoundation.framework` comes in as a system
  framework.
- **Android**: logcat has no `AndroidUnicodeUtils not found` line in any run (only `global.__xtr installed`; with the
  flag, `debug.xtr.unicode=runtime: case mapping and normalize go through JavaScript`). Under 2,000 `async` calls (100 at
  a time, 60 s guard) and then 20,000 more: no hang, no difference, exactly 3 `xtr-worker` threads (the pool, attached
  once as daemons and kept), the process thread count steady at 29–30, `VmRSS` steady at 161–170 MB (`VmHWM` 176.7 MB).
- **Memory of in-place `toUpperCase`** (2.2 M ASCII units, 200 calls each way): the process RSS does not resolve the
  4.4 MB native copy saved (iOS 198–204 MB during both native phases, 207 MB peak while Hermes does the same; Android
  `VmRSS` 159 MB native, 173 MB peak with Hermes). The saving stays measured on the host (counting allocator); on the
  devices the in-place form is 5–10 % faster than the copy.

Costs (Release, per element or per call; JavaScript is the same function run by Hermes; from the `MODE=sixth` runs,
within 5 % of the `MODE=checks` runs in the raw logs):

| Case | iOS native | iOS JS | Android native | Android JS |
|---|---|---|---|---|
| Index loop over `Float64Array`, `number` counter | 1.0 ns | 33.7 ns | 1.1 ns | 32.4 ns |
| Same, `i32` counter | 1.0 ns | 34.1 ns | 1.0 ns | 32.1 ns |
| `a[i] - a[i - 1]` on `number[]`, `number` | 2.0 ns | 18.2 ns | 2.8 ns | 12.8 ns |
| Same on `f64[]`, `i32` | 1.8 ns | 20.3 ns | 2.8 ns | 14.1 ns |
| `toUpperCase`, 14 chars non-ASCII, loop inside the export | 408 ns | 377 ns | 632 ns | 721 ns |
| `normalize('NFD')`, 14 chars non-ASCII, loop inside | 484 ns | 498 ns | 908 ns | 995 ns |
| `toUpperCase`, 14 chars ASCII, loop inside | 48 ns | 82 ns | 82 ns | 80 ns |
| `toUpperCase`, non-ASCII, one JSI call each | 740 ns | 377 ns | 1,008 ns | 719 ns |
| Same through the runtime path (`debug.xtr.unicode=runtime`), loop inside / `normalize` | — | — | 1,578 / 1,992 ns | 722 / 1,034 ns |
| `async` call with non-ASCII case mapping (2,000, 100 at a time) | 7.4 µs | — | 12.7 µs (runtime path: 264 µs) | — |
| `getHours` after `setTime`, same day | 27 ns | 68 ns | 29 ns | 68 ns |
| Same, hour steps | 27 ns | 76 ns | 37 ns | 78 ns |
| Same, hour steps, Australia/Lord_Howe | 17,900 ns | 17,900 ns | 302 ns | 296 ns |
| Same, 3-day steps | 1,515 ns | 1,535 ns | 102 ns | 145 ns |
| `new Date(y, m, d, h, mi)` | 101 ns | 149 ns | 139 ns | 166 ns |
| `toUpperCase` of 2.2 M ASCII units across JSI, in place / with a copy | 3.1–3.4 / 3.5–3.7 ms | 7.5–7.9 ms | 2.9–3.3 / 3.2–3.6 ms | 7.4–7.8 ms |
| `JSON.stringify` of 412 records (66,066 units) | 180 µs | 265 µs | 168 µs | 267 µs |
| `JSON.parse` to `StopL[]` of the same text, and a walk | 247 µs | 200 µs | 267 µs | 201 µs |
| Parse, change and `JSON.stringify(…, null, 1)` in one call, text across JSI | 0.70 ms | 0.78 ms | 0.76 ms | 0.87 ms |

`number` costs nothing against `i32` in index loops (the compiler proves the counters are integers). Local time no longer
costs 11–13 µs per `getHours` on the simulator (third round): with the port of Hermes's offset cache it is 2.5× faster
than Hermes, and the cache's worst case (3-day steps, each a miss and a `localtime_r` of ~11 µs on the simulator) costs
the same on both sides. In Lord Howe the 0.5 cache misses on every hour step (its 30-minute daylight saving time), for
Hermes and for the native port alike. Case mapping of non-ASCII text now costs what Hermes's costs (the same
CoreFoundation or Java call); one JSI call per short string still dominates, as for any short native call. On Android the
JNI path is 2.5× faster than the runtime path and 20× faster from `async` workers, which no longer hop to the JavaScript
thread. Typed `JSON.stringify` is 1.5× faster than Hermes; typed `JSON.parse` is 1.2–1.3× slower than Hermes's parser
plus a JavaScript walk (it checks every value against the type; Hermes's plain `JSON.parse` of the text alone is 178 µs).

## Seventh round: memory of kept state (native size for the collector, cycles through function values)

Same app, devices and method. New fixture
`checks/m7memory.xtr.ts` (identical JavaScript copy in `checks/js/m7memory.ts`): an exported class `M7Listener` with
about 2 MB of numbers that keeps a function value capturing `this` and a ring of instances, and `m7Cycles`, which builds
cycles through function values and shared cells inside one call. `MODE=memory7` runs, while the process memory is
sampled from outside every 0.4–0.5 s (`ps -o rss` on the Mac for the simulator, `VmRSS` of `/proc/<pid>/status` on the
emulator):

1. the fifth round's loop: 4 × 150 `new StBlock(250_000)` (2 MB each), no other JavaScript garbage;
2. 4 × 150 `M7Listener(250_000)` that keep themselves through a function value and a ring, with JavaScript garbage;
3. the same without JavaScript garbage;
4. 4 × 50 calls of `m7Cycles(200)` (200 cycles through function values, each holding 1000 numbers);
5. then an instance created before the phases (with its function and ring) is used again, and the costs are measured.

For comparison, the same app was also run on iOS with the previous bridge (no size reported), and the `MODE=state`
costs were measured with the previous bridge once and with the new one three times.

| Phase (process memory, end of each round) | iOS, previous bridge | iOS | Android |
|---|---|---|---|
| Start | 187 MB | 187 MB | 149 MB |
| 2 MB blocks, no JavaScript garbage | 191 → 481 → 770 → 1,271 MB | 191 → 221 → 220 → 220 MB | 155 → 183 → 167 MB |
| Instances that keep themselves through a function value, with garbage | 1,355 MB | 224 MB | 176–186 MB |
| Same, no garbage | 1,355 MB | 224 MB | 175–179 MB |
| Cycles through function values inside a call | 1,372 MB | 225 MB | 168–173 MB |

Every case gives the same result as the JavaScript copy (`ok=3 diff=0`), including the instance kept across all the
phases. With the previous bridge the iOS app reached 1.27 GB in the first phase (the fifth round found 1.2 GB; on the
Android emulator the system killed the app at 1 GB). In phases 2–4 with the previous bridge the cycles are still freed
(the Rust side is the new one), so its memory does not grow further there; before this change the class of phase 2 was
rejected by TSN092 and the closure cycles of phase 4 leaked (host: 6.7 MB after 1,000 calls of the host fixture).

Costs (Release; iOS in one session with both bridges; Android timings are noisier, three runs of the new bridge):

| Case | iOS, previous bridge | iOS | Android, previous bridge | Android |
|---|---|---|---|---|
| Method call on a small instance, `c.sum(x)` | 157 ns | 161–165 ns | 231 ns | 247–283 ns |
| Exported function `stFlatSum(n, x)` (no instance) | 130 ns | 134–142 ns | 195 ns | 205–217 ns |
| Method through a kept function value, `o.fire()` | 140 ns | 149–154 ns | — | 220 ns |
| `new M7Listener(10)` + `arm()` (under 1 KB: not reported) | 1,008 ns | 1,044 ns | — | 1,484 ns |
| Same, when every instance was reported (no 1 KB floor) | — | 1,363–1,530 ns | — | — |
| `new StCounter()` | — | — | 424 ns | 409–474 ns |
| Getter on a 2 MB instance (sums 250,000 numbers) | 239 µs | 236 µs | — | 294 µs |
| One cycle through function values freed at the end of a call (`m7Cycles`, with 1000 `push`) | 3.7 µs | 3.8 µs | — | 3.1 µs |

The size estimate and the comparison cost about 5–9 ns per method call on the simulator, 10–25 ns on the emulator
(within its noise: the exported function without instances moved by 10–20 ns too) and 10–14 ns on the host. The first
`setExternalMemoryPressure` on an object cost about 400 ns on the simulator, so instances under 1 KB are not reported.
