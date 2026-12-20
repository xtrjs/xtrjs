# Boundary copies: strings read only when needed, typed arrays returned without a copy (2026-12-13)

> A record of its date: it reflects the compiler at that time. "Hermes 0.5" and "0.9" are short for `260318099.0.5` (React Native 0.88) and `260318099.0.9` (0.89).

Two changes to the JSI boundary, measured before and after on the same machine, with
the same benchmark files:

- **Strings.** A `string` parameter of a synchronous export arrives natively as a reference to the JavaScript string
  (`XtrStringRef`, ABI 7). Its code units are copied from Hermes's buffer (`jsi::String::getStringData`, one callback
  with a direct pointer, no intermediate copy) the first time native code reads them; `length` uses
  `jsi::String::length`; a parameter returned unchanged goes back as the same `jsi::String`; `===` between strings of
  different lengths reads neither. A string that outlives the call (stored in a class instance, a `Map`, a field of the
  result) is copied when the call returns, still on the JavaScript thread. `async` exports copy their string parameters
  eagerly, as before (they leave the JavaScript thread).
- **Typed arrays.** A typed array returned at the top level was already zero-copy (`jsi::MutableBuffer` over the native
  allocation, its size reported with `setExternalMemoryPressure`). A typed array inside a returned record was copied
  twice (Rust into the output arena, then the bridge into a new `ArrayBuffer`) and **not reported** to the garbage
  collector, so a loop that returned records of large typed arrays grew to 2–3 GB before the collector ran. Now the
  bridge takes ownership of the native buffer (`XtrRegistry.take_output_array`, ABI 7) and wraps it like a top-level
  result, reported as external memory.

Exactness is checked by `tests/boundary.test.ts` (the real bridge in Hermes 0.5 and 0.9, also with AddressSanitizer)
and by `MODE=boundary8` of `examples/rn-bench` on the devices: every result equals the JavaScript one (strings of 0,
1,000 and 100,000+ units with lone surrogates; typed arrays of 0, 1, 7 and 1,000 elements: same constructor,
`byteOffset`, `length`, `buffer.byteLength`, and `ArrayBuffer.prototype.transfer`/`detached` where the engine has
them). The host test also counts how many strings native code read: 0 for passing through, `length`, choosing between
two strings and comparing strings of different lengths; 1 per string actually read.

Returning a typed-array parameter as is was already rejected at compile time ([TSN017](../errors/TSN017.md): "create a
new array"), so identity cannot silently break; unchanged.

## Host (Apple M-series, Hermes for macOS 260318099.0.9)

`node benchmarks/boundary-copies/bench.ts 260318099.0.9 --md`: one process per case, median of 5 batches, peak = growth of
the process's maximum RSS from just before the first call. Strings are `'abcdefghi,'.repeat(n / 10)`. "JS" is the same
file run by Hermes.

| case | size | before µs/call | after µs/call | before peak MB | after peak MB | JS µs/call |
|---|---|---|---|---|---|---|
| passed through (`pass`) | 1,000 | 1.173 | 0.301 | 4.0 | 3.4 | 0.128 |
| passed through | 100,000 | 84.4 | 0.320 | 16.0 | 0.2 | 0.129 |
| passed through | 2,200,000 | 1837.1 | 0.317 | 12.9 | 0.2 | 0.134 |
| `length` (`length`) | 1,000 | 0.353 | 0.276 | 3.5 | 3.4 | 0.112 |
| `length` | 100,000 | 7.19 | 0.295 | 1.0 | 0.2 | 0.113 |
| `length` | 2,200,000 | 261.1 | 0.286 | 8.6 | 0.2 | 0.130 |
| `toUpperCase` (`upper`) | 1,000 | 1.443 | 1.410 | 4.0 | 4.1 | 2.824 |
| `toUpperCase` | 100,000 | 110.0 | 106.7 | 16.0 | 10.6 | 316.0 |
| `toUpperCase` | 2,200,000 | 2388.9 | 2296.1 | 12.8 | 8.7 | 6961.6 |
| `split(",").length` (`chunks`) | 1,000 | 7.19 | 7.15 | 3.6 | 3.6 | 5.69 |
| `split(",").length` | 100,000 | 688.8 | 697.3 | 2.1 | 1.8 | 550.5 |
| `split(",").length` | 2,200,000 | 15206 | 15468 | 28.9 | 28.1 | 16101 |
| `split(",")` returned (`parts`) | 1,000 | 16.5 | 16.4 | 6.1 | 6.1 | 5.70 |
| `split(",")` returned | 100,000 | 1657.5 | 1654.4 | 19.2 | 19.0 | 550.5 |
| `split(",")` returned | 2,200,000 | 39695 | 40273 | 74.9 | 74.1 | 16095 |
| `Float64Array` returned (`fillF64`) | 1,000 | 0.796 | 0.741 | 12.3 | 12.4 | 37.4 |
| `Float64Array` returned | 100,000 | 23.9 | 23.9 | 24.8 | 19.4 | 3703 |
| `Float64Array` returned | 1,000,000 | 221.9 | 219.5 | 38.5 | 38.5 | 37212 |
| `{ xs: Float64Array, ks: Int32Array }` returned (`series`) | 1,000 | 4.15 | 2.95 | 82.1 | 16.7 | 54.2 |
| `{ xs, ks }` returned | 100,000 | 347.0 | 153.9 | **2068** | 31.2 | 5420 |
| `{ xs, ks }` returned | 1,000,000 | 3820.6 | 1546.2 | **3297** | 57.8 | 55270 |

Hermes 0.5 gives the same picture: passing a 2.2 M-unit string through 1829 → 0.32 µs, `length` 267 → 0.30 µs;
`series` of 100,000 elements 358 → 154 µs with a peak of 2700 → 35 MB, of 1,000,000 elements 4433 → 1502 µs with
2821 → 58 MB.

Before the change, a string that was read cost the same as passing it through plus the work; it still does (the copy
moved from the call's start to the first read). The `split` cases are dominated by creating the JavaScript array of
strings, which is unchanged.

## iOS simulator (iPhone 18 Pro Max, iOS 27.0, Release, React Native 0.88.1, Hermes 260318099.0.5)

`MODE=boundary8 sh scripts/run-sim.sh <udid>` with the memory of the app's process sampled from outside every 50 ms
(`node scripts/memory-phases.mjs sample ios …`, then `phases … --md`). Each phase runs one case in a loop; the peak is
the largest RSS during the phase minus the RSS just before it (coarse: the sampling misses short peaks, and the RSS
before a phase includes what earlier phases left for the collector).

| case | size | before µs/call | after µs/call | JS µs/call |
|---|---|---|---|---|
| passed through | 1,000 | 1.200 | 0.287 | 0.042 |
| passed through | 100,000 | 116.6 | 0.277 | 0.039 |
| passed through | 2,200,000 | 2576.5 | 0.278 | 0.039 |
| `length` | 100,000 | 39.2 | 0.275 | 0.049 |
| `length` | 2,200,000 | 684.0 | 0.274 | 0.048 |
| `toUpperCase` | 2,200,000 | 3055.6 | 2726.7 | 7545.0 |
| `split(",").length` | 2,200,000 | 19914 | 19667 | 15624 |
| `split(",")` returned | 2,200,000 | 47999 | 48748 | 16192 |
| `Float64Array` returned | 1,000,000 | 806.9 | 842.0 | 18658 |
| `{ xs, ks }` returned | 1,000 | 8.71 | 3.68 | 33.8 |
| `{ xs, ks }` returned | 100,000 | 792.3 | 345.3 | 3391 |
| `{ xs, ks }` returned | 1,000,000 | 9224 | 3249 | 33360 |

Memory: before, the `series` phase of 100,000 elements took the app from 446 MB to **2463 MB** (peak growth 1960 MB),
and the 1,000,000-element phase started at 2605 MB; after, the whole run stays between 212 and 307 MB (largest growth
in a phase: 15 MB, `series` of 1,000,000 elements). The string phases grow the app by at most 8 MB before and 3 MB after.

## Android emulator (Pixel_10, arm64, Release, React Native 0.88.1, Hermes 260318099.0.5)

`MODE=boundary8 sh scripts/run-emu.sh`, memory from `/proc/<pid>/status` (VmRSS) every 50 ms through `adb`.

| case | size | before µs/call | after µs/call | JS µs/call |
|---|---|---|---|---|
| passed through | 1,000 | 1.216 | 0.375 | 0.042 |
| passed through | 100,000 | 80.3 | 0.375 | 0.041 |
| passed through | 2,200,000 | 2577.4 | 0.373 | 0.041 |
| `length` | 100,000 | 8.03 | 0.370 | 0.047 |
| `length` | 2,200,000 | 811.8 | 0.375 | 0.046 |
| `toUpperCase` | 2,200,000 | 3266.6 | 2894.8 | 7940.4 |
| `split(",").length` | 2,200,000 | 29706 | 30326 | 13501 |
| `split(",")` returned | 2,200,000 | 67690 | 67451 | 13265 |
| `Float64Array` returned | 100,000 | 40.6 | 40.1 | 1075 |
| `{ xs, ks }` returned | 1,000 | 5.41 | 4.87 | 19.5 |
| `{ xs, ks }` returned | 100,000 | — (killed) | 177.3 | 1836 |
| `{ xs, ks }` returned | 1,000,000 | — (killed) | 3215.4 | 19439 |

Before, **the app was killed** during the `series` phase of 100,000 elements: the low-memory killer stopped it at
605 MB of RSS plus 1 GB of swap ("device is low on swap and thrashing"), 2 s into the phase. After, the whole run
completes between 163 and 207 MB (largest growth in a phase: 32 MB, `split(",")` returned of 2.2 M units; 31 MB,
`series` of 1,000,000 elements), and every case equals JavaScript (`ok=63 diff=0`).

## What still copies

- Strings created natively (`toUpperCase()`, `slice`, concatenations…): one copy into a new JavaScript string
  (`createFromUtf16`). Hermes has no JSI call that adopts an external UTF-16 buffer.
- Strings inside other values (`string[]`, record fields, `Map`/`Set` keys and values), parameters and results: copied
  as before. Only top-level `string` parameters are references, and a top-level `string` result that is one of them.
- Every string parameter of an `async` export: copied on the JavaScript thread before the call leaves it.
- A string parameter that native code reads: one copy, on first read (from Hermes's buffer into a native one). A
  zero-copy view of Hermes's buffer was rejected: the pointer `getStringData` gives is valid only inside its callback
  (the collector can move the string, and the host calls native code makes, such as `console`, allocate).
- A typed array inside a returned record is still copied once natively: encoding the record copies the field (`to_vec`)
  into a buffer of its own, which the bridge then adopts. What disappeared is the second copy, in the bridge, and the
  memory the collector did not know about.
- Typed arrays inside record parameters: copied in, as before.
