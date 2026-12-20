/// <reference lib="es2023.array" />
/// <reference lib="es2024.collection" />
/// <reference lib="es2024.string" />
/// <reference lib="es2025.collection" />
// es2024.collection (Map.groupBy), es2024.string (isWellFormed, toWellFormed) and es2025.collection (Set's union,
// intersection, difference, symmetricDifference, isSubsetOf, isSupersetOf, isDisjointFrom): XTR compiles them and the
// Hermes in React Native 0.88/0.89 has them; the `lib` of @react-native/typescript-config does not include them either.
// Above: findLast, findLastIndex, toReversed, toSpliced and with (Array and typed arrays), which XTR compiles and Hermes
// has, come from lib.es2023.array; the `lib` of @react-native/typescript-config does not include it, and without this
// `tsc --noEmit` failed in the app (TS2550). If the app already includes it, the reference adds nothing. (toSorted and
// the typed-array copying methods also pass tsc; XTR rejects them, TSN099: the Hermes in React Native 0.88/0.89 does
// not implement them.)
type i32 = number;
type f64 = number;
declare function f64(x: number): f64;
declare function i32(x: number): i32;

// console (not ECMAScript, so it is not in the es2022 lib of .xtr.ts files). It is declared the same way as in lib.dom
// and in the React Native types (`interface Console` + `var console: Console`), so it merges with them without clashes.
// Native code only supports log, info, warn, error and debug (the rest: TSN099, docs/language.md#console).
interface Console {
  log(...data: unknown[]): void;
  info(...data: unknown[]): void;
  warn(...data: unknown[]): void;
  error(...data: unknown[]): void;
  debug(...data: unknown[]): void;
  trace(...data: unknown[]): void;
  table(...data: unknown[]): void;
  assert(...data: unknown[]): void;
  dir(...data: unknown[]): void;
  count(...data: unknown[]): void;
  time(...data: unknown[]): void;
  timeEnd(...data: unknown[]): void;
  group(...data: unknown[]): void;
  groupEnd(...data: unknown[]): void;
}
declare var console: Console;

// setTimeout (not ECMAScript either). In a *.xtr.ts it is only allowed as the wait inside an async function:
// `await new Promise((resolve) => setTimeout(resolve, ms));` (docs/language.md#timers). It is declared as in the React
// Native types (a function taking the callback and the delay), so it merges with them, with lib.dom and with @types/node.
declare function setTimeout(callback: (...args: any[]) => void, ms?: number): number;
