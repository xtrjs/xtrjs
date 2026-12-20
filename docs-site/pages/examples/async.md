# Async: off the JavaScript thread

An exported `async` function runs on a pool of 2–4 worker threads and resolves a `Promise`. The JavaScript thread is free at once, and `Promise.all` over XTR calls runs them in parallel.

<<< @/docs-site/examples/closest-pair.xtr.ts

## Calling it

```ts
import { closestGap, closestGapParallel } from './closest-pair.xtr';

const values = new Float64Array(1500).map(() => Math.random() * 1e6);
const gap = await closestGap(values);          // the UI keeps running meanwhile
const same = await closestGapParallel(values); // four parts on the worker pool
```

For the 1,500 values the test generates with a fixed seed, both give:

<!-- check: gap.one -->
```text
0.06612390279769897
```

<!-- check: gap.parallel -->
```text
0.06612390279769897
```

## What changes, and what does not

- **Arguments are copied** on the JavaScript thread before the call returns its promise (JavaScript could write or detach a typed array while a worker reads it). An exported `async` function cannot change its parameters ([TSN010](../../../docs/errors/TSN010.md)): return a new value instead.
- **`await`** only of another XTR `async` function, or the one timer `await new Promise((r) => setTimeout(r, ms))`. Awaiting a JavaScript promise is TSN010: native code would need the JavaScript thread.
- **Results are the same; timing is not.** In JavaScript the body runs on the JavaScript thread until its first `await`; natively it runs later on a worker. `console` from a worker is sent to the JavaScript thread and awaited ([Async functions](../../../docs/language.md#async-functions)).
- **Functions never cross** into async code or to JavaScript ([TSN116](../../../docs/errors/TSN116.md)).

## Measured

The closest pair of 4,000 numbers (8 million pairs), from the [boundary guide](../../../docs/boundary.md#6-async-exports-for-long-work):

| | iOS simulator | Android emulator |
|---|---|---|
| JavaScript (the JavaScript thread blocked) | 704 ms | 605 ms |
| native, synchronous (blocked) | 6.65 ms | 6.54 ms |
| native `async`: the JavaScript thread blocked | **0.02 ms** | **0.03 ms** |
| native `async`, four parts with `Promise.all` | 1.78 ms | 3.60 ms |

Use `async` for work longer than a frame (8–16 ms); for short work the synchronous call is simpler and as fast.
