# Store benchmark: `Table` against the hand-written class and Zustand

The store's budgets checked with 100,000 items, on the Mac and on the phones. The cases about disk are in
[Saving and loading](#saving-and-loading), below. The budgets were set against the hand-written class of an earlier
prototype benchmark ("the first benchmark" below, not in the repository), so every case runs that class next to the store
written over `Store` and `Table`, in the same process, and checks first that both give the same result.

| file | what it is |
|---|---|
| `items.xtr.ts` | the store over `Store` and `Table<Item>`, as an app would write it |
| `hand.xtr.ts` | the hand-written reference: the plain class of the first benchmark (columns, an index, a view of ids), with only the members used here |
| `model.ts` | data and ticks of the first benchmark, the JS wrapper of the hand-written class (packing, its row cache and page diff), and the cases without React; the same code runs on the Mac and in the app |
| `screen.tsx` | the screen of `MODE=storebench`: the cases of `model.ts` three times, then React at 60 ticks/s three times, then one log line with the medians |
| `../scripts/store-table.mjs` | that log line as a Markdown table, with the ratio to the hand-written class and the budget of the platform |
| `timed-files.cjs` | the `files.cjs` of `xtrjs/store/persist` with its `read` timed, for the persistence benchmark |
| `persist.ts`, `persist-screen.tsx` | the persistence benchmark: its cases, and the screen of `MODE=persist-*` ([Saving and loading](#saving-and-loading)) |
| `../scripts/run-persist.sh`, `../scripts/persist-table.mjs` | every launch of the persistence benchmark on a simulator or a phone, and its logs as one table |
| `../scripts/run-final.sh`, `../scripts/final-table.mjs` | every budgeted case on one phone (this benchmark, then the persistence one) and one table against the budgets ([The final run](#the-final-run)) |

## What is measured

Data: items `{ id, name, price, category }` (`makeItems(100000, 0, 42)`); a tick is 1,000 distinct items at their loaded
price × 0.9–1.1 (`makeTicks`, the real-time scenario of the first benchmark). The table store keeps the price at load
(`open`) and the change since then (`change`) in each row, so that the top 20 by change is a sort on one field, which
the compiler runs as a top-n walk over the table; the hand-written class computes the change in its scan.

Without React (`runCore`, times of the JS thread, `performance.now()` in the app):

- **tick (1,000 prices + top 20)**: `applyTick` + `top(20)` against `applyPrices` + `topChangePacked(20)` (rows packed
  and unpacked by the wrapper), each tick timed on its own, one implementation after the other, median of 28 ticks
  after 3 of warm-up. Also with the top 20 in a subscriber (the tick's notice runs the selector), and each part alone.
- **sort by price**: every row by price, then id, into a view of ids (`sortByPrice`), median of 7.
- **change one price, no subscribers**: `setPrice` against `updatePrice`, in batches of about 4 ms, median of 7.
- **remove one**: the hand-written class splices its columns and reindexes (5 removes per batch, median of 7). The
  table: 170,000 steps of churn on 100,000 live rows, each a remove of a random live id and a set of a new one, each
  timed on its own; its median, p99.9 and worst remove, and the worst set, which is where the slots are compacted (a
  remove never compacts; the set that finds the slots full with at least half of them holes does, after ~162,000 steps,
  over 262,144 slots).
- **read a page of 50 again, unchanged**: in a reader (the bridge's scope written as `xtrjs/store` writes it before a
  selector runs), `page(o, 50)` (`rows().slice`) and `viewPage(o, 50)` (`pick` of a view of ids) give the same array
  again; the hand-written class's `pageDiffed` returns its previous array.

React (`screen.tsx`, n = 100,000, ticks at 60/s for 10 s per source, three runs):

- a top 20 and a `VirtualizedList` of all the rows (~30 visible): the table store with `useStore(store, (m) => m.top(20))`
  and `useStore(store, (m) => m.page(0, 160))`; the hand-written class with `useSyncExternalStore` over its version and
  rows reused when unchanged, as in the first benchmark; Zustand with the same immutable store as the first benchmark;
- the top 20 and 50 mounted components, each subscribed to its own row (`useStore(store, (m) => m.item(id))`, Zustand's
  own hook with `(s) => s.items[id]`, the hand-written class's version and one row per call).

Before the ticks, plain JavaScript works out which ticks change what each screen selects (`screenChanges` in
`model.ts`, on the same data and the same tick sequence): the top 20 (its ids in order, or a price of one of them), plus
the 160 rows of the list's page, or the 50 cells. Over 10 s at 60/s that is 69 % of the ticks for the list and 45 % for
the 50 cells. The table store renders only when what it selects changes, so a tick that changes nothing on the screen
rightly gives it no commit; the hand-written class and Zustand's list render on every change. Tick → commit is
therefore measured over the ticks that change the screen, the same ticks for the three implementations, and a tick that
changes nothing is never counted as lag.

Measured:

- ticks applied per second;
- the share of ticks that change the screen (once per screen);
- tick → React commit over those ticks, median and p95: the time to the first `useLayoutEffect` after the tick, of
  whatever rendered, from the tick's own send time (a commit that merges several of them gives each its own latency, so
  the older ones count as late as they were);
- the share of those ticks with a commit of their own (the only tick that changes the screen in that commit);
- those that no commit followed within 300 ms of the last tick (`without a commit`, expected 0; never hidden);
- the JS time of the tick itself (the action and its notices, not React's render);
- renders per tick, over every tick sent.

Each case also logs `INFO <impl> <screen>: sent …, change the screen …, commits … (… with no tick that changes the
screen), own …, missing …`. After the ticks, the top 20 and the 50 rows are checked against plain JavaScript.

## On the Mac

```sh
node benchmarks/store/table.ts            # 3 runs, one process each, through the real bridge, hermesc -O bytecode
node benchmarks/store/table.ts --top      # the top-n of tests/fixtures/market.xtr.ts with growing and shuffled prices
```

It needs `examples/rn-bench/node_modules` (`npm ci` here), cargo and clang++. No React: only the cases of `runCore`.

## On a device

Release builds only (the native code; in Debug the `*.xtr.ts` files run as JavaScript and `readerOf` throws). The app
runs everything three times by itself and prints the medians once, as one line:

```
[XTR_BENCH] STORE {"platform":"ios","n":100000,"runs":3,"rows":[["tick (1,000 prices + top 20)","hand",0.276],…]}
```

`rows` holds `[case, implementation, value]`: ms for times, or the count the case names (per second, per tick, %).
`node scripts/store-table.mjs <log>` prints it as a table. A whole run takes about 5 minutes on the iPhone and up to 20
on the moto; nothing needs to be touched once it is launched (the app keeps the screen on).

**iPhone 16** (paired, Developer Mode on, unlocked; signing team in Xcode › Settings › Accounts). The line arrives on
stdout through `global.__xtrOut`, which `devicectl --console` forwards:

```sh
cd examples/rn-bench
xcrun devicectl list devices                     # the phone's UDID
DEVELOPMENT_TEAM=<team> MODE=storebench RUNS=1 TIMEOUT=1800 sh scripts/run-device.sh <UDID>
node scripts/store-table.mjs ios/build-device/bench-<date>-1.log
```

**moto g8 plus** (USB debugging on, unlocked). The script builds the release APK for the phone's ABI, installs it,
launches it and keeps the logcat lines:

```sh
cd examples/rn-bench
adb devices                                      # the phone's serial
ANDROID_SERIAL=<serial> MODE=storebench TIMEOUT=1800 sh scripts/run-emu.sh
node scripts/store-table.mjs android/app/build/bench-<date>.log
```

**iOS simulator** (a smoke test, not a result):

```sh
cd examples/rn-bench
MODE=storebench TIMEOUT=1800 sh scripts/run-sim.sh [UDID]    # by default the first "iPhone 18 Pro Max"
node scripts/store-table.mjs ios/build/bench-<date>.log
xcrun simctl shutdown <UDID>
```

`os_log` (iOS) and logcat (Android, at about 4,000 characters) cut long messages, so the line is also printed in pieces
(`STORE-PART i/n`, none ending in whitespace); `store-table.mjs` joins them when the whole line is cut, and says which
pieces are missing if some are. Never run the simulator and an Android emulator at the same time on a 16 GB Mac.

## Saving and loading

`persist` and `flush` of `xtrjs/store/persist` on a table store of 100,000 rows, against Zustand with the same rows as JSON
in MMKV (`react-native-mmkv`), the reference for saving. There are two stores, each a case of its own
with its reference over the same rows:

- `items4.xtr.ts`, four fields (`id`, `name`, `price`, `category`): `makeItems(n, 0, 42)` as it is, the rows the
  budgets and the format spike were set for. The budgets apply to this one.
- `items.xtr.ts`, six fields (`open` and `change` added, one tick applied): a larger file, without a budget.

Every implementation label names the number of fields and the file's size (`XTR persist, 4 fields, 3481 KB`).
The cases are in `persist.ts`; the same code runs on the Mac (`benchmarks/store/persist.ts`) and in the app. Each phase
is a process of its own:

- **save** (`MODE=persist-save`): for each store in turn, the store is persisted and filled, then 7 times:
  - **save: JS thread busy**: one price changes, then the save that `persist` starts by itself (the one it starts when
    the app leaves the foreground, `__persistBackground`): the time it holds the JavaScript thread. The rest of the work
    (encoding, CRC-32C, writing, syncing and renaming) runs on the files worker.
  - **save: until the file is on disk**: from the start of that save until `flush` returns, which waits for its write.
  - **flush after a change**: one price changes, then `flush(store)`, which saves and waits on the JavaScript thread.
  - **flush, nothing changed**: a second `flush` right after.
  - **memory before a save and after it** (after the file is on disk).

  Then `setPrice` on the persisted store against the same store not persisted (per call, in batches of about 4 ms,
  three times each, interleaved), and the reference's save: `JSON.stringify` of the Zustand store's rows and
  `mmkv.set`. MMKV copies into a memory-mapped file and returns: the system writes the pages to disk later, so the
  reference has no "until on disk". Last, the files the next launches load.
- **xtr4, xtr6** (`MODE=persist-xtr4`, `persist-xtr6`): a fresh process creates one store and calls `persist` first
  thing: the time of `persist` (the cold load: reading the file, checking it, building the rows), split into
  **reading the file** (the native `read` that `persist` makes, timed by wrapping the files object the module lookup
  gives, without touching xtrjs) and **the rest**; the memory of the process and the Hermes heap before and right after
  it, and the memory again 3 s later.
- **zustand4, zustand6** (`MODE=persist-zustand4`, `persist-zustand6`): a fresh process opens MMKV, reads the string,
  `JSON.parse`s it and creates the Zustand store; the same times (reading the string, and the rest) and memory.

**Checks.** Every save is read back from its file into a store that is not persisted and compared with the expected
rows, field by field (`Object.is`), outside its time; the store that is not persisted is checked after the actions; the
reference's string is parsed and compared; each cold load is compared with the rows the save phase wrote, after its time
and before anything is printed. A phase whose data is wrong prints `ERROR` and no result line.

**Memory** is the process's: `phys_footprint` on iOS (what Xcode's gauge and the system's limit count;
`global.__benchMemory`, `native/ios/RnBenchFactoryDelegate.mm`), the resident size on Android (`/proc/self/statm`,
`NativeModules.BenchMemory`, `android/.../BenchMemory.kt`), and on the Mac the bytes malloc has in use (the harness's
`mallocBytes`), which leaves out the Hermes heap; the Hermes heap (`js_allocatedBytes`) is given apart everywhere.

Each launch prints one line, `PERSIST {"platform":…,"phase":…,"rows":[[case, implementation, value], …]}` (times in ms,
memory in MB, sizes in KB), and the same line in pieces (`PERSIST-PART i/n`) that logcat and `os_log` do not cut.
`node scripts/persist-table.mjs <log>…` joins the logs into one table: the medians of the save launch as they are, the
median of the cold launches of each kind, and the budget next to its rows (save: JS thread ≤ 5 ms on the
iPhone 16 and ≤ 30 ms on the moto g8 plus; cold load ≤ 10 and ≤ 70 ms).

### On the Mac

```sh
node benchmarks/store/persist.ts                 # 7 runs, cold loads in fresh processes, hermesc -O bytecode
node benchmarks/store/persist.ts --runs 3 --n 10000 --json out.json
```

Hermes over the real bridge, with the native files of `cpp/xtr_files.cpp` in a temporary folder. There is no MMKV:
the reference keeps its string in memory, made by the same process before its load, and its Zustand store is
`zustand/vanilla`. Needs `examples/rn-bench/node_modules` (`npm ci` here), cargo and clang++.

### On a device

Release builds only. `scripts/run-persist.sh` builds once, then launches the app once per phase: save, then `ROUNDS`
(3) rounds of xtr4, zustand4, xtr6 and zustand6, `PAUSE` (20) seconds apart, each launch given `TIMEOUT` seconds (180
on a phone); it writes the logs and `table.md` to
`build-persist/<date>-<target>/`.

```sh
cd examples/rn-bench
npm ci && (cd ios && pod install)                # once: react-native-mmkv and react-native-nitro-modules
DEVELOPMENT_TEAM=<team> sh scripts/run-persist.sh device <UDID>     # iPhone 16 (paired, Developer Mode, unlocked)
ANDROID_SERIAL=<serial> sh scripts/run-persist.sh android           # moto g8 plus (USB debugging, unlocked)
sh scripts/run-persist.sh sim [UDID]                                # iOS simulator: a smoke test, not a result
```

Each launch of the phone takes under a minute; the whole run (13 launches) about 10 minutes. Never run the simulator and an Android
emulator at the same time on a 16 GB Mac.

The save launch prints a `STEP <ms> <what>` line before each of its steps (outside the timed regions), and on iOS the
app prints `SCENE <state> at <time>` as its scene changes state (from the main thread, so also while the JS thread is
busy). A launch that stops then says where it was, and whether iOS took the app out of the foreground: a suspended
app is alive and silent until it comes back. `scripts/repeat-save-device.sh <UDID> [N]` repeats uninstall, install and
the save launch on an iPhone, 60 s each, and keeps what it finds when one stops.

## The final run

One command per phone runs every budgeted case with the code as it is. First the store benchmark (`MODE=storebench`:
the cases without React and React at 60 ticks/s, 3 runs in one launch). Then `run-persist.sh`: one save launch and 3
rounds of cold loads. Only the first launch builds and installs the app. The store benchmark's launch has
`STORE_TIMEOUT` seconds (600 on the iPhone, 1500 on Android), and each persistence launch has `TIMEOUT` (180).

A launch that prints no result is tried again once. The retry is written to `retries.txt` and listed under the table.
An app that reports an error is not tried again. The table (`build-final/<date>-<target>/table.md`) has one row per
budget: XTR's median, the reference's, the budget, whether the median meets it, and how many runs or launches went over.

```sh
cd examples/rn-bench
DEVELOPMENT_TEAM=<team> sh scripts/run-final.sh device <UDID>    # iPhone 16: about 15 minutes
ANDROID_SERIAL=<serial> sh scripts/run-final.sh android          # moto g8 plus: about 45 minutes
```

The final run was made on 2026-12-17 on both phones, with no retries, before the hashers of `Map`, `Set` and `Table`
were seeded. Every budget was met by the median. The tables are in `docs/measurements/store-phones-2026-12-17.md` ("Final run"), which is tracked; `build-final/` and
`build-persist/` are not.

Memory in the cold launches: before the load; right after it; the peak before the load and the peak up to right after it
(phys_footprint's ledger peak on iOS, `VmHWM` on Android, since the process started); and 3 s after the load, before
the check. The check builds the expected rows and reads every row of the store into JavaScript, so the memory after it
is reported apart ("after the check, every row read into JS") and is not the store's own memory.
