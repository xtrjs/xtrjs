# Geometry over columns

Coordinates as **columns**: one `Float64Array` per field instead of an array of `{ lat, lon }` records. A typed array crosses to native code without a copy (Rust reads the JavaScript buffer); an array of records is copied field by field, 160–330 ns per record on the iOS simulator and the Android emulator ([boundary guide](../../../docs/boundary.md)).

<<< @/docs-site/examples/geometry.xtr.ts

## Calling it

```ts
import { distancesInto, nearestPoint, polylineLength } from './geometry.xtr';

const lat = new Float64Array([0, 0, 1]);
const lon = new Float64Array([0, 1, 1]);
polylineLength(lat, lon);
nearestPoint(lat, lon, 0.9, 0.2);
```

`polylineLength(lat, lon)`, in metres:

<!-- check: geometry.length -->
```text
222390.1604670658
```

`nearestPoint(lat, lon, 0.9, 0.2)`:

<!-- check: geometry.nearest -->
```text
2
```

One call for many pairs, writing into a buffer the caller owns:

```ts
const out = new Float64Array(2);
distancesInto(new Float64Array([0, 0]), new Float64Array([0, 0]), new Float64Array([0, 1]), new Float64Array([1, 1]), out);
```

<!-- check: geometry.into -->
```text
Float64Array [111195.0802335329, 157249.59847404022]
```

Columns of different lengths throw a `RangeError`, natively as in JavaScript:

<!-- check: geometry.mismatch -->
```text
RangeError: lat and lon must have the same length
```

## Notes

- The length check before the loop also lets the compiler prove that `lon[i]` is in range, so every read in the loop is a plain native read. Without it, an unproven read gives JavaScript's result where it is used (here `NaN`) and costs a check.
- `Math.sin`, `Math.cos` and `Math.asin` call the same platform `libm` symbol Hermes calls, so the bits are the device's in both builds. Node and Jest use V8's own math library and can differ in the last bit ([Known differences](../../../docs/language.md#known-differences-between-javascript-and-native)).
- Batching: on the iOS simulator, 10,000 distances with one native call per pair of records took 8.36 ms, against 0.81 ms with one call over columns ([boundary guide, batching](../../../docs/boundary.md#2-batching)).
