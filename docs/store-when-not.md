# When not to use a store

A store of `xtrjs/store` keeps state, and the logic that changes it, in native code. That pays off when the logic does a
lot of work per change. It costs more than plain JavaScript when it does little.

This page helps you choose. Read it before the [store reference](store.md). It starts with a short answer, then shows
where a store wins, where it ties or loses, and what it costs to adopt. If you have never used a store, see
[Stores](stores.md).

About the numbers:

- Each one was measured on the device it names, and every time is a median.
- Most come from the final code.
- A few cases, marked **prototype**, were measured only on an early prototype that is not in the repository: a plain
  exported class with a hand-written JavaScript wrapper, before `Store` and `Table` existed (2026-12-14 and 15).
- Where nothing was measured, the page says so.

## In short

Find the row that looks like your state.

| your state | choose |
|---|---|
| A few values: settings, a form, a counter, the state of a screen | React state or Zustand |
| A list of fewer than 10,000 items | Zustand or React state. Nothing was measured below 10,000 items, so nothing here says a store helps there |
| Rows that JavaScript mostly reads to show, and that change rarely | a JavaScript store: the rows are already in JavaScript |
| Many items (measured with 100,000) that change many times a second (prices, positions), shown as a top n, a sorted list or a page | a store with a table |
| A large state (measured with 100,000 rows) that must be saved and be on screen at the first render | a store with `persist` |
| Data that must never lose its last change when the app is killed | MMKV or another store that writes on every change |

## Where it clearly wins

A large list that changes many times a second is where a store does best. It also saves and loads large state faster.

The test: final code, Release builds, 100,000 rows, a tick of 1,000 new prices 60 times a second, React rendering a
top 20 and a list.

Zustand keeps the rows as an immutable array and makes a new one on every tick (`items.map`), the common way to
keep a list in Zustand.

**Tick → commit** is the time from a price tick until React commits the update. It counts the ticks that change
what the screen shows. The run of [Cost of tables](store.md#cost-of-tables): 2026-12-17, medians of 3 runs (measured
before the `Table` hashers were [seeded](../benchmarks/hash/README.md), like the other numbers on this page).

| | iPhone 16: Zustand | store | moto g8 plus: Zustand | store |
|---|---|---|---|---|
| ticks applied per second (of 60) | 59.9 | 60.1 | 9.4 | 59.7 |
| tick → commit, median | 13.9 ms | 6.91 ms | 106 ms | 13.9 ms |
| JS time of the tick | 5.92 ms | 2.62 ms | 37.9 ms | 3.68 ms |
| the same with 50 row components: ticks per second | 59.9 | 60.0 | 10.0 | 56.9 |
| the same: tick → commit, median | 12.6 ms | 4.83 ms | 99.3 ms | 9.35 ms |

On the moto, Zustand falls behind at 9 to 10 ticks a second, and the screen lags by about 100 ms.

Saving and loading, final code, the same 100,000 rows (4 fields), against the rows as JSON in MMKV with Zustand
([Saving](store.md#saving), 2026-12-17):

| | iPhone 16: JSON + MMKV | store | moto g8 plus: JSON + MMKV | store |
|---|---|---|---|---|
| a save: time on the JavaScript thread | 61 ms | 0.83 ms | 318 ms | 5.7 ms |
| cold load at start | 29.8 ms | 6.5 ms | 184 ms | 61.5 ms |
| memory of the process 3 s after the load | 44.6 MB | 41.6 MB | 191 MB | 162 MB |
| file size | 6,523 KB | 3,481 KB | 6,523 KB | 3,481 KB |

Sorting 100,000 rows by price took 8.38 ms on the iPhone 16 and 49.2 ms on the moto g8 plus with a table. The same
sort in JavaScript was measured only on the **prototype**: 88 ms and 737 ms for an array of objects changed in place,
against 9.8 ms and 56 ms for the prototype's native class.

## Where it ties or loses

Here a store gains nothing, or is slower than plain JavaScript.

- **Small state.** Each action and each read is a call into native code.
  - An almost empty native call already costs more than the same call in Hermes: 0.121 µs against 0.017 µs on the
    iPhone 16, 0.833 µs against 0.078 µs on the moto g8 plus ([device round](measurements/devices-2026-12-13.md)).
  - On an Apple M1 Pro, `extends Store` adds 0.17 µs to an action without subscribers ([Cost](store.md#cost)).
  - The final store was not measured against a JavaScript store for a few fields. The **prototype** was: a counter,
    increment and read, took 0.49 µs against 0.48 µs with Zustand on the iPhone 16 (a tie) and 3.61 µs against 2.72 µs
    on the moto g8 plus, and about twice as long as a plain JavaScript object changed in place (0.33 against 0.18 µs
    on the iPhone, 2.15 against 1.11 µs on the moto).
- **One change at a time, against a JavaScript store that changes in place.** The final table changes one price in
  0.47 µs on the iPhone 16 and 2.97 µs on the moto g8 plus, without subscribers. The JavaScript side was measured only
  on the **prototype**: 0.76 µs native against 0.90 µs in JavaScript on the iPhone, 4.27 against 4.04 µs on the moto:
  a tie. The large gap with Zustand (3.09 ms on the iPhone for one price among 100,000, **prototype**) is the copy of an
  immutable array, not Rust: a JavaScript store that does not copy closes it.
- **Reading rows into JavaScript.** Every row a selector returns is built for JavaScript when it crosses. A page of 50
  rows read outside a subscription took 15 µs on an Apple M1 Pro ([Cost of tables](store.md#cost-of-tables)). The
  **prototype** read a page of 50 in 15 µs on the iPhone 16 and 125 µs on the moto g8 plus, against 0.74 µs and 4.5 µs
  for rows that already live in JavaScript: 20 to 30 times slower. Inside a subscription, unchanged rows keep their
  objects, and reading the same page again took 0.82 µs on the iPhone and 6.4 µs on the moto (final code). Reading every
  row of a large table into JavaScript was not measured: return what the screen shows.
- **Many rows each with its own subscription.** A table is one field for change tracking, so 50 row components run 50
  selectors after every write. On the moto g8 plus that screen applied 56.9 ticks per second, against 59.6 for the same
  store written by hand without `Table` ([Cost of tables](store.md#cost-of-tables)). Prefer one subscription per list.
- **Not losing a change.** `persist` saves 1 s after the last change and at most 5 s after the first, so a kill can lose
  up to 5 s of changes ([What is saved, and when](store.md#what-is-saved-and-when)).

For choices inside a store (plain fields or a table), see
[When a table is the wrong tool](store.md#when-a-table-is-the-wrong-tool).

## What it costs to adopt

Before you add a store, count these costs.

- **A typed subset of TypeScript.** The store's file is a `*.xtr.ts` file: `i32` and `f64`, no `any`, the rules of
  [the language](language.md) and those of stores ([Declaring a store](store.md#declaring-a-store)). A table's rows are
  flat records for now ([Row types](store.md#row-types)).
- **Rust in the build.** Release builds compile the store with cargo: Rust, its iOS targets and cargo-ndk for Android
  ([Requirements](getting-started.md#requirements)). Debug builds and Jest need no Rust; there the store runs as
  JavaScript. EAS Build needs Rust on the build machine and has not been tested.
- **Native code ships with the app.** A JavaScript-only update (Expo Updates, CodePush) that changes a `*.xtr.ts` file
  runs that file as JavaScript until the next build reaches the app stores
  ([Debug and Release](store.md#debug-and-release)). As JavaScript a store is slower than one written for JavaScript:
  on the **prototype**, in an iOS simulator (iPhone 18 Pro Max), a tick of 100,000 rows took 34.1 ms for the native
  class run as JavaScript, 9.8 ms for a JavaScript store and 0.29 ms natively.
- **Bundle size.** `xtrjs/store` is 12,886 bytes minified (4.5 KB gzipped), and `xtrjs/store/persist` adds 49,742
  bytes of its own files (terser, compressed and mangled, file by file, 2026-12-17; not Metro's own build).
  `xtrjs/react` was not measured on its own.
- **Binary size.** All `*.xtr.ts` files of an app compile into one native library. For an app with one exported
  function, stripped: 608,688 bytes on iOS arm64 and 718,696 bytes for `libxtr.so` on Android arm64-v8a (2026-12-17).
  Of that, the store's bridge and the files of persisted stores are about 68 KB on iOS and 116 KB on Android, in every
  app that installs xtrjs, with a store or without one. The stripped binary of the benchmark app, 35 files and about
  6,000 lines, is 3.9 MB on iOS ([App size](../docs-site/pages/performance/app-size.md)). What a store with a table
  adds to the app's own library was not measured.
- **Memory.** 3 s after a cold load of 100,000 rows, before anything reads them, the process used 41.6 MB on the
  iPhone 16 against 44.6 MB with JSON, MMKV and Zustand, and 162 MB against 191 MB on the moto g8 plus (2026-12-17,
  [the final run](measurements/store-phones-2026-12-17.md#final-run)). Reading every row into
  JavaScript costs memory of its own, on either side.
- **React 19** for `useStore` ([`useStore`](store.md#usestore)).
