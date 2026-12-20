# State in an exported class

In this example you build a search index of bus stops once, and then query it as many times as you like.

You write it as an `export class`. In a Release build the class is a native object that stays alive between calls. Its constructor runs natively once. Each method call works on the kept data, and only a few numbers travel between JavaScript and native code.

<<< @/docs-site/examples/stop-index.xtr.ts

## Calling it

```ts
import { StopIndex } from './stop-index.xtr';

const index = new StopIndex(lat, lon, 0.005); // 2,000 stops: built once
index.size;
index.nearest(40.0123, -8.0456);              // per query: two numbers in, one out
index.within(40.0123, -8.0456, 250);
```

With 2,000 stops spread over about 5.6 × 4.3 km (the test generates them with a fixed seed), `index.size`:

<!-- check: stops.size -->
```text
2000
```

`index.nearest(40.0123, -8.0456)`:

<!-- check: stops.nearest -->
```text
1743
```

`index.within(40.0123, -8.0456, 250)`, the stops within 250 m:

<!-- check: stops.within -->
```text
Int32Array [120, 196, 219, 244, 321, 522, 533, 546, 678, 709, 1316, 1371, 1401, 1467, 1688, 1743, 1773]
```

JavaScript sees nothing of the state: `[Object.keys(index), JSON.stringify(index), index instanceof StopIndex]` is the same in both builds.

<!-- check: stops.keys -->
```json
[[],"{}",true]
```

A constructor that throws gives the same error:

<!-- check: stops.bad -->
```text
RangeError: cellDeg must be positive
```

## Rules for exported classes

- Make fields `#private` ([TSN090](../../../docs/errors/TSN090.md)): JavaScript must not see them, because natively they live in Rust. Expose what your app reads with getters (`get size()`).
- Typed-array parameters are copied into fields (`new Float64Array(lat)`): a field owns its data.
- Methods are synchronous and run on the JavaScript thread; instances cannot be returned or put inside other values yet ([TSN063](../../../docs/errors/TSN063.md)). `extends`, static methods and generic exported classes are pending ([TSN091](../../../docs/errors/TSN091.md)).
- The native memory of an instance is reported to Hermes's garbage collector, so big instances are collected in time ([Memory](../performance/memory.md)).

The full design, with what JavaScript can still tell apart, is in [Exported classes](../../../docs/language.md#exported-classes-state-across-calls).

## What it saves

This is why you use a class. Measured with 10,000 points and 100 nearest-point queries (`FrPoints` in the boundary benchmark, [boundary guide](../../../docs/boundary.md#1-state-in-an-exported-class)):

| | iOS simulator | Android emulator |
|---|---|---|
| JavaScript, records | 36.3 ms | 24.6 ms |
| native, records copied on every call | 171 ms | 322 ms |
| native class: the 100 queries | **1.37 ms** | **1.32 ms** |

The class is the right shape for the native build. The same class run as JavaScript (Debug) was 10–13 times slower than the stateless JavaScript function in that benchmark, because Hermes is slow at reading `#private` typed-array fields.

## In a real app

This is the shape of the street-graph and trip-planner classes of the first real migration, [Praça](https://getpraca.app) ([case study](../performance/praca.md)).
