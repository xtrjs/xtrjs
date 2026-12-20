# Memory

Here you learn when memory used by native code is freed. In short: you do not free anything yourself.

Native code has no garbage collector of its own. A value is freed when its last owner goes away (Rust ownership and reference counting). Objects that refer to each other are found by a small cycle collector. What crosses to JavaScript is either copied into Hermes's heap (Hermes is the JavaScript engine), or handed over without a copy and reported to Hermes's garbage collector.

## In a real app

In the [Praça case study](./praca.md), RSS (the memory the process uses) did not grow from one launch to the next on either platform; the classes are built once per screen.

## Exported class instances: reported to the collector

XTR tells Hermes how big each instance is, so big instances are collected in time.

Without that, there is a problem. Hermes decides when to collect from the size of its own heap. A JavaScript object holding a large native instance looks small to it, so a loop that creates big instances grows without bound. So the bridge (the link between JavaScript and native code) reports each instance's native size (`setExternalMemoryPressure`) after the constructor and after every call that receives it ([Exported classes](../../../docs/language.md#exported-classes-state-across-calls)).

The same loop (4 × 150 instances of 2 MB each, no other JavaScript garbage), process memory at the end of each round ([measurements, seventh round](../../../docs/measurements/checks-device-2026-12-12.md#seventh-round-memory-of-kept-state-native-size-for-the-collector-cycles-through-function-values)):

| | before the size was reported | now |
|---|---|---|
| iOS simulator | 191 → 481 → 770 → 1,271 MB | 191 → 221 → 220 → 220 MB |
| Android emulator | killed by the system at 1 GB (an earlier run of the same kind, [Exported classes](../../../docs/language.md#exported-classes-state-across-calls)) | 155 → 183 → 167 MB |

On a physical moto g8 plus the same kind of run (native state of 2 MB blocks, cycles through closures) started at 140 MB, peaked at 164 MB and ended at 150 MB ([device round](../../../docs/measurements/devices-2026-12-13.md#a-physical-android-phone-moto-g8-plus)).

Cost: about 5–9 ns per method call on the iOS simulator, 10–25 ns on the Android emulator, for the size estimate. Instances under 1 KB are not reported.

## Typed arrays and strings at the boundary

- A returned typed array (also one inside a returned record) is wrapped without a copy and reported to the collector. Before this was done for typed arrays inside records, a loop returning records of two 100,000-element typed arrays took the iOS simulator app from 446 MB to 2,463 MB, and the Android emulator app was killed; now the whole run stays between 212 and 307 MB (iOS simulator) and 163 and 207 MB (Android emulator) ([boundary copies](../../../docs/measurements/boundary-strings-typed-2026-12-13.md)).
- A `string` parameter is not copied unless native code reads its characters. On a physical moto g8 plus, passing a 2.2 M-unit string through costs 1.42 µs whatever its size.
- Strings built natively are copied once into Hermes's heap: JSI has no way to adopt a native buffer as a string yet ([Decisions](../decisions/index.md#strings-returned-without-a-copy-pending-hermes)).

## When memory is freed

- Native memory of a collected instance is released at your next call into XTR (Hermes may finalize objects on any thread, so the destructor only queues the instance).
- Cycles: a trial-deletion collector frees what no kept instance reaches when an exported call returns ([Cycles](../../../docs/language.md#cycles)).
- Memory stress on the phones: 200 native outputs of 1 M `f64` each (1,600 MB in total, freed as they go) took 869 ms on a physical iPhone 16 and about 8.1 s on a physical moto g8 plus.
