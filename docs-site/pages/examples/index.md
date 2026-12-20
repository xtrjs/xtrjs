# Examples

Here you find small, complete examples of what you can write in XTR. Pick the one closest to your problem.

Each example is a real `*.xtr.ts` file, shown as it is. To try one in your app, copy the file into your `src/` folder and import it without the `.ts` extension (`import { topWords } from './word-count.xtr'`).

| example | what it shows |
|---|---|
| [Word count and top words](./word-count.md) | strings, `Map<string, number>`, sorting records, a small result |
| [Geometry over columns](./geometry.md) | typed arrays as columns, no copy at the boundary, batching into one call |
| [State in an exported class](./stateful-class.md) | an index built once and queried many times |
| [JSON with a typed shape](./json.md) | `JSON.parse(text) as T`, discriminated unions, parse errors |
| [Async: off the JavaScript thread](./async.md) | `async` exports on worker threads, `Promise.all` in parallel |
| [Imports between files](./imports.md) | named imports, `import * as`, a barrel |
| [Enums, spread and rest](./enums-spread.md) | `enum`, `{ ...record }`, rest parameters, `Math.max(...xs)` |
| [Errors and crash reports](./errors.md) | `try`/`catch`/`finally`, custom error classes, the `stack` Sentry shows |
| [What to write instead](./fixes.md) | the most common rejections: the message, then the fix |

## Why you can trust these pages

The files live in `docs-site/examples/` of the repository, and the test suite (`tests/docs-examples.test.ts`) keeps them honest:

- all of them compile together, as one app's Release build would compile them, and the Rust crate builds;
- every call on these pages runs through the real JSI bridge (the link between JavaScript and native code) in Hermes, the JavaScript engine (React Native 0.88 and 0.89's Hermes). It runs natively and as plain JavaScript in the same engine, and the two results must be equal;
- the results printed on these pages are checked against what the native code returns, so they cannot drift.
