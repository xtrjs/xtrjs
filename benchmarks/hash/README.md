# Hashing of Map and Set: before and after the seed

"Before" is the unseeded hasher XTR had until 2026-12-19; "after", the seeded one. 100,000 keys; ms to add every key and look each one
up. "Prepared" keys are built against the unseeded hasher so that all land in one bucket with one control byte.

- Host, Rust only (Apple M1 Pro): `node benchmarks/hash/bench.ts` (best of 7; prepared keys, one run).
- In an app, through the bridge: mode `hash` of examples/rn-bench, Release (median of 7; prepared keys, one run).
  `MODE=hash sh scripts/run-sim.sh <UDID>`, `run-device.sh` or `run-emu.sh`.

Every cell of the table is milliseconds, unseeded → seeded.

| Keys | Mac, Rust only | iOS 27 simulator | iPhone 16 | Android 17 emulator | moto g8 plus (Android 10) |
|---|---|---|---|---|---|
| prepared f64 | 30458 → 3.7 | 15890 → 8.3 | 9700 → 5.0 | 18170 → 25 | 246566 → 45 |
| prepared string | 362040 → 43 | 134930 → 28 | 71252 → 14 | 241358 → 54 | 1323924 → 175 |
| f64 | 4.7 → 2.6 | 8.1 → 8.1 | 6.2 → 5.4 | 19 → 20 | 43 → 43 |
| short string | 9.3 → 15.7 | 19 → 30 | 12 → 14 | 44 → 54 | 172 → 184 |
| long string | 17 → 41 | 33 → 56 | 19 → 26 | 66 → 104 | 234 → 254 |
| 12,500 sets of 8 strings | 4.8 → 11.8 | 17 → 24 | 10 → 12 | 34 → 45 | 101 → 115 |

The cost on ordinary string keys is SipHash (std's RandomState).
