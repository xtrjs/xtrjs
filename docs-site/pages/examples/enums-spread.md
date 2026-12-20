# Enums, spread and rest

In this example you price trips using enums, object spread, rest parameters and a spread into `Math.max`. You write them as you always do in TypeScript.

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

The enums your app imports are the ordinary JavaScript enum objects (Babel's), so `[Mode.Bus, Mode[1], Zone.Suburb]` is:

<!-- check: fares.enum -->
```json
[1,"Bus","suburb"]
```

## Why the `default:` clauses

Add a `default` to a `switch` over a numeric enum. Without it the compiler stops with [TSN099](../../../docs/errors/TSN099.md) ([fix](./fixes.md#tsn099)).

The reason: TypeScript accepts any number as a numeric enum value. So JavaScript can fall through every `case` and return `undefined`, which native code cannot return. With the `default`, `modeLabel(7)` throws the same error on both sides:

<!-- check: fares.unknown -->
```text
RangeError: unknown mode 7
```

## Notes

- You can spread a record built in XTR, and the result is exact. A record that came from JavaScript can have extra keys or another key order, so spreading one is [TSN047](../../../docs/errors/TSN047.md): build it field by field.
- For many values, pass a `Float64Array` instead of using a rest parameter. Exported rest functions take their arguments one by one from JavaScript: a small wrapper gathers them into an Array, which the bridge (the link between JavaScript and native code) copies, about 47 ns per argument on a physical iPhone 16 ([measurements](../../../docs/measurements/devices-2026-12-13.md#benchmarks-native-vs-hermes-the-same-function)).
- The enums become plain Rust: no objects are built for them. The spread copies fields in JavaScript's order.
- Near the argument limit of Hermes (the JavaScript engine), about 131,000 arguments, a spread behaves slightly differently: see [Decisions](../decisions/index.md#spread-limit-option-b).
