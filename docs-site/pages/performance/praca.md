# Case study: Praça

Here you see what happened when a real app moved its core to XTR: how much faster it got, and what the port found.

[Praça](https://getpraca.app) is the city app of Covilhã, Portugal, starting with its buses: arrival times at your stop, buses moving live on a map, journey planning and timetables that work offline, on iPhone and Android, with no account and no ads. It is built with React Native (Expo SDK 58, a pnpm monorepo).

The app's core does four things: walking routes over a street graph (`StreetGraph`), trip search over a timetable (`TripPlanner`), placing stops on a line (`snapStops`) and distances. It first existed as **hand-written Rust** exposed through UniFFI (a tool that generates the bindings).

Then it was ported to XTR in an experimental branch: four `*.xtr.ts` files in a workspace package, which also run as JavaScript in its Vitest and Jest suites. The version in the stores does not use XTR.

## On screen

![88-second video. Heavy logic is slow in React Native and the usual fix is writing a native module in Swift and Kotlin; with XTR you keep writing TypeScript in *.xtr.ts files, which run as JavaScript in Debug and as native Rust in Release. 100 runs of one trip search in Praça take 3.04 s in JavaScript and 0.29 s with XTR. Sorting and filtering 100,000 items is 14 to 30 times faster (Hermes on a Mac), and async exports run off the JavaScript thread. Then the four steps to add it to an app.](../../../docs/video/xtr-intro.gif)

[MP4](../../../docs/video/xtr-intro.mp4). Measured on 2026-12-14 on the iOS simulator, Release build, one launch per engine and take, the median of 3 takes. The search goes from Praça do Município (the Pelourinho) to the Hospital and returns the same buses on both sides. JavaScript is Praça's own TypeScript in Hermes, not the hand-written Rust core.

| | JavaScript | XTR |
|---|---|---|
| The same search 100 times (timed by the app, with the counter drawn in between) | 3.04 s | 0.29 s |
| The first search alone (`planTripsInApp`) | 30 ms | 6 ms |
| From the tap to the results on screen, one search | 0.52 s | 0.47 s |

A single search like this one is too short to see: the difference shows when there is a lot of work. The heaviest search found, on a Sunday and with no bus that serves it, takes 297 ms against 23 ms (median of 5).

The sorting and filtering figures in the video do not come from Praça. They were measured on 2026-12-14 on an Apple Mac, the same source in the Hermes of React Native and compiled natively, best of 5, with the data built on each side (no crossing): sorting 100,000 numbers 124 ms against 9.1 ms, 100,000 records by two fields 183 ms against 6.6 ms (the copy of the records included), filtering 100,000 records into a list of ids 8.1 ms against 0.27 ms. The thread figures are from [async exports](../../../docs/boundary.md#6-async-exports-for-long-work).

## Before: no state across calls

The first port had only exported functions. Every call re-sent and re-walked its data: 28 parameters per walking-path call, timetables re-scanned on every trip search, the graph indexed in JavaScript. It measured **15–35 % slower than the hand-written Rust core** (an early measurement; no note of it is in the repository).

That cost is what led to [exported classes](../examples/stateful-class.md). `StreetGraph` and `TripPlanner` now receive their data once (as `Float64Array`s) and keep it natively. Each walk or search passes only a few numbers. In that migration the stateless version measured 273 ms against 244 ms with the exported classes ([boundary guide](../../../docs/boundary.md#1-state-in-an-exported-class)).

## Now: against JavaScript, on the simulator and the emulator

Release builds, the app's own benchmark screens, three launches, the median of 9 rounds each ([measurements](../../../docs/measurements/praca-device-2026-12-13.md#with-a-length-guard-in-snapstops)). JavaScript is the same app's Hermes code.

![Bar chart of Praça's core in milliseconds. Walking ×200: 265 ms in JavaScript against 28.4 ms native on the iOS simulator, 191 against 26.6 on the Android emulator. Trip search, weekday, 120 calls: 2,345 against 266 ms on the iOS simulator, 2,043 against 225 on the Android emulator.](../../../docs/charts/praca.svg)

| ms unless marked | iOS simulator | Android emulator |
|---|---|---|
| Walking ×200, JavaScript | 265 | 191 |
| Walking ×200, native (`route`) | **28.4** | **26.6** |
| One short route, native | 6.1 µs | 6.1 µs |
| Open the street map (build the class) | 15.2–15.5 | 15.6–16.2 |
| Trip search, weekday, 120 calls, JavaScript | 2,345 | 2,043 |
| Trip search, weekday, 120 calls, native | **266** | **225** |
| Trip search, Sunday: 120 calls (worst call) | 222 (26.4) | 178 (18.7) |
| `snapStops`, 146 patterns | 45.2 | 39.7 |

About **9×** faster than JavaScript on trip search and **7–9×** on walking.

**Exactness:** 0 differences in all three launches on both platforms: 5,537 walking pairs plus 338 stops to themselves, 3,132 trip-search queries, and 146 `snapStops` patterns (4,970 numbers).

**Memory:** no growth from one launch to the next; Android peak 406–417 MB on the core benchmark screen, iOS peak 724–736 MB, mostly the Hermes heap of the JavaScript benchmarks.

## Against hand-written Rust

- **Praça's core, before exported classes:** 15–35 % slower than the hand-written UniFFI core (above). An early note put the hand-written core at 9–20× faster than Hermes in that app (not from a measurement note).
- **Praça's core, now:** 7–9× faster than the app's JavaScript (above). A direct comparison of the current XTR core with the hand-written one has **not been re-measured**.
- **Two kernels, an early compiler version** (host, 2026-12-11, `number[]` inputs; not re-measured since, and not from a measurement note): `ema` 5.4 ms with XTR against 3.0 ms hand-written and 24 ms in Hermes; `rsi` 7.7 ms against 6.2 ms and 116 ms. The gap came from the generated code (`push` without reserved capacity, a bounds check on every index); proven indices and typed arrays have removed most of those checks since, but these two were not measured again.

## What the port found

Real code found real gaps, each fixed in the compiler and kept as a test:

- **What most often stopped the code from compiling** was then added to the language: `number` without choosing `i32`/`f64`, spread, rest and enums, closures, unions, and JSON with a type.
- **`x[i]!` from `noUncheckedIndexedAccess`**: Praça's four files had 29 TSN135 errors; after the [decision on `!`](../decisions/index.md#a-failed--throws-option-c) they compile unchanged.
- **A double borrow** in `this.#f[i]!.push(…)` panicked on every trip search natively; fixed.
- **A 5–8 % slowdown in trip search** traced to small helpers returning `Result` through memory; fixed with `#[inline(always)]` on single-`return` functions that can throw ([measurements](../../../docs/measurements/praca-device-2026-12-13.md#trip-search-the-cost-was-the-result-return-of-stopof-and-timeat-fixed)).
- **`snapStops` 12–17 % slower** because the index prover did not see a length relation; one guard line before the loop (`if (y.length < m || …) throw …`) let it prove every read in the inner loop: −13 % on iOS, −14 % on Android.
