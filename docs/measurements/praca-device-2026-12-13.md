# Praça on the current XTR: exactness, speed and memory on device (2026-12-13)

> **A log of one day, in order.** The final result is in [With a length guard in `snapStops`](#with-a-length-guard-in-snapstops);
> the sections before it show the compiler as it was at each step, and claims replaced later are marked **Superseded**.

The XTR core of [Praça](https://getpraca.app) (`core/src/*.xtr.ts`: `StreetGraph` walking routes, `TripPlanner` trip search, `snapStops`,
`haversineMeters`) was rebuilt with the current compiler and measured with the app's own benchmark screens (`core-bench` and `xtr-bench`). The method is the one in `checks-device-2026-12-12.md`: Release builds, iOS
simulator iPhone 18 Pro Max, Android emulator Pixel_10 (API 37, arm64, NDK 30, `-gpu host`). Three launches per screen,
and each screen takes the median of 9 rounds. The baseline is the same app with the compiler of 2026-12-12 afternoon
(before the checked `!`).

## Found on the way: a double borrow in `this.#f[i]!.push(…)` (fixed)

Before the fix, every trip search panicked natively with `RefCell already mutably borrowed`. A checked `x[i]!` on a
collection field took the field's mutable guard for the `push` and then read the length through a second borrow. Minimal
repro:

```ts
export class Buckets {
  #lists: i32[][] = [];
  constructor(n: i32) { for (let i: i32 = 0; i < n; i++) this.#lists.push([]); }
  add(i: i32, v: i32): i32 { this.#lists[i]!.push(v); return this.#lists[i]!.length; }
}
```

The compiler was fixed; below, *borrow fix* names that compiler. Every number below comes from it, with the app source unchanged.

## Exactness

| | iOS | Android |
|---|---|---|
| Walking routes (5537 pairs + 338 stops to themselves) | 0 differences ×3 | 0 differences ×3 |
| Trip search (3132 queries, whole `planTrips`) | 0 differences ×3 | 0 differences ×3 |
| `snapStops` (146 patterns, 4970 numbers) | 0 differences ×3 | 0 differences ×3 |

## Speed (ms; median of the three launches; JavaScript is the same app's Hermes code, for scale)

| | iOS before | iOS now | Android before | Android now |
|---|---|---|---|---|
| JavaScript walking ×200 | 250 | 268 | 202 | 198 |
| Walking ×200 (`route`) | 29.5 | 28.8 | 31.6 | 28.0 |
| One short route (µs) | 6.3 | 6.3 | 6.6 | 6.2 |
| Open the street map | 15–19 | 15.5–16.2 | 15.5 | 16.0–16.7 |
| Trip search, weekday, 120 calls | 244 | 275 | 233 | 247 |
| Trip search, night | 213 | 235 | 208 | 220 |
| Trip search, Sunday (worst call) | 208 (26.2) | 235 (29.3) | 181 (19.6) | 201–240 (21.5–22.3) |
| `snapStops`, 146 patterns | 44 | 52 | 39.6 | 46.4 |
| JavaScript trip search, weekday | 2242 | 2356 | 2061 | 2097 |

> **Superseded:** the *now* columns of this table are an intermediate step; see the last table of this note.

The Mac was slower on the iOS run than on 2026-12-12: the JavaScript lines were 5–7 % higher. Allowing for that, the
change is: walking 3–12 % faster, trip search 5–8 % slower, `snapStops` 12–17 % slower.

## Where the cost comes from (host, same generated crates, real data, interleaved runs)

| | 2026-12-12 compiler | borrow fix | borrow fix, every checked `!` removed by hand |
|---|---|---|---|
| Walking ×200 | 28.5 | 25.4 | 25.2 |
| Trip search, weekday (920 queries) | 740 | 792 | 786 |
| `snapStops` ×146 (synthetic 1400-segment line) | 23.3 | 26.9 | 23.6 |

- **`snapStops`: the checked `!` accounts for all of it.** The inner loop reads `x[j]!`, `y[j]!`, `dx[j]!`, `dy[j]!` and
  `len2[j]!` for `j < m` with `const m = (x.length - 1) | 0`. The prover proves none of them. It does not see that
  `m ≤ x.length` through `(… - 1) | 0`, and the other four arrays have no relation to `m`. A guard before the loop
  (`if (dx.length < m) throw …`, or `return`) is not seen either: that is the known gap. Conditions inside the loop are
  seen (`j < m && j < dx.length`, or `if (j >= dx.length) break;`), but they are the same comparisons, so they gain
  nothing. **Superseded:** a guard before the loop is now seen (last section).
- **Trip search: not the checks.** With every checked `!` removed it stays where it is. Reading the length through the
  guard already held (instead of a second shared borrow) changes nothing measurable either. The slowdown comes from
  something else in the new output and was not isolated. The most likely cause: small helpers on the hot path
  (`#stopOf`, `#timeAt`) now return `Result` because of their `!`, and 17 property reads (`a[i].x`) gained a `TypeError`
  path.
- **Walking is faster** with the same source.

## Memory

RSS during the screens did not grow from one launch to the next. iOS: peak 625–725 MB, mostly the Hermes heap of the
JavaScript benchmarks. Android: peak 405–417 MB on `core-bench` and 359–367 MB on `xtr-bench`, final 355–411 MB, the
same in all three launches. `StreetGraph` and `TripPlanner` are opened once, so no growth was expected and none was seen.

## Trip search: the cost was the `Result` return of `#stopOf` and `#timeAt` (fixed)

Same host bench (real data, Mac M1 Pro, interleaved runs, median of 5–9 rounds). The generated Rust of the two
compilers was cut down step by step from the new output towards the old one:

| | weekday | night | Sunday |
|---|---|---|---|
| 2026-12-12 compiler | 733–761 | 561–584 | 828–866 |
| borrow fix | 773–805 | 603–618 | 893–906 |
| borrow fix without any checked `!` | 767–800 | 596–619 | 885–920 |
| … and `#stopOf`/`#timeAt` without `Result` | 763–770 | 571–585 | 833–864 |
| … only the 17 `a[i].prop` checks removed | 777–809 | 594–596 | 867–870 |
| borrow fix + `#[inline(always)]` on `#stopOf`/`#timeAt` (checks kept) | 739–777 | 560–579 | 821–834 |
| borrow fix + `#[inline]` | 778–809 | 604–605 | 898–902 |

The checks cost nothing measurable. The cost is that both helpers now return `Result<i32, TsnErr>` /
`Result<f64, TsnErr>`. Rust does not return such a `Result` in registers: the callee writes it to a stack slot through
a hidden pointer (`stp wzr, w8, [x0]` in `#stopOf`) and the caller reads it back, at every one of the ~20 call sites
that LLVM does not inline. `#[inline]` does not change LLVM's choice; `#[inline(always)]` does.

Fix in the compiler (`inlined` in `emit.ts`): a function or method whose body is a single `return` and that can throw
gets `#[inline(always)]`. Nothing observable changes (same values, same errors); the generated Praça crate differs
from the borrow fix only by those lines (`#stopOf`, `#timeAt`, `count`, `StreetGraph`'s `#shapeCount`, `#px`, `#py`,
`#factor`, `#ends`). Host, interleaved: trip search weekday 752–767 (old 759–760, borrow fix 788–826), Sunday 832–857
(old 839–856, borrow fix 879–885); walking ×200 25.4 (old 28.6–30.2, borrow fix 26.0–27.6); `snapStops` unchanged (that
one is the prover: see the next section). The host benches in `benchmarks/` and `examples/rn-bench/calc` generate the same code.

## With a length guard in `snapStops`

Praça's experiment build with one line added to `snapStops`
after `const m = (x.length - 1) | 0`:

```ts
if (y.length < m || dx.length < m || dy.length < m || len2.length < m) throw new RangeError('…');
```

The guard never fires: `lineToPlace` builds `x`, `y`, `along` with one entry per point and `dx`, `dy`, `len2` with one
per segment (`n - 1 = m`), and the app's other callers (the bench's one-segment line) do the same. With it, the prover
proves the five reads of the inner loop (`x[j]!`, `y[j]!`, `dx[j]!`, `dy[j]!`, `len2[j]!`): they come out as plain
`x[j as usize]`, with no `Err` path. The checks left are outside the loop (`stops[k]!`, `segment[k]!`, `back[…]!`,
`along[s]!`, and the reads in `tOnSegment`). Praça's core Vitest 609/609, app Jest 3045/3045.

Same method as above (Release, three launches, median of 9 rounds, the app's own equality check). Exactness: 0
differences in all three launches on both platforms (walking 5537 + 338 pairs, trip search 3132 queries, `snapStops`
146 patterns / 4970 numbers).

| ms (median of three launches) | iOS borrow fix | iOS now | Android borrow fix | Android now |
|---|---|---|---|---|
| JavaScript walking ×200 (for scale) | 268 | 265 | 198 | 191 |
| Walking ×200 (`route`) | 28.8 | 28.4 | 28.0 | 26.6 |
| One short route (µs) | 6.3 | 6.1 | 6.2 | 6.1 |
| Open the street map | 15.5–16.2 | 15.2–15.5 | 15.9–16.7 | 15.6–16.2 |
| Trip search, weekday, 120 calls | 275 | 266 | 247 | 225 |
| Trip search, night | 235 | 227 | 220 | 203 |
| Trip search, Sunday (worst call) | 235 (29.3) | 222 (26.4) | 202 (21.8) | 178 (18.7) |
| `snapStops`, 146 patterns | 52.2 | 45.2 | 46.4 | 39.7 |
| JavaScript trip search, weekday (for scale) | 2356 | 2345 | 2097 | 2043 |

- **`snapStops`: −13 % on iOS, −14 % on Android**, back to the 2026-12-12 times (44 and 39.6). Host, same Mac, the 146
  real patterns dumped from the app's timetable, crates compiled from the source without and with the guard, five
  interleaved runs of 9 rounds: 42.1–42.5 → 36.5–37.2 ms, same bits as JavaScript in every pattern.
- **Trip search: −3 to −6 % on iOS, −8 to −12 % on Android**, from the `#[inline(always)]` above (the app source
  is the same). Android is now at or below the 2026-12-12 times (233 / 208 / 181); iOS is 6–9 % above them, but the
  JavaScript lines show the Mac is ~5 % slower than on 2026-12-12.
- Walking and opening the map: unchanged within noise.

Memory: iOS peak 724–736 MB (mostly the Hermes heap of the JavaScript benchmarks, as before), Android peak 406–417 MB on
`core-bench` and 363–365 MB on `xtr-bench`, final 355–411 MB. No growth from one launch to the next, same as with the borrow fix.
