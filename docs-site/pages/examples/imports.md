# Imports between files

In this example you split your code into several files. `*.xtr.ts` files import each other with the usual `import` statements, including `import * as` and barrel files (a file that only re-exports others).

`imports/geo.xtr.ts`, the shared types and helpers:

<<< @/docs-site/examples/imports/geo.xtr.ts#geo

`imports/route.xtr.ts`, a named import and a namespace import:

<<< @/docs-site/examples/imports/route.xtr.ts#route

`imports/index.xtr.ts`, a barrel:

<<< @/docs-site/examples/imports/index.xtr.ts#barrel

## Calling it

```ts
import { earthCircumference, metersBetween, routeMeters } from './imports/index.xtr'; // the barrel

routeMeters(new Float64Array([0, 0, 1]), new Float64Array([0, 1, 1]));
metersBetween({ lat: 0, lon: 0 }, { lat: 0, lon: 1 });
earthCircumference();
```

`routeMeters(…)`, the same value as the geometry example's `polylineLength`:

<!-- check: imports.route -->
```text
222390.1604670658
```

`metersBetween(…)`:

<!-- check: imports.between -->
```text
111195.0802335329
```

`earthCircumference()`, through `import * as geo`:

<!-- check: imports.circumference -->
```text
40030228.88407185
```

## Rules

- Import only from other `*.xtr.ts` files, also for types ([TSN100](../../../docs/errors/TSN100.md)); see the [fix](./fixes.md#tsn100).
- Give exported functions names that are unique across all the files of your app ([TSN042](../../../docs/errors/TSN042.md)): they are the names in `global.__xtr`. Helpers and records that are not exported belong to their file.
- In Release, a file runs natively only if it and **everything it imports** match the native build; otherwise it falls back to JavaScript (slower, never different).
- Called from JavaScript, `metersBetween` copies its two records (about 270 ns each on the iOS simulator): the `xtrjs/boundary-cost` lint warns about such exports ([TSN141](../../../docs/boundary.md#tsn141)). Called from `route.xtr.ts`, nothing is copied.

## Does splitting files cost anything?

No. Natively, all your files are one Rust crate (a Rust compilation unit). A call into another file is a plain Rust call, the same code as a call inside the file, and nothing crosses between them through JSI (the interface between JavaScript and native code).

Measured on a physical iPhone 16: a hash loop calling a helper in another file, 11.4 ns per element natively, the same as with the helper in the same file ([measurements](../../../docs/measurements/devices-2026-12-13.md#benchmarks-native-vs-hermes-the-same-function)).
