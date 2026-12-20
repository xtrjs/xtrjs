# The store on the phones (2026-12-17)

The phone results of the store benchmark against its budgets, kept here because the benchmark's own output folders
(`examples/rn-bench/build-persist/`, `build-final/`) are not tracked. How each benchmark works is in
`examples/rn-bench/store/README.md`.

These numbers predate the seeded hashers of `Map`, `Set` and `Table`: with string keys, times are higher today
([before and after](../../benchmarks/hash/README.md)), and the budgets have not been re-checked since.

Devices: an iPhone 16 (A18, iOS 27.2) and a moto g8 plus (Snapdragon 665, Android 10, arm64-v8a). Release builds,
Hermes 260318099.0.5. Times in ms unless a row says otherwise. The save rows are medians of 7 runs inside one launch.
The cold loads are medians of 3 launches.

## Final run

One `scripts/run-final.sh` run per phone: the store benchmark (3 runs in one launch),
then the persistence benchmark (one save launch, then 3 rounds of cold loads). There were no retries, and every budget
is met by the median.

The reference is the hand-written class for the store cases, and JSON + MMKV with Zustand for saving. "Over" counts the
runs (store cases) or launches (cold load) that missed the budget. The save is a median of 7 runs in one launch, so it
has one value. Saving uses 100 000 rows of 4 fields: a 3481 KB file, against 6523 KB of JSON.

### iPhone 16

| case | XTR | reference | budget | met | over |
|---|---|---|---|---|---|
| tick (1,000 prices + top 20) | 0.246 ms | 0.209 ms | ≤ 0.35 ms | yes | 0 of 3 runs |
| sort by price | 8.38 ms | 9.3 ms | ≤ 12 ms | yes | 0 of 3 runs |
| change one price, no subscribers | 0.469 µs | 0.427 µs | ≤ 1.5 µs | yes | 0 of 3 runs |
| remove one | 0.505 µs | 296 µs | ≤ 50 µs | yes | 0 of 3 runs |
| read a page of 50 again, unchanged, `rows().slice` | 0.819 µs | 1.58 µs | ≤ 4 µs | yes | 0 of 3 runs |
| read a page of 50 again, unchanged, `pick` of a view | 0.928 µs | 1.58 µs | ≤ 4 µs | yes | 0 of 3 runs |
| React 60 ticks/s: ticks applied per second | 60.1 | 60.1 | ≥ 60 | yes | 1 of 3 runs |
| React 60 ticks/s: tick → commit (median) | 6.91 ms | 5.81 ms | ≤ 7 ms | yes | 0 of 3 runs |
| React 60 ticks/s, 50 row components: ticks applied per second | 60.0 | 60.1 | none | | |
| save: JS thread busy | 0.832 ms | 61 ms | ≤ 5 ms | yes | 0 of 1 launch |
| cold load | 6.46 ms (6.30, 6.76, 6.46) | 29.8 ms | ≤ 10 ms | yes | 0 of 3 launches |
| memory 3 s after loading, before the check | 41.6 MB | 44.6 MB | ≤ Zustand's | yes | 0 of 3 launches |
| memory: peak up to right after loading | 39.1 MB | 42.8 MB | none | | |
| memory: peak before loading | 14.1 MB | 14 MB | none | | |

Two of the iPhone's figures are close to their limits:
- One of the three React runs applied 59.99 ticks per second, just under 60 (the runs: 59.99, 60.08, 60.07).
- The median tick → commit, 6.91 ms (runs: 6.91, 6.87, 6.92), is close to the limit of 7.

### moto g8 plus

| case | XTR | reference | budget | met | over |
|---|---|---|---|---|---|
| tick (1,000 prices + top 20) | 2.13 ms | 2.21 ms | ≤ 2.9 ms | yes | 0 of 3 runs |
| sort by price | 49.2 ms | 55.7 ms | ≤ 70 ms | yes | 0 of 3 runs |
| change one price, no subscribers | 2.97 µs | 3.58 µs | ≤ 8 µs | yes | 0 of 3 runs |
| remove one | 3.35 µs | 8490 µs | ≤ 500 µs | yes | 0 of 3 runs |
| read a page of 50 again, unchanged, `rows().slice` | 6.36 µs | 13.4 µs | ≤ 30 µs | yes | 0 of 3 runs |
| read a page of 50 again, unchanged, `pick` of a view | 8.24 µs | 13.4 µs | ≤ 30 µs | yes | 0 of 3 runs |
| React 60 ticks/s: ticks applied per second | 59.7 | 59.8 | ≥ 59 | yes | 0 of 3 runs |
| React 60 ticks/s: tick → commit (median) | 13.9 ms | 12.8 ms | ≤ 16 ms | yes | 0 of 3 runs |
| React 60 ticks/s, 50 row components: ticks applied per second | 56.9 | 59.6 | none | | |
| save: JS thread busy | 5.72 ms | 318 ms | ≤ 30 ms | yes | 0 of 1 launch |
| cold load | 61.5 ms (67.08, 61.5, 61.37) | 184 ms | ≤ 70 ms | yes | 0 of 3 launches |
| memory 3 s after loading, before the check | 162 MB | 191 MB | none | | |
| memory: peak up to right after loading | 163 MB | 191 MB | none | | |
| memory: peak before loading | 135 MB | 135 MB | none | | |

### Saving, the rest

| case | iPhone 16 | moto g8 plus |
|---|---|---|
| save, until the file is on disk | 29.5 | 88.7 |
| cold load: reading the file, XTR / JSON + MMKV | 0.66 / 10.5 | 4.1 / 49.3 |
| `setPrice`, µs: not persisted / persisted | 0.56 / 0.85 | 4.0 / 7.1 |
| cold load, 6 fields (5043 KB), XTR / JSON + MMKV + Zustand (8961 KB) | 8.35 / 38.2 | 70.0 / 254 |
| memory after the check, every row read into JS, XTR / Zustand (MB) | 80.2 / 74.6 | 186.8 / 215.4 |

The memory after the check is not the store's own: the check builds the expected rows and reads all 100 000 rows
into JavaScript. The budget uses the memory 3 s after the load, before the check.

The moto's 50 row components applied 56.9 ticks per second, against 59.6 for the hand-written class. That screen has no budget. The cause: a table is one field for change tracking, so 50 selectors run after every write
([When not to use a store](../store-when-not.md)).
