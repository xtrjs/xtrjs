# JSON with a typed shape

In this example you read a list of trips from JSON, check it, change it and write it back.

The one thing to remember: give `JSON.parse` a type, `JSON.parse(text) as T`. The text is then read straight into native records of type `T`, with no JavaScript objects in between. Invalid text throws the same `SyntaxError`, with the same message, as Hermes (the JavaScript engine).

<<< @/docs-site/examples/trips-json.xtr.ts

## Calling it

```ts
import { checkTrips, summarizeTrips } from './trips-json.xtr';

const json = JSON.stringify([
  { id: 'r1', departure: 480, legs: [{ kind: 'walk', meters: 320 }, { kind: 'bus', line: '7', stops: 5 }, { kind: 'walk', meters: 90 }] },
  { id: 'r2', departure: 495, legs: [{ kind: 'bus', line: '3', stops: 2 }, { kind: 'bus', line: '12', stops: 9 }], note: 'one change' },
]);
summarizeTrips(json);
```

<!-- check: trips.summary -->
```json
[{"id":"r1","walkMeters":410,"busStops":5,"lines":"7"},{"id":"r2","walkMeters":0,"busStops":11,"lines":"3 > 12"}]
```

`checkTrips(json)`:

<!-- check: trips.ok -->
```text
"2 trips"
```

If the text is not JSON, you get the same `SyntaxError` and message as in Hermes. Here is `checkTrips('[{"id": "a",]')`:

<!-- check: trips.syntax -->
```text
"not JSON: JSON Parse error: Expect a string key in JSON object"
```

## Valid JSON of another shape

`checkTrips('[{"id": "a", "departure": 0, "legs": [{"kind": "train", "meters": 3}]}]')` is valid JSON, but `"train"` is not a `Leg`. Native code reads into the type you declared, so it throws a `TypeError` that names the place:

<!-- check: trips.shape -->
```text
"wrong shape: JSON.parse: the JSON does not match the type Array<Trip>: at $[0].legs[0].kind: expected \"walk\" or \"bus\", got the string \"train\""
```

A numeric `enum` field accepts only the members of the enum: `checkTrips('[{"id": "a", "departure": 0, "legs": [], "priority": 7}]')` is rejected, although TypeScript would let `7` be a `Priority`:

<!-- check: trips.priority -->
```text
"wrong shape: JSON.parse: the JSON does not match the type Array<Trip>: at $[0].priority: expected Priority (0 | 1 | 2), got the number 7"
```

You get the same error in Debug and Jest, where the file runs as JavaScript (see [How the JavaScript version checks](#how-the-javascript-version-checks)). If your data can be loose, declare the loose type. See [JSON](../../../docs/language.md#json).

## Reading, changing and writing back

`delayTrips` parses the trips, moves each departure and converts them again with `JSON.stringify`. In the output:

- keys the type does not declare (`seats`) are dropped;
- the others come out in declaration order;
- an optional field that was missing (`note`, `priority` of `b`) stays out;
- `-0` is written `0`.

This is the same natively and in JavaScript:

```ts
delayTrips('[{"note": "late", "legs": [{"meters": 50, "kind": "walk"}], "id": "a", "departure": 480, "priority": 2, "seats": 3}, {"departure": -0, "id": "b", "legs": []}]', 15)
```

<!-- check: trips.delay -->
```text
"[{\"id\":\"a\",\"departure\":495,\"legs\":[{\"kind\":\"walk\",\"meters\":50}],\"note\":\"late\",\"priority\":2},{\"id\":\"b\",\"departure\":15,\"legs\":[]}]"
```

## Notes

- Without a type, `JSON.parse(text)` is [TSN126](../../../docs/errors/TSN126.md). `reviver` and `replacer` are pending ([TSN127](../../../docs/errors/TSN127.md)).
- Numeric enums are checked only in `JSON.parse`. As an argument of an exported function a numeric enum is any number, natively as in JavaScript.

## How fast it is

On a physical iPhone 16 (66,066 UTF-16 units of JSON), typed `JSON.parse` took 182 µs natively against 173 µs for Hermes's `JSON.parse` in the JavaScript version (both then walk the records). `JSON.stringify` took 136 µs against 204 µs ([measurements](../../../docs/measurements/devices-2026-12-13.md#benchmarks-native-vs-hermes-the-same-function)). The gain is that the records are then native, with no copy across the boundary.

## How the JavaScript version checks

The JavaScript version of the file runs in Debug, in Jest, and as the fallback when the native code is not there. The Babel plugin replaces each `JSON.parse` of a `*.xtr.ts` file with a function that calls JavaScript's `JSON.parse` and then checks the value against the same type, in the same order. So it gives the same answer:

- it throws the same `TypeError`, with the same message and path;
- it accepts the same texts;
- the value is the same too: each record is a new object with its declared fields in declaration order (an optional field that is missing is there as `undefined`), and keys the type does not declare are dropped.

The test runs every case both ways and checks that they match.

The check costs the JavaScript version some time (host, 70 KB, 400 records): Hermes's own `JSON.parse` takes 335–355 µs, the checked one 1,300 µs in Debug (Hermes compiles the source) and 690 µs from Release bytecode, the fallback when the native code is not there. Release with the native code does not run it.
