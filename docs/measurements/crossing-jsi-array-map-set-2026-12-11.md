# Cost of crossing JSI with Array / Map / Set / objects (Hermes, RN 0.89)

Date: 2026-12-11. Measuring app: a throwaway React Native app outside the repository (C++ module `jsibench`, `jsibench/cpp/JsiBenchModule.cpp`; cases in `App.tsx`).

## How it was measured

- 28 cases × N = 1e3, 1e4, 1e5, 1e6 numbers (or `{x,y}` points, or Map/Set entries). Per case and N: 2 warm-ups + 9 repetitions; the table gives the **median** and `ns/elem = ms·1e6/N`. GCs = Hermes collections during the 9 repetitions (`HermesInternal.getInstrumentedStats().js_numGCs`).
- **Release** build, Hermes (Static Hermes 260318099.0.9, bytecode 99, no JIT, concurrent Hades GC).
- **iOS**: iPhone 18 Pro Max simulator, iOS 27.0 (native arm64 on the Mac).
- **Android**: AVD emulator Pixel_10, Android API 37, arm64-v8a, 4 cores, 2 GB.
- Each row of the raw logs is a `BENCH_ROW {json}` line.

**Caveats**: the simulator and the emulator run on the Mac (Apple Silicon), not on phones. Absolute values on a mid-range Android phone will be 2-4× higher; what matters is the **ratios** between strategies. The Mac was under heavy memory pressure (≈9.6 GB of swap); the first emulator hung (software rendering) and was restarted with `-gpu host`. iOS was run twice: the medians agree within ±5 %, except `hostobject_index` at N=1e6 (221 vs 306 ns/elem), which depends on the GC.

## iOS results (ms and, in parentheses, ns/elem)

| grp | case | N=1000 ms (ns/el) | N=10000 ms (ns/el) | N=100000 ms (ns/el) | N=1e+06 ms (ns/el) | GCs N=1e6 (9 reps) |
|---|---|---|---|---|---|---|
| 1 | `f64_zero_copy` | 0.001 (1.3) | 0.010 (1.0) | 0.100 (1.0) | 0.990 (1.0) | 0 |
| 1* | `f64_heavy_native` | 0.007 (7.0) | 0.060 (6.0) | 0.579 (5.8) | 6.696 (6.7) | 0 |
| 2 | `array_copy_in` | 0.015 (14.8) | 0.152 (15.2) | 1.493 (14.9) | 15.125 (15.1) | 0 |
| 3 | `array_copy_out` | 0.036 (36.0) | 0.360 (36.0) | 3.571 (35.7) | 38.169 (38.2) | 0 |
| 3b | `f64_out_zero_copy` | 0.002 (2.1) | 0.009 (0.9) | 0.085 (0.8) | 1.526 (1.5) | 0 |
| 4a | `f64_from_then_native` | 0.120 (120.5) | 1.272 (127.2) | 11.838 (118.4) | 118.681 (118.7) | 190 |
| 4b | `f64_new_then_native` | 0.121 (121.3) | 1.144 (114.4) | 11.786 (117.9) | 118.689 (118.7) | 190 |
| 4c | `f64_loop_then_native` | 0.022 (21.9) | 0.209 (20.9) | 2.112 (21.1) | 20.913 (20.9) | 9 |
| 5a | `points_getprop` | 0.121 (121.3) | 1.111 (111.0) | 10.954 (109.5) | 116.690 (116.7) | 0 |
| 5b | `points_cached_propname` | 0.053 (53.5) | 0.491 (49.1) | 4.906 (49.1) | 53.285 (53.3) | 0 |
| 5c | `points_js_pack_f64` | 0.043 (43.5) | 0.439 (43.9) | 4.234 (42.3) | 44.865 (44.9) | 9 |
| 6a | `map_foreach_hostfn` | 0.057 (57.3) | 0.552 (55.2) | 5.373 (53.7) | 57.764 (57.8) | 0 |
| 6b | `map_array_from_entries` | 0.176 (175.7) | 1.971 (197.1) | 21.322 (213.2) | 238.061 (238.1) | 439 |
| 6c | `map_js_pack_2f64` | 0.201 (200.8) | 1.927 (192.7) | 19.678 (196.8) | 218.502 (218.5) | 432 |
| 6d | `set_foreach_hostfn` | 0.058 (58.3) | 0.556 (55.6) | 5.368 (53.7) | 57.352 (57.4) | 0 |
| 6e | `set_array_from` | 0.116 (116.4) | 1.139 (113.9) | 11.578 (115.8) | 127.516 (127.5) | 190 |
| 6f | `set_f64_from` | 0.108 (108.5) | 0.981 (98.1) | 9.922 (99.2) | 111.379 (111.4) | 190 |
| 7 | `lazy_view` | 0.014 (14.0) | 0.127 (12.7) | 1.266 (12.7) | 13.357 (13.4) | 0 |
| 8a | `hostobject_index` | 0.150 (150.4) | 1.363 (136.3) | 13.827 (138.3) | 306.383 (306.4) | 105 |
| 8b | `hostobject_get_fn` | 0.035 (35.4) | 0.338 (33.8) | 3.210 (32.1) | 33.698 (33.7) | 0 |
| 8c | `hostfn_noop_calls` | 0.034 (34.4) | 0.330 (33.0) | 3.265 (32.7) | 33.639 (33.6) | 0 |
| 9a | `js_sum_array` | 0.013 (13.2) | 0.126 (12.6) | 1.224 (12.2) | 12.739 (12.7) | 0 |
| 9b | `js_sum_f64` | 0.037 (37.1) | 0.352 (35.2) | 3.400 (34.0) | 36.162 (36.2) | 0 |
| 9c | `js_heavy_array` | 0.091 (91.5) | 0.864 (86.4) | 8.538 (85.4) | 90.793 (90.8) | 0 |
| 9d | `js_points` | 0.021 (20.5) | 0.198 (19.8) | 1.917 (19.2) | 20.339 (20.3) | 0 |
| 9e | `js_map_foreach` | 0.038 (37.8) | 0.376 (37.6) | 3.681 (36.8) | 38.354 (38.4) | 0 |
| 9f | `js_map_forof` | 0.172 (172.1) | 1.679 (167.9) | 16.050 (160.5) | 182.373 (182.4) | 420 |
| 9g | `js_set_forof` | 0.091 (90.9) | 0.904 (90.4) | 8.941 (89.4) | 95.189 (95.2) | 175 |

## Android results (ms and, in parentheses, ns/elem)

| grp | case | N=1000 ms (ns/el) | N=10000 ms (ns/el) | N=100000 ms (ns/el) | N=1e+06 ms (ns/el) | GCs N=1e6 (9 reps) |
|---|---|---|---|---|---|---|
| 1 | `f64_zero_copy` | 0.002 (1.6) | 0.011 (1.1) | 0.100 (1.0) | 1.032 (1.0) | 0 |
| 1* | `f64_heavy_native` | 0.009 (9.5) | 0.089 (8.9) | 0.891 (8.9) | 10.116 (10.1) | 0 |
| 2 | `array_copy_in` | 0.015 (15.1) | 0.232 (23.2) | 1.468 (14.7) | 16.544 (16.5) | 0 |
| 3 | `array_copy_out` | 0.030 (29.6) | 0.294 (29.4) | 2.984 (29.8) | 50.217 (50.2) | 47 |
| 3b | `f64_out_zero_copy` | 0.002 (1.6) | 0.027 (2.7) | 0.300 (3.0) | 3.122 (3.1) | 0 |
| 4a | `f64_from_then_native` | 0.118 (117.7) | 1.364 (136.4) | 11.841 (118.4) | 137.126 (137.1) | 164 |
| 4b | `f64_new_then_native` | 0.114 (113.9) | 1.097 (109.7) | 11.710 (117.1) | 134.708 (134.7) | 164 |
| 4c | `f64_loop_then_native` | 0.014 (13.7) | 0.121 (12.1) | 1.284 (12.8) | 13.538 (13.5) | 9 |
| 5a | `points_getprop` | 0.205 (205.3) | 2.073 (207.3) | 20.711 (207.1) | 209.111 (209.1) | 0 |
| 5b | `points_cached_propname` | 0.090 (90.4) | 0.881 (88.1) | 9.470 (94.7) | 96.655 (96.7) | 0 |
| 5c | `points_js_pack_f64` | 0.031 (31.2) | 0.325 (32.5) | 3.127 (31.3) | 27.279 (27.3) | 10 |
| 6a | `map_foreach_hostfn` | 0.100 (100.2) | 0.994 (99.4) | 11.454 (114.5) | 112.414 (112.4) | 0 |
| 6b | `map_array_from_entries` | 0.236 (235.9) | 1.988 (198.8) | 25.854 (258.5) | 285.461 (285.5) | 293 |
| 6c | `map_js_pack_2f64` | 0.155 (155.3) | 1.502 (150.2) | 16.219 (162.2) | 175.282 (175.3) | 271 |
| 6d | `set_foreach_hostfn` | 0.102 (102.1) | 1.000 (100.0) | 10.329 (103.3) | 102.651 (102.7) | 0 |
| 6e | `set_array_from` | 0.120 (119.8) | 1.145 (114.5) | 11.409 (114.1) | 139.655 (139.7) | 181 |
| 6f | `set_f64_from` | 0.100 (100.0) | 0.931 (93.1) | 10.530 (105.3) | 124.905 (124.9) | 163 |
| 7 | `lazy_view` | 0.014 (14.2) | 0.135 (13.5) | 1.527 (15.3) | 14.884 (14.9) | 0 |
| 8a | `hostobject_index` | 0.194 (193.6) | 1.730 (173.1) | 20.523 (205.2) | 328.207 (328.2) | 105 |
| 8b | `hostobject_get_fn` | 0.048 (48.0) | 0.465 (46.5) | 4.629 (46.3) | 49.159 (49.2) | 0 |
| 8c | `hostfn_noop_calls` | 0.112 (111.5) | 0.487 (48.7) | 4.767 (47.7) | 48.348 (48.4) | 0 |
| 9a | `js_sum_array` | 0.007 (6.7) | 0.066 (6.6) | 0.650 (6.5) | 7.101 (7.1) | 0 |
| 9b | `js_sum_f64` | 0.077 (76.9) | 0.327 (32.7) | 3.355 (33.5) | 33.925 (33.9) | 0 |
| 9c | `js_heavy_array` | 0.075 (75.3) | 0.792 (79.2) | 8.355 (83.5) | 87.667 (87.7) | 0 |
| 9d | `js_points` | 0.014 (14.1) | 0.137 (13.7) | 1.406 (14.1) | 15.850 (15.8) | 0 |
| 9e | `js_map_foreach` | 0.026 (25.6) | 0.254 (25.4) | 2.687 (26.9) | 28.256 (28.3) | 0 |
| 9f | `js_map_forof` | 0.274 (273.9) | 1.371 (137.1) | 14.247 (142.5) | 156.724 (156.7) | 258 |
| 9g | `js_set_forof` | 0.078 (77.7) | 0.750 (75.0) | 7.754 (77.5) | 87.132 (87.1) | 118 |

## Summary by strategy (ns/elem at N=1e6, iOS / Android)

| Strategy | iOS | Android | GCs | Comment |
|---|---|---|---|---|
| Float64Array without copy (native read, sum) | 1.0 | 1.0 | 0 | Memory reads only; the crossing costs a fixed ~1-2 µs per call |
| Native → Float64Array over native memory | 1.5 | 3.1 | 0 | Output without copy |
| Array<number> → `Vec<f64>` (getValueAtIndex) | 15 | 16.5 | 0 | **Real cost of copying an Array** |
| Lazy view (native reads arr[i] on demand) | 13 | 15 | 0 | Same as copying: the expensive part is `getValueAtIndex` |
| Native → Array<number> (setValueAtIndex) | 38 | 50 | 0 / 47 | Output 2-3× more expensive than input |
| JS loop `f[i]=arr[i]` + Float64Array | 21 | 13.5 | 9 | Comparable to copying natively |
| `Float64Array.from(arr)` / `new Float64Array(arr)` | 119 | 135 | 164-190 | **8× worse** than copying natively; triggers the GC |
| `{x,y}[]` with `getProperty("x")` (string) | 117 | 209 | 0 | Creates a PropNameID per access |
| `{x,y}[]` with a cached PropNameID | 53 | 97 | 0 | 2.2× better |
| `{x,y}[]` packed in JS into a Float64Array | 45 | 27 | 9-10 | Best on Android, similar on iOS |
| Map → `forEach` with a native callback | 58 | 112 | 0 | Best for Map |
| Map → `Array.from(map)` (pairs) | 238 | 285 | 290-440 | Discard |
| Map → 2 Float64Arrays in JS with `for…of` | 219 | 175 | 270-430 | Discard (the Map iterator is slow in Hermes) |
| Set → `forEach` with a native callback | 57 | 103 | 0 | Best for Set |
| Set → `Array.from(set)` + copy | 128 | 140 | 180-190 | Discard |
| Set → `Float64Array.from(set)` | 111 | 125 | 160-190 | Discard |
| HostObject, JS reads `h[i]` | 306 | 328 | 105 | Discard: each index is a text PropNameID + GC |
| HostObject, JS calls `g(i)` | 34 | 49 | 0 | = cost of an empty native call |
| Empty native function call | 34 | 48 | 0 | Fixed cost per JS→C++ call |
| Heavy sin·cos+sqrt computation, native | 6.7 | 10 | 0 | |
| The same computation in JS (Array) | 91 | 88 | 0 | |
| JS: sum of Array<number> | 12.7 | 7.1 | 0 | |
| JS: sum of Float64Array | 36 | 34 | 0 | Hermes without JIT reads typed arrays 3-5× slower than Array |
| JS: sum of `{x,y}[]` | 20 | 16 | 0 | |
| JS: `map.forEach` / `for…of map` | 38 / 182 | 28 / 157 | 0 / 260-420 | `for…of` over Map/Set allocates per iteration |
| JS: `for…of set` | 95 | 87 | 120-175 | |

## Conclusions

1. **Per-element cost of each crossing.** The crossing itself (the call) is fixed and cheap: ~34 ns (iOS) / ~48 ns (Android) per call; with a Float64Array the proportional part is ~1 ns/elem (memory reads). Copying an `Array<number>` to native costs **~15 ns/elem** on both platforms; returning an `Array<number>` costs **~30-50 ns/elem** (2-3× the input); returning a Float64Array over native memory, 1.5-3 ns/elem. `{x,y}` objects: 53-97 ns/elem with a cached PropNameID. Map/Set: 55-110 ns/elem with `forEach` + a native callback (one native call per entry).

2. **When the copy is negligible.** Compared with the computation: sin·cos+sqrt costs 7-10 ns/elem natively and ~90 in JS. With an Array copy (15 ns) the native total is ~22-27 ns/elem against ~90 in JS: **3.5-4× faster even with the copy**. For trivial work (a sum), on the other hand, JS takes 7-13 ns/elem and native with the copy 15-17: **moving to native loses**. Rule of thumb: the copy is negligible (<10 %) when the per-element work in JS exceeds ~150 ns; the break-even point is ~15-20 ns/elem of JS work for Array<number>, and ~60-110 ns for Map/Set and arrays of objects. Trivial O(n) functions over collections are not worth moving to Rust.

3. **Cheapest strategy per type.**
   - **Array<number> (input)**: copy natively with `getValueAtIndex` into a `Vec<f64>` (15 ns). Do not convert in JS with `Float64Array.from`/`new Float64Array(arr)` (119-135 ns, lots of GC). A JS loop into a Float64Array (13-21 ns) ties, it does not win. If the user already has a Float64Array, the no-copy path (1 ns) is still the best.
   - **Array<number> (output)**: `setValueAtIndex` (30-50 ns, and on Android at N=1e6 it causes 47 GCs). If the TS type allows it, return a Float64Array over native memory (1.5-3 ns).
   - **Arrays of objects**: PropNameIDs cached per field (2.2× against `getProperty("x")`), mandatory. For number-only structs, packing in JS into an interleaved Float64Array is even better on Android (27 vs 97 ns) and similar on iOS (45 vs 53).
   - **Map<number, number>**: `map.forEach` with a native callback (58 / 112 ns, 0 GC). `Array.from(map)` and `for…of` are 2-4× worse and trigger hundreds of GCs.
   - **Set<number>**: `set.forEach` with a native callback (57 / 103 ns, 0 GC). `Array.from` / `Float64Array.from` over the Set are worse and create garbage.
   - Not measured and promising: packing the Map/Set in JS with `forEach` (not `for…of`) into a Float64Array; `map.forEach` in plain JS costs 28-38 ns/elem, so it could drop to ~40-60 ns and beat the native callback on Android.

4. **Are HostObject and the lazy view viable?**
   - **Lazy view**: costs the same per element as copying (13-15 ns), so it saves nothing if everything is read; it only pays off if Rust reads a few positions of a huge array. It also ties the view to `jsi::Runtime` (JS thread only, lifetime limited to the call). Not as a general mechanism.
   - **HostObject with `h[i]`**: 300+ ns/elem and ~100 GCs (each index arrives as a text PropNameID that has to be parsed). **Not viable** for exposing collections. With a `get(i)` method it costs as much as an empty call (34-49 ns): useful only for opaque handles with few calls, not for iterating.

5. **GC effects.** Everything copied on the native side (`getValueAtIndex`, native callbacks, PropNameID) creates no GCs. The strategies that create intermediate JS objects do: `Float64Array.from`/`new Float64Array(arr)` (~18-21 GCs per repetition at N=1e6), `Array.from(map)` and `for…of` over a Map (~30-50 per repetition), HostObject with indices (~12) and output with `setValueAtIndex` on Android (~5). Those GCs explain a good part of their cost and, in a real app, turn into pauses outside the measurement. The heap after preparing the N=1e6 data was 148 MB (iOS) / 184 MB (Android).

6. Extra observation: Hermes without JIT reads a Float64Array from JS 3-5× slower than an Array (34-36 vs 7-13 ns/elem). Returning a Float64Array to JS is very cheap, but if the JS code then walks it element by element it loses part of the advantage.

## Recommendation for XTR (Array/Map/Set at the JSI boundary)

1. **`number[]` input**: generate a copy in C++ with `getValueAtIndex` into a `Vec<f64>`/contiguous buffer before calling Rust. Never convert in the JS wrapper with `Float64Array.from`. Keep the existing no-copy path when the TS type is `Float64Array`.
2. **`number[]` output**: `jsi::Array` + `setValueAtIndex` (the only way to return a real `Array`). Document that `Float64Array` as a return type is ~15× cheaper and recommend it for large results.
3. **Arrays of structs/objects**: PropNameIDs created once per field and cached (per runtime) in the generated code; never `getProperty(rt, "field")` with a string inside loops. As a later improvement, for number-only structs, pack in the JS wrapper into an interleaved Float64Array (3.5× faster on Android).
4. **`Map<K, V>` and `Set<T>`**: walk with `forEach` + a native callback (`createFromHostFunction`) that dumps into `Vec<(K, V)>`/`Vec<T>`, reserving with `size`. Do not use `Array.from` or `for…of` iterators. Next measurement: packing in JS with `forEach` into two Float64Arrays.
5. **Map/Set output**: not measured here; by analogy with `setValueAtIndex`, building in JS from two flat arrays returned by native code (`new Map()` + a loop) is probably the cheapest. Measure it.
6. **Do not use** an indexed HostObject or lazy views as the representation of collections.
7. **Compiler heuristic/warning**: crossing a collection costs ~15 ns/elem (Array) or ~60-110 ns/elem (Map, Set, objects). If the Rust function does trivial work per element (sums, simple filters), XTR should warn that it will be as fast or faster in JS; the benefit appears with work ≥ ~20 ns/elem of JS (Array) or ≥ ~100 ns/elem (Map/Set/objects), or when the data stays native between calls.

The raw logs, generated tables and screenshots of this run were not kept in the repository.
