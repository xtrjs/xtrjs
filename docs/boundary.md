# Designing functions that cross the boundary little

This guide helps you keep your native functions fast.

When you call an exported function of a `*.xtr.ts` file, it runs natively. But its arguments and its result still have
to travel between Hermes (the JavaScript engine) and Rust, on every call. We call that trip **crossing the boundary**.
It goes through JSI, React Native's interface between JavaScript and native code.

Some values cross for free. Others are copied element by element, and the copy can cost more than the native code saves.

**You will learn**

- What each kind of value costs to cross
- When an export is likely to be slower than the same function in JavaScript
- What the `xtrjs/boundary-cost` warning means ([TSN140](#tsn140) and [TSN141](#tsn141))
- Six patterns that keep the crossing small, each with its measured gain

## Checklist

Start here. The rest of the page explains each point.

- Pass numeric data as typed arrays (`Float64Array`, `Int32Array`…), one per field.
- Put data that many calls use into an exported class instance, once. Then pass only numbers.
- Turn many small calls into one call over arrays.
- Return typed arrays, write into a buffer the caller passes, or return only the few numbers the caller needs.
- Keep locale formatting and `localeCompare` in JavaScript (or outside hot loops).
- Put work longer than a frame in an `async` export.
- Read the `xtrjs/boundary-cost` warnings. When unsure, measure: `node benchmarks/boundary/bench.ts` on the host, or
  add a case to `examples/rn-bench/boundary.ts` and run `MODE=boundary` on a device.

## What crosses for free and what is copied

The numbers on this page come from an iOS simulator, an Android emulator and a Mac (the "host"). See
[How we measured](#how-we-measured).

| Value | How it crosses | iOS simulator | Android emulator |
|---|---|---|---|
| `number`, `boolean`, `i32`, `f64` | a register | — | — |
| Typed array in (`Float64Array`, `Int32Array`…) | no copy: Rust reads the JavaScript buffer | 1 ns per element | 1 ns per element |
| Typed array out (a new `Float64Array`) | one buffer | 2.2 ns per element | 1.1 ns per element |
| Typed array inside a returned record | one buffer, as a typed array out | 1.7 ns per element | 0.9 ns per element |
| Writing into a typed array the caller passes | no copy either way | 1 ns per element | 1 ns per element |
| `string` in, only its `length` used, returned unchanged or compared with one of another length | no copy: a reference to the JavaScript string | 0.28 µs per call at any length | 0.37 µs per call at any length |
| `string` in, its characters read | copied once as UTF-16, on the first read | 1.6 ns per code unit | 1.1 ns per code unit |
| `string` out (a string built natively) | copied as UTF-16 | 1.6 ns per code unit | 1.1 ns per code unit |
| `number[]` in | element by element | 46 ns per element | 101 ns per element |
| `number[]` out | a new `Array` | about 45 ns per element | about 35 ns per element |
| `Map<number, number>` in | `forEach` with a native callback | 142 ns per entry | 240 ns per entry |
| `string[]` in | each string copied | 125 ns per element | 220 ns per element |
| Records `{ x, y }[]` in | each field read by name | 163 ns per record | 328 ns per record |
| Records `{ x, y }[]` out | a new object per record | 240 ns per record | 280 ns per record |
| One record parameter `{ lat, lon }` | each field read by name | about 270 ns | about 400 ns |
| An instance of an exported class | a handle (its state stays native) | the cost of a call | the cost of a call |

A `string` parameter of a synchronous export is copied only when native code reads its characters. Strings inside
other values (`string[]`, record fields, `Map` keys) are always copied. So are the parameters of `async` exports. A typed
array inside a returned record crosses like a returned typed array
([measurements](measurements/boundary-strings-typed-2026-12-13.md)).

The `Map` and `Set` figures on this page were measured before their hashers were seeded
([current hashing numbers](../benchmarks/hash/README.md)).

How to read the per-element costs: they are the native time of a sum over 100,000 elements, where the sum itself is
about 1 ns per element. The record parameter is the difference between passing two records and four numbers to the same
function (see [batching](#2-batching)). Each call also has a fixed cost. With four numbers and seven transcendental
calls (functions such as sine or logarithm), one call took 0.30 µs (iOS) and 0.35 µs (Android) natively, against 0.39
and 0.35 µs for the whole function in JavaScript.

Now compare with JavaScript. Hermes spends this much on one cheap pass over the same data: about 12 (iOS) and 7
(Android) ns per element for a sum over a `number[]`, 21–24 ns over records, 19–22 ns over strings. Copying records or
strings costs **6–14 times** a cheap pass. So native code can only win if it does much more than that per element, or if
the data does not have to cross at all.

## When the native code pays off

This table divides the JavaScript time by the native time, for 100,000 elements (1,000 for O(n²)). Above 1, the export
is faster than the same function in JavaScript.

| Work per element | `Float64Array` | `number[]` | records | columns (two `Float64Array`) | `Map` | `string` | `string[]` |
|---|---|---|---|---|---|---|---|
| **Sum** (one cheap pass) | 35× / 33× | 0.26× / 0.07× | **0.13× / 0.07×** | 41× / 37× | 2.5× / 1.3× | 28× / 31× | **0.17× / 0.09×** |
| **Light** (a square root and three operations) | 99× / 97× | 1.7× / 0.70× | **0.61× / 0.30×** | 107× / 107× | 3.1× / 1.6× | 68× / 88× | **0.83× / 0.43×** |
| **Two** (a sine and a cosine) | 8.4× / 4.3× | 1.2× / 0.57× | **0.54× / 0.27×** | 8.5× / 4.3× | 2.8× / 1.5× | 7.7× / 4.0× | **0.63× / 0.35×** |
| **Heavy** (sine, cosine, logarithm, square root) | 5.6× / 5.0× | 2.3× / 1.4× | 1.1× / 0.60× | 6.6× / 5.2× | 3.1× / 1.9× | 5.6× / 5.1× | 1.2× / 0.80× |
| **Sort** (O(n log n)) | 3.8× / 1.5× | 6.6× / 5.4× | 4.8× / 3.2× | 5.6× / 3.1× | 6.2× / 4.0× | 16× / 16× | 3.3× / 2.5× |
| **Pairs** (O(n²), 1,000 elements) | 105× / 93× | 67× / 48× | 50× / 32× | 79× / 67× | 52× / 37× | 219× / 88× | 2.2× / 1.5× |

(iOS simulator / Android emulator.)

What the table says:

- **Typed arrays, columns and strings**: native wins at every amount of work, from 1.5× (sorting a `Float64Array` on
  Android) to over 100×. Only very small inputs (10 elements) are close to even, because the call itself dominates.
- **Records and strings in an `Array`**: one cheap pass loses, by up to 14× on Android. To break even on iOS, native
  needs about three transcendental calls per element, and it still loses with them on Android. Anything O(n log n) or
  worse wins clearly.
- **`number[]`**: a pure sum loses (4× on iOS, 14× on Android). A few operations per element are enough to win on iOS.
  Ordinary single-pass functions fall in this zone, where a warning would be wrong on one platform or the other. So
  there is no warning for `number[]`. Prefer `Float64Array` for numeric data anyway: it costs nothing to cross.
- **`Map`**: native wins even a cheap pass. Hermes iterates a `Map` slowly: `for (const [k, v] of m)` costs JavaScript
  320–355 ns per entry, more than the copy.

## The hint: `xtrjs/boundary-cost`

The ESLint plugin (`xtrjs/eslint`, see [Editor and lint](tooling.md#editor-and-lint)) warns you in `*.xtr.ts` files
when an export is likely to be slower than JavaScript because of what crosses.

It is a warning, not a build error: the file compiles and runs the same. It is on in `xtr.configs.recommended` and in the
`.eslintrc` configuration (`xtrjs/eslint/legacy`). To silence one case (for example, a function you call once with a few
elements), write `// eslint-disable-next-line xtrjs/boundary-cost`.

It is built to be right when it speaks, not to catch every case. It looks only at the function's body and at the
functions of your program that it calls. When it cannot see through something (a call it cannot resolve, building
strings, `Map`/`Set` operations, `Date`, `Intl`, a `while` loop, recursion), it assumes the work may pay for the crossing
and says nothing.

### TSN140

*An export receives or returns records or strings in an `Array` and does at most one cheap pass over them.*

```ts
type Stop = { lat: f64; lon: f64 };

// TSN140: `stops` (Stop[]) is copied element by element on every call…
export function centre(stops: Stop[]): Stop {
  let lat: f64 = 0;
  let lon: f64 = 0;
  for (const s of stops) {
    lat += s.lat;
    lon += s.lon;
  }
  return { lat: lat / stops.length, lon: lon / stops.length };
}
```

What to do instead, in order of preference:

1. Keep the data in an exported class instance and pass indices or ids ([state](#1-state-in-an-exported-class)).
2. Pass one `Float64Array` per field ([columns](#3-columns-struct-of-arrays)).
3. Batch many small calls into one ([batching](#2-batching)).
4. Keep the function in JavaScript.

**When exactly it fires.** On an exported function, or a public method of an exported class (not its constructor: data
that crosses once into an instance is the recommended pattern), when both are true:

1. a parameter is an `Array` (or `ReadonlyArray`) of records, tuples, arrays or strings, or a record that holds one; or
   the result is one of those, built in a loop; and
2. the body makes at most one pass over the data (a `for`, `for … of` or one array method such as `map`, `reduce`,
   `join`), with no nested loop, no `sort`, no recursion, and fewer than three transcendental `Math` calls (or `**`)
   per element.

It does not fire for `number[]`, `boolean[]`, `Map`, `Set`, `string` or typed arrays (see the table above). It also does
not fire for an export that another `*.xtr.ts` file of the app imports, because native code calls it without copying.

### TSN141

*An export without loops takes records as parameters.*

```ts
// TSN141: `a` and `b` (Geo) are copied field by field on every call…
export function distance(a: Geo, b: Geo): f64 { … }

// Pass the numbers…
export function distance4(lat1: f64, lon1: f64, lat2: f64, lon2: f64): f64 { … }
// …or one call for all the pairs (see Batching).
```

Each call copies the records field by field (about 270 ns per record of two fields on the iOS simulator, 400 on the
Android emulator). That is more than the work of a function without loops. If you call it once, nobody notices. If you
call it in a loop from JavaScript, it is slower than JavaScript: a distance between two `{ lat, lon }` records, with
seven transcendental calls, was 2.1× (iOS) and 3.3× (Android) slower natively, per call.

The warning appears on the export's name. It does not fire when another `*.xtr.ts` imports the function, for instances
of exported classes (they cross as handles), or for constructors.

## The patterns

### 1. State in an exported class

Data that many calls use should cross **once**. Put it into an instance of an exported class, which keeps it natively
([Exported classes](language.md#exported-classes-state-across-calls)). Each call then passes only numbers: a query, an
index, an id.

Before:

```ts
type P = { x: f64; y: f64 };

// TSN140: every query copies all the points.
export function nearest(ps: P[], x: f64, y: f64): i32 { … }
```

After:

```ts
export class Points {
  #xs: Float64Array;
  #ys: Float64Array;
  constructor(xs: Float64Array, ys: Float64Array) {
    this.#xs = new Float64Array(xs);
    this.#ys = new Float64Array(ys);
  }
  nearest(x: f64, y: f64): i32 { … } // the same loop, over this.#xs and this.#ys
}

const points = new Points(xs, ys); // once
points.nearest(x, y);              // per query: two numbers in, one out
```

Measured: 10,000 points, 100 queries (`frNearestRec`, `frNearestCols`, `FrPoints`), in ms.

| | iOS simulator | Android emulator | host |
|---|---|---|---|
| JavaScript, records | 36.3 | 24.6 | 81.2 |
| native, records on every call | 171 (4.7× slower) | 322 (13× slower) | 137 |
| native, columns on every call (no copy) | 1.45 | 1.49 | 1.37 |
| native class: the constructor, once | 0.02 | 0.03 | 0.004 |
| native class: the 100 queries | **1.37 (26× faster than JavaScript)** | **1.32 (19× faster)** | 1.28 |

This pattern is for the native build. The same class run as JavaScript (Debug, or the JavaScript fallback) took
368 / 310 ms for the 100 queries, 10–13 times the stateless JavaScript function: in this loop Hermes is slow at reading
`#private` typed-array fields. In JavaScript the class costs more than it saves.

A real example: [Praça](https://getpraca.app) is written this way. Its `StreetGraph` receives the street map as
`Float64Array`s in the constructor, then answers `route(fromLat, fromLon, toLat, toLon)` per walk. Its `TripPlanner`
builds the timetable index once, then runs `search(query: Float64Array)` per trip. In that migration, the version without
state, which passed and re-indexed the data on every call, was about 12 % slower (273 ms against 244 ms for the same
workload).

### 2. Batching

Many small calls pay the call and the copy each time. One call with all the items, as typed arrays, pays them once.

Before:

```ts
type Geo = { lat: f64; lon: f64 };
export function haversine(a: Geo, b: Geo): f64 { … } // TSN141

for (let i = 0; i < n; i++) d[i] = haversine(from[i], to[i]);
```

After:

```ts
export function haversineAll(lat1: Float64Array, lon1: Float64Array, lat2: Float64Array, lon2: Float64Array, out: Float64Array): void {
  const n = out.length;
  if (lat1.length !== n || lon1.length !== n || lat2.length !== n || lon2.length !== n) throw new RangeError('columns of different lengths');
  for (let i: i32 = 0; i < n; i++) out[i] = hav(lat1[i]!, lon1[i]!, lat2[i]!, lon2[i]!);
}

haversineAll(lat1, lon1, lat2, lon2, d); // one call
```

Measured: 10,000 distances (`frHaversine`, `frHaversine4`, `frHaversineAll`), in ms.

| | iOS simulator | Android emulator | host |
|---|---|---|---|
| JavaScript, one call per pair | 3.94 | 3.50 | 6.34 |
| native, one call per pair, two records | 8.36 (2.1× slower) | 11.6 (3.3× slower) | 6.85 |
| native, one call per pair, four numbers | 2.95 (1.3× faster) | 3.51 (even) | 2.83 |
| JavaScript, one call for all (the same loop) | 3.79 | 3.38 | 6.07 |
| native, one call for all (columns) | **0.81 (4.9× faster)** | **0.76 (4.6× faster)** | 0.78 |

### 3. Columns (struct of arrays)

An array of records is the most expensive thing to cross (160–330 ns per record). Store the same data as one typed array
per field instead. We call these **columns**. They cross with no copy, and the loop over them is the same.

Before:

```ts
type Item = { weight: f64; count: i32 };

export function totalWeight(items: Item[]): f64 { … } // TSN140
```

After:

```ts
export function totalWeight(weight: Float64Array, count: Int32Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < weight.length; i++) s += weight[i] * count[i];
  return s;
}
```

Measured (the table above, `frSumRec` against `frSumCols` and the others): a cheap pass over 100,000 `{ x, y }` records
ran at 0.13× (iOS) and 0.07× (Android) of JavaScript's speed. Over two `Float64Array` columns, it ran at 41× and 37×.
That is 300–500 times faster than the records version, for the same work.

Build the columns where the data is produced (parsing, the network layer), not right before the call. Filling a
`Float64Array` from an `Array` in JavaScript costs about as much as the copy it avoids (measured on the host and the iOS
simulator), and `Float64Array.from(array)` several times more.

### 4. Returning small results

The result crosses too. Often the caller only needs a few numbers: return those.

The costs differ a lot. A new `Array` of numbers or records is built element by element in JavaScript's heap. A typed
array is one buffer. Writing into a buffer the caller passes needs nothing new at all.

```ts
export function prefixArr(a: Float64Array): f64[] { … }              // 100,000 numbers in an Array
export function prefixF64(a: Float64Array): Float64Array { … }       // a new Float64Array
export function prefixInto(a: Float64Array, out: Float64Array): void { … } // the caller's buffer
export function stats(a: Float64Array): Stats { … } // what the screen shows: type Stats = { min: f64; max: f64; mean: f64 }
export function toRecords(xs: Float64Array, ys: Float64Array): P[] { … } // TSN140: 100,000 records out
```

Measured: 100,000 elements in, in ms.

| | iOS simulator | Android emulator | host |
|---|---|---|---|
| JavaScript, `number[]` result | 5.74 | 5.51 | 7.58 |
| native, `number[]` result | 4.63 | 3.58 | 3.91 |
| native, `Float64Array` result | 0.22 | 0.11 | 0.11 |
| native, written into the caller's `Float64Array` | **0.11** | **0.10** | 0.09 |
| native, a record of three numbers | 0.50 | 0.14 | 0.47 |
| JavaScript, records result | 11.1 | 12.5 | 15.0 |
| native, records result | 24.3 (2.2× slower) | 28.2 (2.3× slower) | 19.9 |

A typed-array result is 20–35× cheaper than the same numbers in an `Array`. Returning records is slower natively than
building them in JavaScript.

### 5. Avoiding round trips to the runtime

Some operations are not computed in Rust. `Intl`, `toLocaleString`, `localeCompare` and the other locale-dependent ones
each ask the JavaScript runtime, so that the result is exactly Hermes's (see [js-support.md](js-support.md#intl)). Inside
a hot loop, the native code then saves nothing: the time goes to the runtime, as it would in JavaScript.

So keep the numeric work native. Return numbers, and format in JavaScript only what you show. When the text is keys or
ASCII, sort natively by code units (the plain `sort()` order).

```ts
// Before: one round trip per element or per comparison.
for (let i: i32 = 0; i < a.length; i++) n += a[i].toLocaleString('en-US').length;
b.sort((p, q) => p.localeCompare(q));

// After: code-unit order natively; the locale formatting, in JavaScript, of the few values on screen.
b.sort();
```

Measured: 1,000 elements (`frLabelsLocale`, `frLabelsFixed`, `frSortLocale`, `frSortCodes`), in ms.

| | iOS simulator | Android emulator | host |
|---|---|---|---|
| `toLocaleString` per element, JavaScript / native | 25.7 / 27.0 | 314 / 316 | 24.1 / 25.2 |
| `toFixed(2)` per element, JavaScript / native | 0.17 / 0.65 | 0.15 / 0.74 | 0.18 / 0.57 |
| sort with `localeCompare`, JavaScript / native | 9.93 / 12.0 | 48.3 / 44.3 | 8.49 / 10.6 |
| sort by code units, JavaScript / native | 0.49 / **0.16** | 0.47 / **0.25** | 0.50 / 0.15 |

Locale formatting costs 25–315 µs per call on both sides (Android goes through ICU): moving it to native code gains
nothing. Converting numbers to text with `toFixed` measured 3–5× slower natively than in Hermes: format in JavaScript.

### 6. Async exports for long work

A synchronous export blocks the JavaScript thread for as long as it runs. An `async` export runs on a worker thread and
returns a `Promise`. The JavaScript thread is free at once, and `Promise.all` over several calls runs them in parallel on
2–4 threads. Its arguments are copied first.

```ts
export async function closestPairAsync(a: Float64Array): Promise<f64> { … }
export async function closestPairPart(a: Float64Array, from: i32, to: i32): Promise<f64> { … }

const best = await closestPairAsync(values);
const parts = await Promise.all([closestPairPart(v, 0, k1), closestPairPart(v, k1, k2), …]);
```

Measured: the closest pair of 4,000 numbers (8 million pairs, `frPairsF64`, `frPairsAsync`, `frPairsAsyncPart`), in ms.

| | iOS simulator | Android emulator | host |
|---|---|---|---|
| JavaScript (the JavaScript thread blocked) | 704 | 605 | 1106 |
| native, synchronous (blocked) | 6.65 | 6.54 | 7.61 |
| native `async`: the JavaScript thread blocked | **0.02** | **0.03** | 0.02 |
| native `async`: until the `Promise` resolves | 6.67 | 6.69 | 7.35 |
| native `async`, four parts with `Promise.all` | 1.78 (3.7×) | 3.60 (1.9×) | 3.99 |

Use `async` for work that takes more than a frame (about 8–16 ms) or that would delay a gesture or an animation. For
short work, the synchronous call is simpler and as fast.

## How we measured

Every number here comes from one benchmark, run on three engines with the same file:

- **iOS simulator**: iPhone 18 Pro Max, Release build (Hermes bytecode, the native library), `MODE=boundary sh scripts/run-sim.sh`;
- **Android emulator**: Pixel 10 AVD (arm64), release build, `MODE=boundary sh scripts/run-emu.sh`;
- **host**: the macOS Hermes of React Native's cache with the real bridge, `node benchmarks/boundary/bench.ts`. Hermes
  evaluates source there (no precompiled bytecode), so JavaScript is 1.5–3× slower than in the app. Use it to iterate,
  and the devices to decide.

The exports are in [`examples/rn-bench/checks/b8boundary.xtr.ts`](../examples/rn-bench/checks/b8boundary.xtr.ts). The
JavaScript side is the same text run by the same Hermes, and the driver
([`examples/rn-bench/boundary.ts`](../examples/rn-bench/boundary.ts)) checks that both give the same result. Each case is
the median of five batches of calls (one call per batch for large inputs).

We did two runs per device. The ratios moved by less than 1.4× between runs, and none crossed 1 except at 10 elements,
where they are close to 1 anyway. `node benchmarks/boundary/table.ts <log>` prints the tables from a run's log.

The simulator and the emulator run on a Mac. On a mid-range phone the absolute times are larger; the proportions are what
matters.
