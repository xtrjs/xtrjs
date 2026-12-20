# Measurement notes

The sources of most numbers on this site; numbers that do not come from these notes say where they were measured. The notes are records of their date: each one reflects the compiler at that time. All of them predate the seeded hashers of `Map`, `Set` and `Table`, so times that involve string keys are lower than today's ([before and after](../../../benchmarks/hash/README.md)).

Devices: the **host** is an Apple Silicon Mac running Hermes for macOS (the `hermesvm.framework` of React Native's cache) with the real bridge; the **iOS simulator** is an iPhone 18 Pro Max (iOS 27.0) on that Mac; the **Android emulator** is a Pixel 10 AVD (API 37, arm64); the phones are **a physical iPhone 16** (A18, iOS 27.2) and **a physical moto g8 plus** (Snapdragon 665, Android 10). App builds on the simulator, the emulator and the phones are Release builds.

| note | what |
|---|---|
| [Device round, 2026-12-13](../../../docs/measurements/devices-2026-12-13.md) | imports, spread, rest, enums, ES2024–2025, index guards; standard benchmarks on the iPhone 16 and the moto g8 plus |
| [Praça on device, 2026-12-13](../../../docs/measurements/praca-device-2026-12-13.md) | a real app's core: exactness, speed and memory |
| [Boundary copies, 2026-12-13](../../../docs/measurements/boundary-strings-typed-2026-12-13.md) | strings read only when needed, typed arrays returned without a copy |
| [Panic inventory, 2026-12-13](../../../docs/measurements/panics-2026-12-13.md) | native panics, aborts and stack overflows, and the stack check |
| [Imports, 2026-12-13](../../../docs/measurements/imports-2026-12-13.md) | call cost and build time of imports between files |
| [Hermes's platform calls, 2026-12-12](../../../docs/measurements/hermes-platform-2026-12-12.md) | what Hermes calls on each platform for case mapping, `normalize`, local time, collation |
| [Device checks, 2026-12-12](../../../docs/measurements/checks-device-2026-12-12.md) | seven rounds of device checks on the iOS simulator and the Android emulator, with costs and memory |
| [The store on the phones, 2026-12-17](../../../docs/measurements/store-phones-2026-12-17.md) | `Table` against a hand-written class, and saving against JSON + MMKV, on the iPhone 16 and the moto g8 plus |

The boundary benchmark tables are in [Crossing the boundary](../../../docs/boundary.md).
