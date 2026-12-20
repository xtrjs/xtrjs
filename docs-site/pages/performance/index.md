# When XTR pays off

Here you learn whether moving a function to XTR will make your app faster.

Native code is much faster at the work itself. On two phones, number loops, `Map` grouping and record updates run about 20–90 times faster than in Hermes, the JavaScript engine. (Typed `JSON.parse` is close to even on the iPhone, and about 1.4× slower than Hermes on the moto.)

But every call also has to travel between JavaScript and native code. This is **crossing the boundary** (through JSI, React Native's interface between the two), and some values are copied element by element when they cross. So whether an export is faster than the same function in JavaScript depends on two things: **what crosses** and **how much work is done per element**.

The [rule of thumb](#the-rule-of-thumb) below is enough for most cases.

![Bar chart of ema over 1 million values: 42.5 ms in Hermes against 1.69 ms native on a physical iPhone 16, and 276 ms against 9.44 ms on a physical moto g8 plus.](../../../docs/charts/ema.svg)

In a real app: [Praça](https://getpraca.app), the city app of Covilhã, Portugal (live bus arrivals and journey planning, on iPhone and Android), is the test bed. An experimental port of its core to XTR (not the version in the stores) runs trip search about 9× and walking 7–9× faster than in Hermes, with identical results (iOS simulator and Android emulator). See the [case study](./praca.md).

## The rule of thumb

| | native wins | native loses |
|---|---|---|
| Typed arrays (`Float64Array`, `Int32Array`…), columns, a `string` | at every amount of work, 1.5× to over 100× | only tiny inputs (about 10 elements), where the call dominates |
| `number[]` | a few operations per element (on iOS) | a pure sum: 4× slower on the iOS simulator, 14× on the Android emulator |
| Arrays of records or of strings | anything O(n log n) or worse | one cheap pass: up to 14× slower on the Android emulator |
| `Map` | even a cheap pass (Hermes iterates a `Map` slowly) | — |
| An exported class instance | queries on state kept natively | — |
| Many tiny calls | — | a call that does almost nothing costs more natively |

![Bar chart, log scale: JavaScript time divided by native time for 100,000 elements on the iOS simulator and the Android emulator. For one cheap pass (a sum), Float64Array, columns, a string and Map win, while number[], records and string[] lose, by up to 14 times on Android. For a sort, every kind of value wins. The full matrix is in the boundary guide.](../../../docs/charts/boundary.svg)

Source for the first four rows: the boundary matrix of the [boundary guide](../../../docs/boundary.md#when-the-native-code-pays-off) (100,000 elements, iOS simulator and Android emulator); for the exported-class row, [state in an exported class](../../../docs/boundary.md#1-state-in-an-exported-class); for the last row, the empty-call cost below.

## Work: native against Hermes on two phones

![Bar chart, log scale: how many times faster native code is than Hermes on a physical iPhone 16 and a physical moto g8 plus. The work itself (ema, rsi, a number loop, Map.groupBy, a record update with spread) is about 20 to 90 times faster natively and JSON.stringify a little faster; typed JSON.parse is slower natively. An almost empty call and number, record and string arrays copied in are slower natively; ema over 16 elements is close to even. The numbers are in the two tables below.](../../../docs/charts/phones.svg)

The same function, native (including the crossing) / Hermes, on a physical iPhone 16 and a physical moto g8 plus ([device round of 2026-12-13](../../../docs/measurements/devices-2026-12-13.md#a-physical-android-phone-moto-g8-plus)):

| case | iPhone 16 | moto g8 plus |
|---|---|---|
| `ema` over 1 M values | 1.69 ms / 42.5 ms | 9.44 ms / 276 ms |
| `rsi` over 1 M values | 4.59 ms / 156 ms | 40.1 ms / 944 ms |
| a number loop over a `Float64Array`, per element | 0.6 ns / 24.6 ns | 2.0 ns / 187 ns |
| `Map.groupBy` into 16 groups, per element | 2.9 ns / 136 ns | 42.6 ns / 1,142 ns |
| a record update with spread, per element | 5.6 ns / 220 ns | 17.3 ns / 1,417 ns |
| `JSON.stringify` of 66,066 units | 136 µs / 204 µs | 767 µs / 1,264 µs |
| typed `JSON.parse` of 66,066 units | 182 µs / 173 µs | 1,527 µs / 1,119 µs |

The typed `JSON.parse` case reads the text and walks the records on both sides. The ratios of `ema` and `rsi` change between runs: a second run on the iPhone gave 1.91 ms / 35.2 ms for `ema`.

## Crossing: what each call costs on the phones

| case | iPhone 16 | moto g8 plus |
|---|---|---|
| a call that does almost nothing (`sum_i32`), native / Hermes | 0.121 µs / 0.017 µs | 0.833 µs / 0.078 µs |
| `ema` over 16 elements, per call | 0.74 µs / 0.83 µs | 6.31 µs / 5.14 µs |
| `f64[]` in, per element | 32.9 ns / 7.7 ns | 237 ns / 43.9 ns |
| records `{x, y}[]` in, per element | 110 ns / 10.4 ns | 923 ns / 70.5 ns |
| `string[]` in, per element | 85 ns / 9.0 ns | 787 ns / 59.9 ns |

On the moto g8 plus an empty native call costs about 0.8 µs and a `f64[]` element about 240 ns: the boundary matters more on mid-range phones, while the work itself is about 20–90× faster natively there (the table above).

## How to design for it

Read [Crossing the boundary](../../../docs/boundary.md). It gives you the cost of each kind of value and six patterns, each measured: state in an exported class, batching, columns, small results, avoiding round trips to the runtime (`Intl`, `toLocaleString`), and `async` exports. The ESLint rule `xtrjs/boundary-cost` warns you about exports that are likely slower than JavaScript.

## Where the numbers come from

<div class="measured">

Most numbers on these pages come from the measurement notes in the repository ([list](../measurements/index.md)); the others say where they were measured. Each number says where it was measured: the host (an Apple Silicon Mac, running Hermes for macOS with the real bridge), the iOS simulator, the Android emulator, a physical iPhone 16 or a physical moto g8 plus. Simulator and emulator run on a Mac: use their absolute times for comparisons, and the phones for what a user feels.

</div>

## More

- [Case study: Praça](./praca.md), a real app's core before and after, against JavaScript and against hand-written Rust.
- [App size](./app-size.md).
- [Memory](./memory.md).
