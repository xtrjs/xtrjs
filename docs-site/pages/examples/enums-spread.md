# Enums, spread and rest

Numeric and string enums, a record spread, rest parameters and a spread into `Math.max`. All of them compile to plain Rust: no objects are built for the enums, and the spread copies fields in JavaScript's order.

<<< @/docs-site/examples/fares.xtr.ts

## Calling it

```ts
import { Mode, Zone, dearestLeg, legPrice, modeLabel, tripPrice } from './fares.xtr';

legPrice(Mode.Bus, 12.5, Zone.Suburb, true);
tripPrice(1.2, 2.35, 0.8);
dearestLeg(1.2, 2.35, 0.8);
modeLabel(Mode.Train);
```

`legPrice(Mode.Bus, 12.5, Zone.Suburb, true)`:

<!-- check: fares.leg -->
```text
3.69
```

`tripPrice(1.2, 2.35, 0.8)`, a rest parameter called with three arguments:

<!-- check: fares.trip -->
```text
4.35
```

`dearestLeg(1.2, 2.35, 0.8)`:

<!-- check: fares.dearest -->
```text
2.35
```

`modeLabel(Mode.Train)`:

<!-- check: fares.label -->
```text
"train"
```

The enums are the JavaScript enum objects the app imports (Babel's), so `[Mode.Bus, Mode[1], Zone.Suburb]` is:

<!-- check: fares.enum -->
```json
[1,"Bus","suburb"]
```

## Why the `default:` clauses

TypeScript accepts any number as a numeric enum value, so JavaScript can fall through every `case` and return `undefined`, which native code cannot return. Without a `default` the compiler stops with [TSN099](../../../docs/errors/TSN099.md) ([fix](./fixes.md#tsn099)). With it, `modeLabel(7)` throws the same error on both sides:

<!-- check: fares.unknown -->
```text
RangeError: unknown mode 7
```

## Notes

- Spread from a record built in XTR is exact. A record that came from JavaScript can have extra keys or another key order, so spreading one is [TSN047](../../../docs/errors/TSN047.md): build it field by field.
- Exported rest functions take their arguments one by one from JavaScript: a small wrapper gathers them into an Array, which the bridge copies (about 47 ns per argument on a physical iPhone 16, [measurements](../../../docs/measurements/devices-2026-12-13.md#benchmarks-native-vs-hermes-the-same-function)). For many values pass a `Float64Array`.
- Near Hermes's argument limit (about 131,000 arguments) a spread behaves slightly differently: see [Decisions](../decisions/index.md#spread-limit-option-b).
