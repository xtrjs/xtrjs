# The XTR language subset

This is the reference for the language you write in `*.xtr.ts` files. It tells you what you can use, what you cannot, and where native code behaves differently from JavaScript.

A `*.xtr.ts` file is ordinary TypeScript, restricted to a subset that has the same meaning in JavaScript and in the Rust code the compiler generates. The same file runs unchanged as JavaScript (in Hermes, Node or a browser) and compiles to native code.

**New to XTR?** Start with the [Quick start](quick-start.md) and [Your first `.xtr.ts` file](your-first-file.md). Come back here when you need the exact rule for something.

## How this page is organised

- **The basics:** [Shape of a file](#shape-of-a-file), [Types](#types), [Numbers](#numbers), [Statements](#statements) and [Closures](#closures).
- **Numbers in detail:** [Operators on `f64`](#operators-on-f64) and [Integers](#integers-i32).
- **Collections and data:** [Typed arrays](#typed-arrays), [Arrays](#arrays-arrayt), [Map and Set](#map-and-set), [Records](#records), [Unions and literal types](#unions-and-literal-types) and [Enums](#enums).
- **Classes and types:** [Classes](#classes), [Generics](#generics) and [undefined and null](#undefined-and-null).
- **Built-ins:** [Strings](#strings), [Dates](#dates), [Intl](#intl-and-locale-dependent-methods), [JSON](#json) and [`console`](#console).
- **Behaviour:** [Async functions](#async-functions), [Errors](#errors), [Names](#names) and [Known differences](#known-differences-between-javascript-and-native).

Within a section, what you write comes first. Details about how it works natively usually come further down, and you can skip them.

Words used on this page:

- **Natively:** in the Rust code of a Release build.
- **The boundary:** the point where values pass between JavaScript and native code.
- **The bridge:** the code that passes them, through JSI (React Native's C++ interface to the JavaScript engine).
- **Host:** measurements "on the host" were taken on a Mac, not on a phone.

## What the compiler checks

The compiler checks every file twice:

1. With the TypeScript checker in strict mode (errors `TSxxxx`).
2. With the subset rules (errors `TSNxxx`, one page each in [errors/](errors/README.md)).

## Shape of a file

This section covers what a file can contain and how its functions are exported.

- At the top level of a file you can write only:
  - **function declarations, record types and classes** (`type P = { … }`, or an `interface` that is a plain list of fields; classes: see [Classes](#classes));
  - **constants** with a number, boolean or string (see [Top-level constants](#top-level-constants));
  - **imports and re-exports of other `*.xtr.ts` files** (see [Imports between files](#imports-between-files)).
- No top-level `let` and no top-level objects (module state, [TSN064](errors/TSN064.md)).
- `export function name(…)` makes the function available to the app (and, natively, as `global.__xtr.name`). Non-exported functions are internal helpers of their file.
- Every parameter and every return type is annotated. Every variable is initialized when declared.
- Exports are named: `export default` is not allowed ([TSN044](errors/TSN044.md)). Babel/Metro rejects it; `xtr compile` currently accepts it (a compiler gap).
- Exported function names are ASCII identifiers ([TSN040](errors/TSN040.md)) and are unique across all the `*.xtr.ts` files of an app ([TSN042](errors/TSN042.md)). Everything else (helpers, records) belongs to its file: two files can each have a `rad` helper or a `Point` record.

### Imports between files

You can split your code into several `*.xtr.ts` files. This section covers what one file can import from another.

A `*.xtr.ts` file can import what another `*.xtr.ts` file exports, with or without the extension:

```ts
// geo.xtr.ts
export type Point = { lat: f64; lon: f64 };
export function haversine(a: Point, b: Point): f64 { … }

// routes.xtr.ts
import { haversine, type Point } from './geo.xtr'; // or './geo.xtr.ts' (Node, Vitest)
export function length(pts: Point[]): f64 { … haversine(pts[i - 1], pts[i]) … }

// stops.xtr.ts
import * as geo from './geo.xtr';
export function nearest(p: geo.Point, …): i32 { … geo.haversine(p, q) … }

// index.xtr.ts: a barrel
export { haversine, type Point } from './geo.xtr';
export * from './routes.xtr';
```

- **Natively** all the files are one Rust crate (one `lib.rs`): a call to an imported function is a plain Rust call, exactly the code of a call to a function of the same file (inlined across files like any other; [measured](measurements/imports-2026-12-13.md): the same Rust and the same time), and an imported record, union or class is the same Rust type.
  - Nothing crosses the JSI boundary between two `*.xtr.ts` files.
  - The writable array parameters and the functions that throw are deduced across files too (`routes` calling `geo`'s `scale(v, k)` writes `v` in place, as in JavaScript).
- **What can be imported**: exported functions (also `async` ones), records (`type` or `interface`), unions and literal types (`type Shape = { kind: 'c'; … } | …`, `type Mode = 'a' | 'b'`), [top-level constants](#top-level-constants), [enums](#enums), [exported classes](#exported-classes-state-across-calls) and custom error classes (thrown in one file, caught with `instanceof` in another).
  - By name, also renamed (`import { haversine as dist }`, a class too) and with `import type`; or the whole file with `import * as geo`, used as `geo.f(…)`, `geo.T`, `geo.K`.
- **`import * as geo`** is rewritten before compiling into named imports (`geo.f` becomes an imported `geo_f`, the same length, so every position and error stays where it is written, with the name `geo.f` in the message).
  - The namespace is only used as `geo.name`: as a value (`const g = geo`) it is [TSN101](errors/TSN101.md), because natively there is no object with the exports of a module.
  - In JavaScript it is the usual namespace import.
- **Re-exports**: `export { f, type T } from './geo.xtr'` (also renamed, `export { f as g } from`), `export * from './geo.xtr'`, and `export { f }` of a name the file imported.
  - A re-exported name is the same function, type or class as in the file that declares it: natively it is still `global.__xtr.f` (the name in the declaring file), and in JavaScript it is the export of the declaring module (native or JavaScript, as that module chose).
  - A type is re-exported with `type` (`export { type T } from`, `export type { T }`, [TSN044](errors/TSN044.md)): Babel and Node remove types one file at a time, and without `type` the JavaScript would re-export a name that does not exist.
  - `export { f }` of a function declared in the same file is TSN044 too (put `export` on the declaration: that is what makes it native).
  - `export * as geo from` is not supported yet (TSN101).
- **Which functions are native exports** does not change: every `export function` of a `*.xtr.ts` file (and every public member of an exported class) is in `global.__xtr`, whether the app imports it or only another `*.xtr.ts` file does (that is how its file's JavaScript can call the native one when it falls back, and how a fallback stays per file). Re-exports add nothing to `global.__xtr`.
- **Only from `*.xtr.ts` files** ([TSN100](errors/TSN100.md); the one exception is what a [store](#stores-exported-classes-that-notify) imports from `xtrjs/store`): another module (a `.ts` file, a package, `react-native`) exists only in JavaScript.
  - That includes `import type` from a plain `.ts` file: the native layout of a type comes from its declaration, and the run-time check that picks native or JavaScript code (next points) can only follow `*.xtr.ts` files, so a change in that `.ts` file could leave native code built for the old type.
  - Declare shared types in a `*.xtr.ts` file (a plain `.ts` file can `import type` from it).
  - `import x = require(…)` is TSN100 too.
  - A default import is a TypeScript error (TS1192): a `*.xtr.ts` file has only named exports.
  - The imports and re-exports cannot form a cycle (TSN100): move what two files share into a third one.
- **Not yet** ([TSN101](errors/TSN101.md)): generic functions and records (each file makes its own copies for the types it uses), a class extending a class of another file (TSN006), `export * as`.
- **Names are per file.** A helper or a record that is not exported belongs to its file: another file can declare one with the same name (natively it gets another Rust name, `tsn_m<k>_<name>`).
  - Exported functions keep their name, because it is also the name in `global.__xtr` and the C symbol `xtr_<name>`: two files cannot export the same function name ([TSN042](errors/TSN042.md)).
  - Class names are shared by all the files ([TSN006](errors/TSN006.md)).
- **Native or JavaScript, per file and its imports.** In a Release build each exported function is native only if the native library was built from the same version of its file **and of every `*.xtr.ts` file it imports or re-exports, directly or not** (the wrapper mixes the fingerprints of the file and of its imports; `xtr build` records the same mix).
  - If `geo.xtr.ts` changed after the build, `geo` and every file that imports it use JavaScript (a native `length` would call the old `haversine`); a file that only `routes` imports changing does not affect `geo`.

  A file that runs as JavaScript still calls the native exports of the files it imports, which give the same results. A file with [exported classes](#exported-classes-state-across-calls) goes native or JavaScript as a whole (classes included), with the same mixed fingerprint.

  The fingerprint of a file that declares [stores](store.md) also covers the version of the rules that give a store the shape `persist` saves (the rest of the shape comes from the file and the files it imports, already in the mix): a compiler whose rules describe a store differently makes it JavaScript, as a changed file does; a file without stores keeps the fingerprint of its text.

  A file that imports a class (by name, through a barrel or with `import * as` of a file that exports one) gets its instances in its native code, so it uses native code only if the class's module does too (each module exports a hidden flag, `__xtrN`, next to its fingerprint): with the same fingerprints both are native or both JavaScript, and an instance never meets code of the other kind.
- The Metro bundle gains, per `*.xtr.ts` import or re-export, an import of the hidden exports `__xtrH` (the fingerprint) and `__xtrN`, also for `import type`, so the imported file is always in the bundle.

### Top-level constants

You can declare constants at the top level of a file.

A top-level `const` with a number, a boolean or a string works as in JavaScript, also exported and imported:

```ts
const R = 6371000;          // f64 (a literal without a type is an f64)
const N: i32 = 64;
const TAU = 2 * Math.PI;
export const UNIT = 'm';
```

- **Values** ([TSN102](errors/TSN102.md) otherwise): literals, constants declared before, `NaN`, `Infinity`, the `Math` and `Number` constants, and for `f64` a negation and `+ - * /` of those.
  - These give the same bits computed by Rust when it builds the app and by JavaScript when it loads the module.
  - Calls (`Math.sqrt(2)`), `**` and string concatenation are not supported yet: the math library of the build machine could differ from the device's in the last bit.
- **Natively** a number or a boolean is a Rust `const`; a function that reads a constant declares it as a local at its start (`let R: f64 = tsn_c_R;`), and a string constant is created there from its literal (one small allocation per call that uses it).
- **Objects are module state** ([TSN064](errors/TSN064.md)): `const xs = [1, 2]`, `const m = new Map()`, `const d = new Date()`, a record: JavaScript code could change them, and native code would keep its own copy.

## Types

This table shows each type you can use and what it becomes in JavaScript and in Rust.

| type | JavaScript | Rust | notes |
|---|---|---|---|
| `number` (or `f64`, the same type) | `number` | `f64` | IEEE 754 double, identical in both; see [Numbers](#numbers) |
| `i32` | `number` (an integer in range) | `i32` | optional; see [Integers](#integers-i32) |
| `boolean` | `boolean` | `bool` | |
| `string` | `string` | `TsnStr` (UTF-16 code units, shared, copy on write) | see [Strings](#strings) |
| `Float64Array` | `Float64Array` | `&[f64]` (parameter), `Vec<f64>` (local, return) | fixed length; elements are `f64` |
| `Float32Array` | `Float32Array` | `&[f32]` / `Vec<f32>` | elements read as `f64` |
| `Int32Array`, `Int16Array`, `Int8Array` | the same | `&[i32]` / `&[i16]` / `&[i8]`… | elements read as `i32` |
| `Uint32Array` | `Uint32Array` | `&[u32]` / `Vec<u32>` | elements read as `f64` (up to 2^32 − 1) |
| `Uint16Array`, `Uint8Array`, `Uint8ClampedArray` | the same | `&[u16]` / `&[u8]` / `&[u8]` | elements read as `i32` |
| a record (`type P = { x: f64; … }`) | a plain object | `struct P` (by value) | see [Records](#records) |
| `Array<T>`, `T[]`, `ReadonlyArray<T>` | `Array` | `&[T]` (parameter), `Vec<T>` (local, return) | growable; `T` is a number, `boolean`, `string`, a record or another array; see [Arrays](#arrays-arrayt) |
| `Map<K, V>`, `Set<T>` | `Map`, `Set` | `TsnMap<K, V>`, `TsnSet<T>` | keys numbers, `boolean` or `string`; see [Map and Set](#map-and-set) |
| literal types and their unions (`'bus' \| 'train'`, `1 \| -1`) | a string, a number, a boolean | `TsnStr`, `f64`, `bool` | see [Unions and literal types](#unions-and-literal-types) |
| a discriminated union of records (`{ kind: 'a'; … } \| { kind: 'b'; … }`) | one of the objects | `enum` with one variant per record | see [Unions and literal types](#unions-and-literal-types) |
| an `enum` (numeric or of strings) | the enum object (Babel's) and its members, numbers or strings | `f64` (or `i32` where one is expected) or `TsnStr` literals; no object | see [Enums](#enums) |
| a tuple (`[number, number]`, `readonly [string, i32]`) | an `Array` of that length | a Rust tuple `(f64, f64,)` | see [Tuples](#tuples) |
| `T \| undefined`, `T \| null`, `T \| null \| undefined` | `undefined`, `null` or a `T` | `Option<T>`, `TsnNu<T>` (the three states) | `T` is any of the types above except typed arrays; see [undefined and null](#undefined-and-null) |
| `Intl.NumberFormat`, `Intl.DateTimeFormat`, `Intl.Collator` | the same | `TsnIntl` (a reference) | locals, parameters, results and class fields; see [Intl](#intl-and-locale-dependent-methods) |
| `void` | `undefined` | `()` | return type only |

`i32` and `f64` are declared by the prelude (`xtrjs/types/prelude.d.ts`) as aliases of `number`, plus two conversion functions:

- `f64(x)`: converts an `i32` to `f64` (exact). Rarely needed: an `i32` is converted to a number wherever one is expected.
- `i32(x)`: converts an `f64` to `i32`: truncates toward zero, saturates at the `i32` limits, and `NaN` becomes `0` (like Rust's `as`).

**Outside `*.xtr.ts` files.** The prelude is referenced from `tsconfig.json`, so TypeScript sees `i32` and `f64` in every file of the app.

- **As types** they can be used anywhere (`x: i32`, `Array<f64>`, `type T = typeof i32`): types are erased, and outside a `*.xtr.ts` file they are just `number`.
- **As values** they exist only inside `*.xtr.ts` files (the Babel and Vitest plugins define the two functions in each of those modules). A call such as `i32(x)` in `App.tsx` passes `tsc` but would throw `ReferenceError: i32 is not defined` at run time, so it is rejected at build time with [TSN150](errors/TSN150.md).

The prelude's value names are exactly `i32` and `f64` (its `console` and `setTimeout` declarations describe globals that exist everywhere).

- **Rejected:** any value use that resolves to the prelude's global, such as a call (`i32(x)`, `new f64(…)`), a reference (`const f = i32`, `{ i32 }`, `[f64]`, `i32 as any`) and `typeof i32` in an expression.
- **Not rejected:** types, and a name the file declares itself (a function, variable, parameter or class member named `i32`, or an import such as `import { i32 } from 'xtrjs/runtime'`, which gives the same functions to a normal file). A `declare function i32…` does not count, because it defines nothing.
- **Where it is checked:** `xtrjs/babel` (Metro, Debug and Release bundles, and Jest), the `xtrjs/metro` transformer, `xtrjs/vitest`, and the ESLint rule `xtrjs/no-prelude-outside` in the editor. Files in `node_modules` and `.d.ts` files are not checked.
- **What to write instead,** in a normal file: `Math.trunc(x)` or `x | 0` instead of `i32(x)`, the number itself instead of `f64(x)`, import them from `xtrjs/runtime`, or move the code into a `*.xtr.ts` file.

`number` and `f64` are the same type: write `number`, as in any TypeScript. A numeric literal takes the type of its context; without a context it is a `number`. `NaN` and `Infinity` are numbers. How numbers, `i32` and the integers the compiler finds by itself fit together is in [Numbers](#numbers).

**Generics.** Generic functions, classes and records of the file (`function id<T>(x: T): T`, `class Stack<T>`, `type Pair<A, B>`) are compiled to one copy per type, see [Generics](#generics).

**Rejected.** Anything else is rejected:

- `any` ([TSN001](errors/TSN001.md)), `bigint`, inline object types;
- other generic types of the JavaScript library (`WeakMap<K, V>`…);
- unions other than those of [Unions and literal types](#unions-and-literal-types) and `T | undefined`, `T | null` and `T | null | undefined` (a mixed union such as `f64 | string` is [TSN120](errors/TSN120.md));
- regular expressions and tagged templates ([TSN008](errors/TSN008.md));
- `Record<K, V>` and index signatures ([TSN011](errors/TSN011.md)): use a `Map` (see [Map and Set](#map-and-set)).

## Numbers

This section covers how `number` behaves and when you need to say how to convert it to an integer.

A `number` is a double, in JavaScript and natively (Rust `f64`), and every operation gives JavaScript's result, bit for bit: `-0`, `NaN`, `Infinity`, `%` (the remainder with the sign of the dividend, `-5 % 3` is `-2`, `5.5 % 2` is `1.5`), `/` (`1 / 0` is `Infinity`, `1 / -0` is `-Infinity`, `0 / 0` is `NaN`).

You do not choose between `i32` and `f64`: write `number`, and `i32` only where you want 32-bit wrapping arithmetic (see [Integers](#integers-i32)).

- **`i32` to `number` is implicit**, because it is exact: an `i32` argument, return value, array element, branch of `?:`, `Math.max(a, b)` operand or generic argument where a number is expected is converted with `as f64`. Arithmetic on `i32` values outside `| 0` and outside a place that requires an `i32` is computed on numbers, as JavaScript does (`const c = b + 1` is a number, even past 2^31).
- **`number` to `i32` is not implicit.** Where an `i32` is required (an `i32` parameter, field or return, the argument of `s.charAt(i)`, `new Float64Array(n)`, `x.toFixed(d)`…) the compiler must prove that the number is an integer in range; otherwise it is [TSN110](errors/TSN110.md).
  - JavaScript would convert it there with rules that change from method to method (truncate, wrap modulo 2^32, or throw a `RangeError`), so the program says which one it wants: `i32(x)` (truncates and saturates), `x | 0` (wraps modulo 2^32, exactly like JavaScript), or an integer the compiler can follow.
- **Integers the compiler can follow.** The compiler uses 64-bit integers internally where it can prove the result is the same double, so loops over numbers cost the same as over `i32`:
  - a `for` counter that starts at an integer, moves by an integer step (`i++`, `i--`, `i += 2`) and is bounded by the condition (`i < a.length`, `i <= n - 1`, `i >= 0` going down), and is not written in the body;
  - a `const` whose value is an integer expression of those (`const j = i + 1`, `const last = a.length - 1`);
  - a `let` only changed by `++`, `--`, `+= 1`, `-= 1` or an integer literal (a counter `c++`): it saturates at ±2^53, where a double also stops changing (`2 ** 53 + 1 === 2 ** 53`), so it is exact for any number of steps.
    - A counter that only goes up (or only down) is stored without the clamp and clamped when read, which is the same value and keeps the loop free of a per-step `min` (a nested `if (a[i] > a[j]) c++` runs as fast as with a wrapping `i32`); with both `++` and `--` every step saturates.

  Sums, differences and products of these (and of `i32` values and `.length`) are exact integers as long as their range stays within ±2^53, which the compiler checks from the ranges; they index arrays directly.

  Any other number index (`a[x]` with `x` a parameter) is checked at run time: a non-negative integer is an index; otherwise JavaScript reads another property (`undefined`), and natively the read gives what JavaScript gives where it is used, like an index out of range (see [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist)).

  `a[x] ?? d` is exact for every `x` (`d` whenever JavaScript gives `undefined`).
- **Bitwise operators on numbers** convert them with JavaScript's `ToInt32` (modulo 2^32, `NaN` and `±Infinity` are `0`): `x | 0`, `x & 0xff`, `h ^ c`, `x >>> 0` give exactly the JavaScript result on any number, and `0xffffffff` is a valid mask. See [Bitwise operators](#bitwise-operators).
- **Truthiness.** A number is false when it is `0`, `-0` or `NaN`; a string when it is empty; an optional (`T | undefined`, `T | null`) when it is `undefined` or `null`, and otherwise by the rule of its type; any object is true.
  - So `if (n)`, `!s`, `while (x)`, `c ? a : b`, `a || b` and `a && b` work as in JavaScript, and `a || b` / `a && b` return the operand JavaScript returns (with short-circuit evaluation): `(m.get(w) || 0) + 1` is a number.
  - A value that can only be an object as a condition, and `||`/`&&` whose sides have different types (`n || 'none'`), are [TSN013](errors/TSN013.md).
  - The ESLint rule `xtrjs/prefer-nullish` warns when the left side of `||` is an optional number or string and suggests `??`, which replaces only `undefined`/`null`.
- **`Map<number, V>` and `Set<number>`** compare keys with SameValueZero, as JavaScript: `0` and `-0` are the same key (stored as `0`, except that Hermes keeps `-0` in `new Set(array)`, and native code does the same: see [Known differences](#known-differences-between-javascript-and-native) for Node), and `NaN` is a key equal to itself.
- **Generics.** A type parameter inferred from numbers is `number`, also when some arguments are `i32` and others are numbers, or when one is a decimal literal (`max(k, 0.5)` with `k: i32`). Only the rules of [Generics](#generics) apply.
- **At the boundary** a `number` is a JavaScript number in both directions. A `number[]` parameter is copied element by element (see [Arrays at the boundary](#arrays-at-the-boundary)); a `Float64Array` is not.

## Statements

This section lists the statements you can use.

The usual TypeScript statements work:

- `const` and `let` (not `var`, [TSN019](errors/TSN019.md));
- `if`/`else`, `for (init; cond; step)`, `while`, `do … while`, `switch`;
- `for … of` over a typed array, an `Array`, a `Map`, a `Set` or a string;
- labeled statements, `break`, `continue` (both with or without a label), `return`;
- `try`/`catch`/`finally` and `throw` (see [Errors](#errors));
- assignments, calls, and `++`/`--`.

**`++` and `--` inside an expression** work too (`xs[i++]`, `c.n++ + 1`, `++r.k`):

- You get the old or the new value as in JavaScript. The variable or field is evaluated once, and the operands of an expression are evaluated left to right like JavaScript.
- They also work on an element of a typed array or of an array of numbers (`a[i]++`, `++a[i]`). JavaScript computes the new value with numbers and stores it with the element's conversion, so `++a[i]` on an `Int8Array` holding `127` stores `-128` and gives `128`, natively too.
- With `noUncheckedIndexedAccess` TypeScript wants `a[i]!++`, which is the same.

**The comma** separates statements in a `for` header (`i++, j--`) or an expression statement. It is not allowed as a value.

**Not supported:**

- `for … in`, and destructuring other than the forms in [Destructuring](#destructuring) and the swap below ([TSN099](errors/TSN099.md));
- throwing anything but an error ([TSN009](errors/TSN009.md));
- `async`/`await` except the forms in [Async functions](#async-functions) ([TSN010](errors/TSN010.md));
- named function expressions and methods used as values ([TSN007](errors/TSN007.md)). Local functions, function values and function types are supported, see [Closures](#closures);
- class expressions and classes inside functions ([TSN006](errors/TSN006.md));
- `this` outside a class, `delete`, `eval` ([TSN005](errors/TSN005.md), [TSN004](errors/TSN004.md), [TSN002](errors/TSN002.md)).

### `switch`

`switch` behaves as in JavaScript.

`switch` works on an `i32`, an `f64`, a `boolean` or a `string`, with JavaScript's semantics:

- The discriminant is evaluated once; then the `case` expressions are evaluated **in order**, and compared with `===`, until one matches (so on an `f64`, `case 0` matches `-0` and `case NaN` never matches). If none matches, execution starts at `default`, wherever it is written.
- From the clause where it starts, execution **falls through** the following clauses, in source order, until a `break` (or `return`, or `continue` of an enclosing loop). `break` inside a `switch` leaves the `switch`, not the loop around it.
- The discriminant and every `case` have the same type ([TSN013](errors/TSN013.md)); `i32` and number values mix as numbers (`case 1.5` on an `i32` never matches, as in JavaScript). On a `string`, `===` compares code units.
- A `case` clause cannot declare a variable directly, because in JavaScript all clauses share one scope ([TSN031](errors/TSN031.md)): wrap the clause in braces, `case 2: { const t: i32 = …; break; }`.

Natively it is a labeled Rust block: the index of the clause where execution starts is computed first (an `if … else if …` chain over the `case` values, lazily, like JavaScript), then each clause runs if its index is ≥ that one. A function whose last statement is a `switch` that returns in every clause (with a `default`) needs no `return` after it, as in TypeScript.

### `do … while`, `for … of` and labels

These loops and labels work as in JavaScript.

- **`do { … } while (c)`** runs the body at least once; `continue` jumps to the condition, as in JavaScript.
- **`for (const v of a)`** (or `let v`) iterates over a typed array (also an `Array`, a `Map`, a `Set` or a string, see their sections); for a typed array, `v` takes the element type (TypeScript does not allow annotating it).
  - Like the JavaScript array iterator, each step reads the current length and the current element, so writes to `a` in the body are seen by later steps.
  - If `a` is an expression (`for (const v of make(n))`) it is evaluated once.
  - The body cannot assign a new array to the variable it iterates over ([TSN032](errors/TSN032.md)): the JavaScript iterator would keep the old array.
  - `for (v of a)` with an existing variable is not supported ([TSN099](errors/TSN099.md)).
- **`for (const c of s)`** over a `string` gives its code points, as JavaScript's string iterator: a surrogate pair (`'😀'`) is one step with a two-unit string, a lone surrogate is a step of its own.
  - `c` is a `string`.
  - The loop iterates the string it started with: reassigning the variable inside does not change it, in JavaScript or natively (strings do not change).
- **Labels.** `outer: for (…)` (or `while`, `do`, `for … of`, `switch`) can be the target of `break outer` and `continue outer` from nested loops; a label on a block (`blk: { … break blk; … }`) can be the target of `break`. They are Rust labels (`'l: loop`).

### Swapping two variables

`[a, b] = [b, a]` swaps two variables of the same type, and is the only destructuring assignment allowed (declarations: see [Destructuring](#destructuring)). Natively it is `std::mem::swap`: two local arrays swap without copying their elements, which is the usual double buffer of a loop that reads one array and writes the other:

```ts
let prev: Float64Array = new Float64Array(n);
let cur: Float64Array = new Float64Array(n);
for (let k: i32 = 0; k < steps; k++) {
  // … read prev, write cur …
  [prev, cur] = [cur, prev];
}
```

Both sides name the same two variables (different ones, in the opposite order), declared with `let`; array parameters cannot be swapped ([TSN015](errors/TSN015.md)), and both variables have the same type ([TSN013](errors/TSN013.md)).

Any other destructuring assignment (`[a, b] = [c, d]`, `({ x } = p)`, three or more names, elements or fields as targets) gives [TSN099](errors/TSN099.md).

In JavaScript the statement creates a temporary two-element array; Hermes and V8 handle it fine, but it is not free in an interpreter.

### Destructuring

You can take records and arrays apart in a declaration.

A declaration can take fields of a record or elements of an array apart, in a `const`/`let`, in a parameter and in `for … of`:

```ts
const { lat, lon: lo } = stop;            // fields of a record
const { zone = -1 } = stop;               // default: only for an optional field (`zone?: i32`)
const [a, , c] = xs;                      // elements (holes allowed) of an Array or a typed array
const [x, y = 0] = pair;                  // default past the end of the array
function label({ name, id }: Stop): string { … }
for (const { lat, lon } of stops) { … }   // also `for (const [a, b] of pairs)`, over an Array
```

- **Each name is a new variable with a copy**: numbers, booleans and strings.
  - A field or an element that is an object (an array, a record, a `Map`…) would be in JavaScript the same object that stays inside, natively a copy: [TSN017](errors/TSN017.md); read it in place (`p.items`), or name it in its own declaration (`const items = p.items`), which is the same object, as in JavaScript (see [A local that names a part](#a-local-that-names-a-part)).
- **Evaluated once**: the value on the right is read once, and the names are bound left to right, as in JavaScript.
- **An element past the end** without a default is `undefined` in JavaScript.
  - Natively it is `undefined` too when the element type allows it; otherwise it throws a catchable `TypeError` (`XTR: destructuring past the end: b is undefined (file.xtr.ts:12)`, see [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist)).
  - Check the length first, or give a default (`const [x = 0] = xs`).
- **Not yet** ([TSN099](errors/TSN099.md)): rest (`const { a, ...rest } = p`, `[x, ...xs]`), nested patterns (`{ p: { x } }`), a default on a field that cannot be `undefined`, a destructured parameter with a default value, and destructuring of a `Map` or `Set` element other than `for (const [k, v] of m)`.

### Rest parameters and spread arguments

A function can take a variable number of arguments.

```ts
function sum(...xs: f64[]): f64 { let s = 0; for (const x of xs) s += x; return s; }
export function label(sep: string, ...parts: string[]): string { return parts.join(sep); }

sum(1, 2, 3);                 // xs = [1, 2, 3]
sum(a, ...bs, ...ta, 4);      // the Array [a, ...bs, ...ta, 4]
Math.max(...xs);              // also Math.min, Math.hypot, push
```

- **Rest parameters** (`...xs: T[]`, the last parameter, with a type annotation: [TSN012](errors/TSN012.md); an `Array` type: [TSN011](errors/TSN011.md)) in top-level, local, generic, async and exported functions. Inside the function `xs` is an ordinary `Array<T>` parameter: a new Array each call, which the function can change (`xs.push(v)`, `xs.sort()`); the caller never sees it.
- **The call** builds the Array from the arguments past the fixed ones, evaluated left to right with the other arguments, as JavaScript does; a spread in it (`...a`) adds the elements of an `Array`, a typed array, a string (one per code point) or a `Map`/`Set` iteration, with the rules of the [array literal](#arrays-arrayt) (spreading a variable of records or arrays is [TSN017](errors/TSN017.md)).
  - When the function does not change its rest parameter and there is no spread, the arguments are passed as a Rust array on the stack, with no allocation: measured on the host, the same cost as a call with fixed parameters.
- **Spreading into fixed parameters** (`f(...pair)` with `f(a, b)`) is [TSN099](errors/TSN099.md): which parameter gets which value depends on the length at run time (and missing ones are `undefined`). Pass the values (`f(pair[0], pair[1])`) or give the function a rest parameter.
- **Exported functions** take the extra arguments one by one from JavaScript (`label(', ', 'a', 'b')`): the module wraps the native function in one with the same `name` and `length` that collects them into an Array for the bridge, which copies it like any [Array argument](#arrays-at-the-boundary).
- **Not yet**: rest parameters in methods and constructors ([TSN099](errors/TSN099.md): take an `xs: T[]` parameter and pass `[a, b, ...c]`), a function with a rest parameter used as a value, and rest elements in function types ([TSN118](errors/TSN118.md)).
- **`Math.max(...xs)`, `Math.min`, `Math.hypot`** take spreads of numbers (arrays, typed arrays, `Map`/`Set` iterations) mixed with plain arguments; `max`/`min` fold over the elements in order without copying them, so `Math.max(...[])` is `-Infinity`, as in JavaScript. Other `Math` functions with a spread are [TSN099](errors/TSN099.md).
- **The argument limit.** Hermes puts every argument of a call on its register stack (128 × 1024 slots) and throws `RangeError: Maximum call stack size exceeded (native stack depth)` when a spread does not fit.
  - Natively a call with a spread throws the same error, with the same message, where Hermes always throws: above 130,991 arguments in all (fixed ones and every spread) for a XTR function (from 130,992 to 131,004 the message is `Maximum call stack size exceeded`, as in Hermes, whose frame for the function no longer fits), above 131,003 for `Math.max`, `Math.min`, `Math.hypot`, `push` and `unshift`, and above 130,994 for `Array.of`.

These are the counts measured in the Hermes of React Native 0.88 and 0.89 with nothing else on the stack, and the check is one comparison (no measurable cost). With more JavaScript on the stack Hermes throws earlier, natively not: see [Known differences](#known-differences-between-javascript-and-native). An array literal `[...a]` has no limit, in Hermes or natively.

For very large arrays pass the array itself (an `xs: T[]` parameter, `f(xs)`) or write a loop (`for (const x of b) a.push(x)`, `let m = -Infinity; for (const x of xs) m = Math.max(m, x)`).

### Conditional operator `?:`

`c ? a : b` works on every type: `c` is a `boolean`, or a number, a string or an optional with JavaScript's truthiness (see [Numbers](#numbers)), and both branches have the same type ([TSN013](errors/TSN013.md)); an `i32` branch and a number branch give a number.

If both branches are literals (`c ? 1 : 0`) they take the type of the context, like a single literal. Only the chosen branch is evaluated, in JavaScript and in Rust (`if c { a } else { b }`), so `i < a.length ? a[i] : NaN` never reads out of bounds.

With arrays, the branches must create a new array (`c ? new Float64Array(n) : make(n)`): a branch that is a variable would be an alias ([TSN017](errors/TSN017.md)).

### Recursion

Your functions can be recursive.

Functions can call themselves and each other (mutual recursion), in any order in the file. Natively each call uses the native stack of the JavaScript thread (an async function, the stack of a worker thread, which is smaller: 512 KB on Apple platforms).

**Too deep.** In JavaScript a recursion that is too deep throws `RangeError: Maximum call stack size exceeded`, which a `catch` can catch.

Natively it throws the same error, with the same class and message, and a XTR `catch` catches it too; uncaught, it reaches the app as that `RangeError` (or rejects the promise of an async export). It never overflows the native stack.

Only the depth differs: see [Known differences](#known-differences-between-javascript-and-native).

**How it works natively.** You can skip the rest of this section.

- **Which functions check.** The compiler builds the call graph of the files (direct calls, methods and their overrides, constructors, getters and setters, local functions, and calls through function values, which may reach any function used as a value) and marks every function that is in a cycle. Only those check the stack: a function that cannot recurse has no check and keeps its plain signature.
- **How.** Natively a recursive function has two halves:
  - The one the rest of the code calls reads the stack limit of the thread (once per thread, from `pthread`: the low end of its stack plus a margin, a quarter of the stack and at most 256 KB, for what runs below the last check: functions that do not recurse, runtime helpers, a `console` call into the engine). It compares the stack pointer with it and calls the other half, which receives the limit in a register.
  - Calls inside the cycle go straight to the other half. Each one counts down a small counter kept in the low bits of the limit, and every 16 levels it compares the stack pointer, in a separate function. A call that returns at once (the base case) pays nothing.
- **Two forms.** A recursive function or method that throws nothing else and has no `try` keeps its plain result natively: when the stack runs out, the error leaves as a Rust unwind (without the panic hook: nothing is printed or reported), and the outer half catches it and returns the `RangeError` as an error value, so to the rest of the code it is a function that can throw ([Errors](#errors)).
  - The others (local functions, functions that throw or catch, async functions) return `Result` inside the cycle too, so that a `try` inside the recursion catches the error in the deepest frame, as in JavaScript.

  A function of one form calls one of the other through its outer half.
- **Cost.** Measured on the host (Apple M1 Pro, release, `node benchmarks/recursion/bench.ts`), ns per recursive call without the check → with it: `fib(30)` 1.18 → 1.23, a walk of an implicit binary tree in a `Float64Array` 5.72 → 5.70, quicksort of 1M numbers 74.5 → 74.1 per element, a recursive method over a tree of instances within the noise of the benchmark, and a 1000-deep mutual recursion 0.20 → 0.35 (both turned into loops by LLVM).
  - Details in [the measurements](measurements/panics-2026-12-13.md).
- **Through a function value.** A function value cannot throw yet ([TSN118](errors/TSN118.md)), but a recursive function that throws nothing else can still be used as one. If the stack runs out below such a call, the error leaves the function value as a Rust unwind, and the call of the value catches it and throws the `RangeError` there, so a XTR `catch` around it catches it, as in JavaScript.

  Only calls of values whose function type a recursive function used as a value also has do this (it costs nothing measurable: 0.95 → 0.94 ns per call in a loop); an argument of such a call that can throw is [TSN118](errors/TSN118.md) (compute it into a local first).

## Closures

You can declare functions inside functions and pass them as values.

Functions can be declared inside functions (`function g() { … }`, `const g = (x: f64): f64 => …`, `const g = function (…) { … }`), and functions are values with function types (`(a: f64, b: f64) => f64`).

```ts
type Op = { name: string; f: (a: f64, b: f64) => f64 };

function adder(k: f64): (x: f64) => f64 {
  return (x) => x + k;
}

function compose(f: (x: f64) => f64, g: (x: f64) => f64): (x: f64) => f64 {
  return (x) => g(f(x));
}

export function run(a: f64): f64 {
  let total: f64 = 0;
  function add(x: f64): void {
    total += x; // writes the variable around it, as in JavaScript
  }
  const ops: Op[] = [{ name: 'sum', f: (x, y) => x + y }];
  add(ops[0].f(a, 2));
  add(compose(adder(5), (x) => Math.sqrt(x))(a));
  return total;
}
```

- **Local functions** (declared in a function and called there, or passed as a callback to an array method) read and write the variables, arrays, records and instances of the function around them exactly as in JavaScript: a change made by the local function is seen outside it and the other way round, it may call itself and other local functions (also before its line: declarations are hoisted), and `this` inside an arrow function in a method is the instance.
  - Calling one before a `let`/`const` it uses has been declared would throw in JavaScript: [TSN117](errors/TSN117.md).
  - A local function that is never used is not compiled (TypeScript still checks it).
- **Function values.** A function-typed parameter, local, record field, class field (`#onClick: (x: f64) => void`), optional (`cb?: () => void`, `if (cb) cb()`) or return value holds a function of the file (`compose(double, adder(1))`), a local function or an arrow function. A built-in such as `Math.sqrt` is not a value yet ([TSN099](errors/TSN099.md)): wrap it, `(x) => Math.sqrt(x)`.
  - Calling it calls that function; a variable that holds a function can be reassigned.
  - Function types take parameters of any type of the language and return any type; optional, default and rest parameters and generic function types are [TSN118](errors/TSN118.md), and so are functions in an `Array` or a `Map` (put them in a record).
  - `===` on functions is [TSN013](errors/TSN013.md).
- **What a function value keeps.** A function value can be called after the function that created it has returned, so it keeps what it uses.
  - A variable that never changes is copied.
  - A number, boolean, string or function variable that changes (written by the function value, by a local function or by the code around it) is **shared** exactly as in JavaScript: the counter `let n = 0; return () => ++n;` works, each call of the function that creates it gets its own `n`, and a change made through the function value is seen outside it and the other way round.
  - A function value that uses an array, a record, a `Map` or a `Set`, or a variable of another type (an instance, an optional, a `Date`) that is reassigned, is [TSN115](errors/TSN115.md); keep shared state in a class instance (shared by reference, like any instance).
  - The variable of a `for (let i = …)` loop has one binding per iteration in JavaScript, so a function created in the body keeps that iteration's value (changing `i` in the body is TSN115); a `let` declared inside the body is a new variable at each iteration, shared or not.
  - A function that can throw an error it does not catch cannot be a value yet, nor one that changes its object parameters ([TSN118](errors/TSN118.md)).
- **The boundary.** Functions do not cross between JavaScript and native code, nor into `async` functions (which may run on a worker thread): an exported function (or a member of an exported class) that takes or returns a function, or a record that holds one, is [TSN116](errors/TSN116.md). Pass data, and keep the functions inside the file.
- **Not supported.** Named function expressions (`function f() {}` used as a value) and methods of a class taken without calling them (`const g = obj.method`), [TSN007](errors/TSN007.md); `Intl` functions taken without calling them (`const f = nf.format`, [TSN033](errors/TSN033.md)); wrap either in an arrow function.
  - Generic local functions and `this` in a local function inside a constructor ([TSN118](errors/TSN118.md)).

**How it works natively.**

A local function becomes a function of the module: the variables it uses are extra parameters (a number or string it reassigns, by `&mut`; arrays, records and instances like any other parameter), so a call costs the same as a call to a top-level function, with no allocation.

A function value is a `TsnFn` (an `Rc<dyn Fn>`): creating one allocates once and copies what it uses; calling one is an indirect call that the optimizer cannot inline.

A `number` counter that the compiler would keep as an integer stays a plain `f64` when a local function or a function value uses it (an inline callback of a library method does not count).

Only a variable shared with a function value and changed lives in a shared cell (`Rc<Cell<T>>` for numbers and booleans, `Rc<RefCell<T>>` for strings and functions), allocated once where it is declared; every read and write of that variable then goes through the cell, also in the code around it.

Measured on the host (Apple Silicon, release, `benchmarks/closures/bench.ts`, 10 M elements):

- Summing `f(a[i])` over an `Int32Array` costs 0.15 ns per element with a direct call or a local function (inlined and vectorized), 1.0 ns through a function value, and 3.1 ns through a function value that adds into a shared variable (the cell is read and written at each call).
- Over a `Float64Array` the first ones all cost 1.0 ns, because the `f64` add, not the call, sets the pace.

A function value that uses an instance and is stored in a field of that same instance (or any cycle through function values and shared cells) is freed by the cycle collection, like a cycle of instances (see [Cycles](#cycles) below).

## Operators on `f64`

`+`, `-`, `*`, `/`, `%`, unary `-`, compound assignments (`+=`, `-=`, `*=`, `/=`, `%=`), comparisons (`<`, `<=`, `>`, `>=`, `===`, `!==`), `**` and `**=` (see [below](#transcendental-functions-and-)), and `Math.abs`, `Math.sqrt`, `Math.min`, `Math.max`.

Results are bit-for-bit the same as JavaScript (including `-0`, `NaN` and infinities, except the bit pattern of a `NaN`: see [Known differences](#known-differences-between-javascript-and-native); `Math.min`/`Math.max` follow JavaScript's rules for `NaN` and `-0`).

**Booleans.** `&&`, `||` and `!` (also on numbers, strings and optionals, with JavaScript's truthiness: see [Numbers](#numbers)), `===`, `!==`, and the assignments `x &&= y` / `x ||= y` (the right side is evaluated only when JavaScript evaluates it). Loose equality (`==`, `!=`) is not allowed ([TSN003](errors/TSN003.md)).

### `Math`

This section lists the `Math` functions and constants you can use.

| | on `f64` | on `i32` | notes |
|---|---|---|---|
| `Math.floor`, `Math.ceil`, `Math.trunc` | IEEE 754 rounding, exact | identity (returns `i32`) | `-0` is kept: `Math.ceil(-0.5)` is `-0` |
| `Math.round` | halves toward +∞ | identity | the same algorithm as Hermes: `Math.round(-0.5)` is `-0`, `Math.round(0.49999999999999994)` is `0`, values ≥ 2^52 are returned as is |
| `Math.sign` | `-1`, `1`, `±0` or `NaN` | `-1`, `0`, `1` (`i32`) | |
| `Math.hypot(a, b, …)` | one or more `f64` | — | see below |
| `Math.min(…)`, `Math.max(…)` | any number of `f64` | any number of `i32` | `i32` only if all arguments are `i32`; mixed, they are numbers; `Math.max()` is `-Infinity`, `Math.min()` is `Infinity` |
| `Math.fround` | rounds to the nearest `float32` (ties to even) | exact conversion, then the same | returns `f64` |
| `Math.clz32` | after JavaScript's `ToUint32` (modulo 2^32; `NaN`, `±Infinity` → 0) | leading zeros of its bits | returns `i32` |
| `Math.random()` | | | uniform in `[0, 1)`; not the same sequence as JavaScript (see [Known differences](#known-differences-between-javascript-and-native)) |
| `Math.abs`, `Math.sqrt`, `Math.imul` | | | as above and in [Integers](#integers-i32) |

Constants (`f64`): `Math.PI`, `Math.E`, `Math.LN2`, `Math.LN10`, `Math.LOG2E`, `Math.LOG10E`, `Math.SQRT2`, `Math.SQRT1_2`.

**`Math.hypot`** is "implementation-approximated" in the JavaScript spec.

Hermes and V8 happen to use the same algorithm (Kahan summation of `(x / max)²`, then `sqrt(sum) * max`; `±Infinity` wins over `NaN`; all zeros give `+0`), and the generated Rust uses exactly that algorithm, so the result is bit-identical to both.

Rust's own `f64::hypot` (the system `libm`) is *not* used: it gives different bits for ordinary inputs.

### Transcendental functions and `**`

These functions also give the device's JavaScript result.

`Math.sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh`, `atanh`, `exp`, `expm1`, `log`, `log1p`, `log2`, `log10`, `cbrt`, `pow`, and the operators `**` and `**=`, all on `f64` (an `i32` argument is [TSN013](errors/TSN013.md): write `f64(x)`).

The JavaScript spec lets each engine approximate these functions its own way, so engines disagree in the last bits.

Hermes calls the C library of the platform (`std::sin`… in `lib/VM/JSLib/MathStdFunctions.def`: `libsystem_m` on iOS, bionic's `libm` on Android).

The generated Rust calls **the same C symbols**, so on a given device the native result is the Hermes result, bit for bit.

**Node and Jest differ in the last bits.** V8 ships its own math library (a port of fdlibm), so the JavaScript version of a file run in Node or Jest can give a different last bit than the device: measured on a Mac against `libsystem_m`, about 9 % of the results differ, by at most 2 ULP (mostly `tan` and `atan2`).

Compare transcendental results in Jest with a tolerance, not with `===`. See [Known differences](#known-differences-between-javascript-and-native).

**How it works natively.**

- Each call goes through an opaque function pointer (`std::hint::black_box(sin as unsafe extern "C" fn(f64) -> f64)(x)`).
  - Without it LLVM recognizes `sin`, `pow`… by name and may compute a call with literal arguments at build time with the build machine's math library (measured: a direct `sin(1.0)` disappears from the release binary), rewrite `pow(x, 2)` as `x * x`, or merge `sin` and `cos` into one `sincos` call.
  - Rust's own `f64::sin`… are LLVM intrinsics with the same problem, and are not used.
- `Math.pow` and `**` add Hermes's special cases (`expOp`) on top of C `pow`: an exponent `NaN` gives `NaN`, an exponent `±0` gives `1`, and `(±1) ** ±Infinity` is `NaN` (C says `1`).
- The tests check that the release binary still calls `sin`, `pow`… of the system library, also with literal arguments, and that every result has the same bits as a C program calling that library (`tests/transcendental.test.ts`).

**Measured on devices.** `tests/fixtures/transcendental.ts` has `deviceCheck(out)`, which fills a `Float64Array` of `deviceCheckSize()` (1408) values: every function over a fixed grid of inputs, without `Math.random`.

Run in Release in Hermes (its JavaScript version) and natively, on the iOS simulator (iPhone 18 Pro Max, iOS 27.0) and on the Android emulator (Pixel 10, arm64): **0 different values** on both, and also 0 over the 64 × 64 grid of `Math.atan2`, `Math.pow`, `**` and `**=` (4096 pairs each) and over literal calls (`Math.sin(1)`, `Math.pow(2, 0.5)`, `10 ** -2`…).

In this check the `NaN`s also had the same bits on both sides (`0x7ff8000000000000`, all of them from the math library).

- **Android: `libm` is linked before the Rust code.** The Rust static library brings `compiler_builtins`, which on the Android targets defines a weak `cbrt` of its own (a port of a different libm).
  - Linked after it, `libm.so` came too late: `libxtr.so` used that `cbrt` instead of bionic's, and `Math.cbrt` differed from Hermes in the last bit for 8 of its 64 inputs.
  - The `CMakeLists.txt` of the Android library now links `m` before `libxtr_app.a`, and `libxtr.so` imports all 21 functions from bionic (`U cbrt@LIBC`…, checked with `llvm-nm` on the APK and in `tests/android-build.test.ts`).
  - On iOS the Rust code defines none of them: the app imports `_cbrt`, `_sin`… from the system.
- **Hermes itself on Android.** `libhermesvm.so` imports the same 21 symbols from bionic's `libm` (`U sin@LIBC`…), so the device's library is the one both sides use.
  - `hermesc` does not fold `Math.*` calls (`Math` is a global that could be replaced), but it does fold `**` and `**=` when both operands are constants it can see (literals, `const` locals), with the build machine's `pow`: see [Known differences](#known-differences-between-javascript-and-native).

### `Number` and the other numeric built-ins

All give the same result as JavaScript:

- **Constants** (`f64`): `Number.EPSILON`, `Number.MAX_VALUE`, `Number.MIN_VALUE` (the smallest subnormal, `5e-324`, not Rust's `f64::MIN_POSITIVE`), `Number.MAX_SAFE_INTEGER`, `Number.MIN_SAFE_INTEGER`, `Number.POSITIVE_INFINITY`, `Number.NEGATIVE_INFINITY`, `Number.NaN`.
- **Predicates** (`boolean`): `Number.isNaN`, `Number.isFinite`, `Number.isInteger`, `Number.isSafeInteger`, and the globals `isNaN`, `isFinite`.
  - They take an `f64` or an `i32` (on an `i32` the answer is fixed, but the argument is still evaluated).
  - The globals never coerce (a `string` argument is a TypeScript error), so they are the same as the `Number.` versions.
- **`Number(x)`** of an `i32` is `f64(x)`, of a `boolean` is `1` or `0`, of an `f64` is `x`, of a `string` is JavaScript's StringToNumber (see [Strings](#strings)); `Number()` is `0`.
- **`Boolean(x)`** of a number is `false` for `0`, `-0` and `NaN`; of a `boolean` it is `x`; `Boolean()` is `false`. On an array or a record it is [TSN013](errors/TSN013.md) (always `true` in JavaScript).
- **`Object.is(a, b)`** on two `f64` is SameValue: like `===`, but `NaN` is `NaN` and `0` is not `-0`. On `i32` or `boolean` it is `===`. Arrays and records are [TSN013](errors/TSN013.md) (JavaScript compares identity).

`parseFloat`, `parseInt`, `Number.parseFloat`, `Number.parseInt` and the `Number.prototype` methods (`toString`, `toFixed`, `toExponential`, `toPrecision`) are in [Strings](#strings).

## Integers (`i32`)

`i32` is optional: plain `number` code gets its integers from the compiler (see [Numbers](#numbers)). Write `i32` when you want 32-bit arithmetic that wraps around (hashes, random number generators, pixel math).

In JavaScript an `i32` is just a `number`, so `a + b` can leave the 32-bit range while Rust would wrap around.

Where an `i32` result is required, the compiler only accepts the forms that already give exactly the Rust result in JavaScript (the asm.js style), and rejects the ambiguous ones; anywhere else the arithmetic is on numbers, exactly like JavaScript:

| operation | write | Rust | otherwise |
|---|---|---|---|
| add, subtract | `(a + b) \| 0`, `(a - b) \| 0`; as an index (`a[i - 1]`), in a comparison (`i < n - 1`) or as a number also without `\| 0` | `wrapping_add`, `wrapping_sub`; elsewhere the exact sum, as JavaScript | [TSN021](errors/TSN021.md) |
| multiply | `Math.imul(a, b)` | `wrapping_mul` | [TSN022](errors/TSN022.md) |
| divide, remainder | `(a / b) \| 0`, `(a % b) \| 0` | division by zero gives `0`; `MIN / -1` gives `MIN` | [TSN023](errors/TSN023.md) |
| negate | `(-x) \| 0` | `wrapping_neg` | [TSN024](errors/TSN024.md) |
| absolute value | `Math.abs(x) \| 0` | `wrapping_abs` | [TSN025](errors/TSN025.md) |
| number → i32 | `i32(x)` (saturates) or `x \| 0` (modulo 2^32, like JavaScript) | `as i32`; `x \| 0`: JavaScript's `ToInt32` | [TSN110](errors/TSN110.md) |
| compound assignment | `x = (x + y) \| 0`, `x = Math.imul(x, y)`… (`&=`, `\|=`, `^=`, `<<=`, `>>=` are allowed) | | [TSN027](errors/TSN027.md) |

- Inside one `| 0` you can chain `+`, `-`, negation and `Math.abs`: `(a + b - c) | 0`. Arithmetic modulo 2^32 gives the same result wrapping at each step (Rust) or truncating the exact total once (JavaScript).
- A division must be directly under its `| 0` when the result must stay an `i32` in Rust: `(a / b + 1) | 0` is rejected there ([TSN023](errors/TSN023.md)); as a number, `(a / b + 1) | 0` is the exact `ToInt32` of the number, like JavaScript.
- `x | 0` on an `i32` is the identity and is allowed.
- Comparisons, `Math.min`/`Math.max` and `++`/`--` work on `i32` as usual.
- Integer literals used as `i32` must fit in 32 bits ([TSN014](errors/TSN014.md)).

### Bitwise operators

These are the operators that work on the bits of a number.

`&`, `|`, `^`, `~`, `<<`, `>>` and `>>>` work on `i32` and give exactly the JavaScript result, because JavaScript itself converts their operands to 32-bit integers:

| operator | Rust | notes |
|---|---|---|
| `a & b`, `a \| b`, `a ^ b` | `&`, `\|`, `^` | |
| `~a` | `!a` | |
| `a << n`, `a >> n` | `wrapping_shl`, `wrapping_shr` | the count is taken `& 31`, like JavaScript (`1 << 33` is `2`, `1 << -1` is `MIN`) |
| `a >>> n` | `(a as u32) >> n` | an **`f64`**: see below |

- **Operands.** Each operand of a bitwise operator is converted by JavaScript modulo 2^32 (`ToInt32`), exactly like the left side of `| 0`, so the same chains are accepted there: `(a + b) & 0xff`, `(a - b) << 3`, `(a / b) >> 1`.
  - A number operand gets the same conversion natively (`tsn_to_int32`: truncate, then modulo 2^32; `NaN` and `±Infinity` give `0`), so `x | 0`, `x & 1` or `~x` on any number is exact.
  - Note that `i32(x)` is a different conversion (it saturates).
- **`>>>`** gives an *unsigned* 32-bit value (`-1 >>> 0` is `4294967295`), which does not fit in `i32`.
  - So `a >>> b` is an `f64` holding that exact value (the usual `h >>> 0` at the end of a hash).
  - To keep working with its bits as an `i32` write `(a >>> b) | 0`, or use it as the operand of another bitwise operator (`(a >>> 3) & 7`).
  - Using it directly where an `i32` is expected is [TSN013](errors/TSN013.md).
- **Compound forms** `&=`, `|=`, `^=`, `<<=`, `>>=` work on `i32` variables, `Int32Array` elements and local record fields; on a number variable or a `Float32Array`/`Float64Array` element all of them, `>>>=` included, store the JavaScript result as a number. `>>>=` on an `i32` is rejected ([TSN027](errors/TSN027.md)): write `x = (x >>> y) | 0`.
- A literal that does not fit in 32 bits (`0xffffffff`) is a number, and `a & 0xffffffff` converts it with `ToInt32` like JavaScript (it is `-1`).
- Unary `+` is the identity on `f64` and `i32`.

## Typed arrays

Typed arrays are the arrays for bulk numeric data, because JSI can read a typed array without copying it:

- a parameter is the caller's memory;
- a returned one becomes the `ArrayBuffer` of a new typed array, about 1 ns per element.

An [`Array<T>`](#arrays-arrayt), in contrast, is copied element by element on every call.

All nine number typed arrays are supported: `Float64Array`, `Float32Array`, `Int32Array`, `Int16Array`, `Int8Array`, `Uint32Array`, `Uint16Array`, `Uint8Array` and `Uint8ClampedArray` (`BigInt64Array`/`BigUint64Array` are out with `BigInt`).

- **Create** them with `new T(n)` (`n: i32` zeros; a negative length throws a `RangeError`, natively too, which a `catch` can catch: see [Errors](#errors)), `new T()` (empty), `new T(other)` (a copy of another typed array, converting each element), `new T([1, 2, 3])` or `T.of(1, 2, 3)` (from values), `T.from(other)` / `T.from([…])`. They have a fixed length.
- **Read** `.length` and `.byteLength` (`i32`), `T.BYTES_PER_ELEMENT` and `a.BYTES_PER_ELEMENT`, and elements by index. A read gives the element's JavaScript value: an `f64` for `Float64Array`, `Float32Array` (widened exactly) and `Uint32Array` (its values go up to 2^32 − 1, which does not fit in `i32`), an `i32` for the others.
- **Write** elements by index (out of range, see [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist)), with the conversion JavaScript applies when it stores a number into that array type:

  | array | stores an `f64` `x` as | stores an `i32` as |
  |---|---|---|
  | `Float64Array` | `x` | `k as f64` (exact) |
  | `Float32Array` | `x` rounded to the nearest `float32`, ties to even (`Math.fround`) | — (TSN013) |
  | `Int32Array`, `Int16Array`, `Int8Array`, `Uint32Array`, `Uint16Array`, `Uint8Array` | `ToInt32(x)` (truncate, modulo 2^32; `NaN` and `±Infinity` give `0`), then modulo 2^n: `Uint8Array` stores `300` as `44` and `-1` as `255` | modulo 2^n |
  | `Uint8ClampedArray` | `0` for `NaN` and negatives, `255` from `255` up, otherwise rounded to the nearest integer with **ties to even** (`2.5` → `2`, `3.5` → `4`; not `Math.round`) | clamped to `[0, 255]` |

  Rust's `as` from a float saturates, so the generated code implements JavaScript's conversions explicitly; the tests compare every array type against Node over limits, ties, `NaN`, infinities and `-0`.
- **Compound assignment** on an element (`a[i] += x`, `-=`, `*=`, `/=`, `%=`, `**=`) is computed like JavaScript: with numbers (`f64`), then stored with the conversion above.
  - On integer arrays `x` may be an `i32` or an `f64`.
  - The bitwise forms (`&=`, `|=`, `^=`, `<<=`, `>>=`, `>>>=`) work on integer arrays (`>>>=` not on `Int32Array`, [TSN027](errors/TSN027.md)).
- **`Uint32Array` and bitwise operators.** An element of a `Uint32Array` is an `f64`, but as an operand of a bitwise operator (or of `| 0`) JavaScript converts it with `ToInt32`, which keeps its 32 bits: `(h ^ u[i]) | 0` and `u[i] & 0xff` are accepted and exact.
- Pass arrays to functions and return a local array. Array parameters can be written in place: see below. They cannot be reassigned ([TSN015](errors/TSN015.md)).
- No copying or aliasing: a parameter cannot be stored or returned, and a local stored somewhere else (`const b = a`, `{ xs: a }`) moves: `a` cannot be used afterwards ([TSN017](errors/TSN017.md)). A local can name a typed array that is a field (`const xs = r.xs`, see [A local that names a part](#a-local-that-names-a-part)).
- Not available: an array literal where a typed array is expected (`const w: Float64Array = [1, 2]`: a literal is an `Array`, [TSN028](errors/TSN028.md)), `push` ([TSN029](errors/TSN029.md); use an `Array<T>`), views over an `ArrayBuffer` (`new T(buffer, offset, length)`, [TSN030](errors/TSN030.md)), negative literal indices ([TSN018](errors/TSN018.md)).

### Methods

Typed arrays have the usual methods.

The methods of `%TypedArray%.prototype` give the JavaScript result, with JavaScript's index rules (a negative `start`/`end` counts from the end, everything is clamped to the length; index arguments are `i32`):

| method | notes |
|---|---|
| `a.fill(v, start?, end?)` | `v` converted once like a store. |
| `a.slice(start?, end?)` | A new array (a copy). |
| `a.subarray(start?, end?)` | A **view**: the same memory as `a`, as in JavaScript. Only directly as the receiver of a method (`a.subarray(1, 3).fill(0)`, `a.subarray(n).indexOf(x)`), as the iterable of a `for … of`, as the source of `set`, or as a function argument (`scale(a.subarray(2))`, which writes into `a` if `scale` writes its parameter). Stored in a variable or returned it would be an alias: [TSN017](errors/TSN017.md); use `slice` to copy. |
| `a.set(source, offset?)` | `source` is a typed array (any element type, each value converted), a view, or an array literal (`a.set([1, 2], k)`). The same array as source (`a.set(a.subarray(0, 3), 2)`) works as in JavaScript (as if the source were copied first). A source that does not fit from `offset` throws a `RangeError` (natively too). |
| `a.copyWithin(target, start, end?)` | |
| `a.indexOf(x, from?)`, `a.lastIndexOf(x, from?)` | `===`: never finds `NaN`; `-0` finds `0`. `x` is a number (on integer arrays it may be an `f64`: `Int8Array.indexOf(1.5)` is `-1`). |
| `a.includes(x, from?)` | SameValueZero: finds `NaN` (in a float array), `-0` finds `0`. |
| `a.reverse()` | In place. |
| `a.sort()` | In place, numeric order, `-0` before `+0`, every `NaN` last (as the spec; natively not Rust's `total_cmp`, which puts negative `NaN`s first). |
| `a.at(i)` | A negative `i` counts from the end. Out of range it is `undefined` (the type is `T \| undefined`, see [undefined and null](#undefined-and-null)): `a.at(i) ?? 0`, or `a.at(i)!` when it is always in range (if not, a catchable `TypeError`, see [Non-null assertions](#non-null-assertions--and-elements-that-may-not-exist)). |
| `a.keys()`, `a.entries()`, `a.values()` | Only as the iterable of a `for … of`: `for (const i of a.keys())`, `for (const [i, v] of a.entries())`. |

`fill`, `reverse`, `sort` and `copyWithin` return the array itself: use them as statements (`a.sort();`).

As a value they are allowed only on a new array (`return new Float64Array(n).fill(1);`); on a variable the result would be an alias ([TSN017](errors/TSN017.md)). `set` returns `undefined`.

`join(sep)` and `toString()` give the same text as JavaScript (each element with `Number::toString`); `toLocaleString` depends on the locale ([TSN099](errors/TSN099.md)); `toSorted`, `toReversed` and `with` are not implemented by Hermes on typed arrays (React Native 0.88/0.89; [TSN099](errors/TSN099.md)): copy with `slice()` first.

### Callbacks

Many methods take a function as an argument.

`forEach`, `map`, `filter`, `reduce`, `reduceRight`, `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`, `sort(cmp)` and `T.from(source, mapFn)` take a callback: an arrow function or a function expression written as the argument, or the name of a function of the file.

```ts
export function normalize(v: Float64Array): Float64Array {
  const total: f64 = v.reduce((s, x) => s + x, 0);
  return v.filter((x) => x > 0).map((x, i) => x / total + f64(i) * 0);
}
```

- **Parameters.** The callback receives `(value, index)` (`reduce`: `(accumulator, value, index)`; a comparator: `(a, b)`), with the element's value type (`f64` or `i32`, see above) and an `i32` index.
  - Parameters may be annotated (with the same types) or not; fewer parameters are fine.
  - The third argument of JavaScript (the array itself) is not passed: use the array's variable ([TSN099](errors/TSN099.md)).
- **Results.** A predicate (`filter`, `some`, `every`, `find*`) returns a `boolean`; `map`/`from` return a number, stored like an element write (an `f64` into an `Int8Array` is converted with `ToInt8`); `reduce` returns its accumulator, a number, a boolean or a record whose type comes from the initial value, the context or the annotation of the first parameter (`(acc: MinMax, v) => …`).
  - A comparator returns a number; `a - b` between `i32` values is computed in `f64`, exact as in JavaScript.
- **Every path returns.** A callback that can end without `return` where a value is expected is [TSN013](errors/TSN013.md): JavaScript would give `undefined`. A predicate that ends without `return` is `false`, as in JavaScript.
- **Natively** the callback is compiled into the loop of the method, at each call: no closure object, no allocation, no dynamic call. `return` leaves the callback, not the enclosing function.
- **Outer variables.** A callback reads and writes the variables, arrays and records around it exactly as in JavaScript: it runs the same number of times, in the same order (`let s: f64 = 0; a.forEach((v) => { s += v; });`).
  - The array being iterated can be written too; like JavaScript, `map`, `forEach`, `reduce`… read each element when they reach it (`from` reads all the source values first).
  - The exception is a **sort comparator**: how many times it is called, and with which pairs, depends on the engine, so it cannot write variables declared outside it ([TSN034](errors/TSN034.md)).
- **`sort(cmp)`** sorts a copy of the values and writes them back, like the specification. Natively it is a stable merge sort that never fails: Rust's own `sort_by` may panic when the comparator is not a total order. A `NaN` result counts as `0`.
- **Local functions and function values.** The callback can also be the name of a local function (`xs.forEach(add)`), compiled the same way, or a variable or parameter that holds a function (`xs.map(f)`), called through it; see [Closures](#closures). A sort comparator cannot write variables declared outside it through a local function either ([TSN034](errors/TSN034.md)).
- `a.find(cb)` and `a.findLast(cb)` give `undefined` when nothing matches, natively too (`T | undefined`): `a.find(cb) ?? -1`, or `a.find(cb)!` when there is always a match (if not, a catchable `TypeError`: see [Non-null assertions](#non-null-assertions--and-elements-that-may-not-exist)).

### In-place arrays (writable parameters)

A function can fill or change an array that the caller passes in.

A function can write the elements of an array it receives, and the caller sees the writes, in JavaScript and natively:

```ts
export function scale(v: Float64Array, k: f64): void {
  for (let i: i32 = 0; i < v.length; i++) v[i] *= k;
}
```

- **No annotation.** A parameter is *writable* if the function writes one of its elements, or passes it to a writable parameter of another function (or of itself, recursively).
  - Every other array parameter is read-only.
  - In Rust a writable parameter is a `&mut [T]`, a read-only one a `&[T]`; the C header marks writable pointers without `const`.
- **Zero copy.** Natively the function writes directly into the `ArrayBuffer` of the JavaScript typed array (JSI gives a writable pointer to its data): there is no copy in either direction, the cost is the same as a read-only parameter.
  - Writes are visible as soon as the call returns.
  - A function that fills an output array passed by the caller avoids allocating a new array on every call.
- **No aliasing.** A writable array cannot be passed, in the same call, to another array parameter ([TSN016](errors/TSN016.md)): `copy(a, a)` is rejected when `copy` writes its first parameter.
  - Two read-only parameters may receive the same array.
  - Calls from JavaScript into an exported function are checked at runtime (see [Known differences](#known-differences-between-javascript-and-native)).

### Typed arrays inside other objects

A record or a class can hold a typed array.

A typed array can be a field of a record or of a class, with the [one-owner rules](#one-object-one-owner) of an `Array` field:

```ts
type Signal = { name: string; samples: Float64Array; flags: Uint8Array };

function scale(v: Float64Array, k: f64): void {
  for (let i: i32 = 0; i < v.length; i++) v[i] *= k;
}

export function make(n: i32): Signal {
  const samples = new Float64Array(n);
  const s: Signal = { name: 'a', samples, flags: new Uint8Array(n) }; // `samples` moves into s
  scale(s.samples, 2); // the field itself, written in place
  s.flags[0] = 1;
  return s;
}
```

- **Inside the file** the field is the typed array: `s.samples[i]`, `s.samples[i] += x`, `.length`, every method (`s.samples.fill(0)`, `s.samples.subarray(2).sort()`), `for … of`, and passing it to a function (read-only or written in place, the same memory) work as on a local.
  - A class field works the same way (`this.counts[i] += 1`), with the borrow rules of [collection fields](#classes) (TSN065).
  - A local can name the field (`const xs = s.samples`: the same array, see [A local that names a part](#a-local-that-names-a-part)).
- **One owner.** In JavaScript a field holds a reference to a buffer that other typed arrays may share; natively it owns its elements (a `Vec`).
  - So the field never shares memory with anything else: storing a local moves it (`{ samples }`, `r.samples = t`: `t` cannot be used afterwards), and a parameter, a view (`t.subarray(…)`) or another field cannot be stored ([TSN017](errors/TSN017.md)).
  - Replacing the field with a new array (`s.samples = new Float64Array(4)`) is fine on a local; on a parameter it is [TSN046](errors/TSN046.md), like any object inside a parameter.
- **At the boundary** a record with a typed array inside is copied in like any record with an `Array` inside (the typed array field may be any typed array of the right type, also a view of another buffer), and a result gets a new typed array of the right class.
  - An export that *changes* a parameter that holds a typed array is [TSN096](errors/TSN096.md) (pending): pass the typed array as its own parameter, which is written in place with no copy.
- Typed arrays as elements of an `Array` or values of a `Map` are still out ([TSN011](errors/TSN011.md)); an optional typed array (`xs?: Float64Array`) is [TSN099](errors/TSN099.md).
- **The limit of one owner:** a program where two fields, or a field and a local, must be the same buffer (a view stored in a record, the same array in two records) is rejected; sharing a buffer that way would need a reference-counted buffer and copies at every boundary crossing. For large numeric data crossing the boundary, separate typed-array parameters stay the fastest (no copy).

## Arrays (`Array<T>`)

Use an `Array` when the size can change, or when the elements are not all numbers.

A growable JavaScript `Array`: `Array<T>`, `T[]` or `ReadonlyArray<T>`, where `T` is `f64`, `i32`, `boolean`, `string`, a record or another array (`f64[][]`). Natively it is a Rust `Vec<T>`. A typed array cannot be an element ([TSN011](errors/TSN011.md)), and a `Map` or a `Set` cannot be one yet ([TSN099](errors/TSN099.md)).

```ts
type Coordinate = { x: f64; y: f64 };

export function center(xs: Array<f64>, ys: Array<f64>): Coordinate {
  const n = f64(xs.length);
  return { x: xs.reduce((a, v) => a + v, 0) / n, y: ys.reduce((a, v) => a + v, 0) / n };
}
```

- **Create** with:
  - a literal (`[1, 2]`, `[...a, x]`, `[]` with an annotation: the element type comes from the context or from the first element that is not a literal);
  - `Array.of(…)`, `Array.from(a)` / `Array.from(a, (v, i) => …)` (from an array or a typed array), `Array.from({ length: n }, (_, i) => …)`;
  - `new Array<T>(n).fill(v)` / `Array(n).fill(v)` (without `<T>` the element type is that of `v`, as in `const x = v`; a negative `n` throws a `RangeError`, like JavaScript; `v` cannot be an object, which would be the same object in every slot: use `Array.from({ length: n }, () => ({ … }))`, which also builds a grid, `Array.from({ length: n }, () => new Array<f64>(m).fill(0))`).
  - Arrays with empty slots are rejected: holes in a literal ([TSN028](errors/TSN028.md)), `new Array(n)` without `fill(v)` and `Array.from({ length: n })` without a function ([TSN052](errors/TSN052.md)).
- **Read** `.length` (`i32`) and elements by index (`a[i]`, `m[i][j]`, `ps[i].x`).
- **Write** elements by index, also compound (`a[i] += 1`, `ps[i].x = 0`).
  - Writing at `a.length` appends (like `push`); past it, JavaScript leaves holes and natively it throws a `RangeError` (see [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist)).
  - `a.length = n` shortens; a negative `n` throws `RangeError: Invalid array length`, and a larger one throws a `RangeError` too (holes), which a `catch` can catch.
- **Methods.**
  - `push`, `pop`, `shift`, `unshift`, `splice`, `slice`, `concat`, `indexOf`, `lastIndexOf`, `includes` (`NaN` found, like SameValueZero), `reverse`, `fill`, `sort(cmp)`, `at`, `forEach`, `map`, `filter`, `reduce`, `reduceRight`, `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`, `copyWithin`, `flat(depth)` (a number literal), `flatMap`, `toReversed`, `toSpliced`, `with`.
  - `for … of` over the array, `a.entries()`, `a.keys()` and `a.values()`; spread into a literal, into `Array.of` and into `push`/`unshift`.
  - Callbacks work as for [typed arrays](#callbacks), and `map` can change the element type.
- **Text.** `join(sep)` and `toString()` of an array of numbers, booleans or strings give JavaScript's text.
- **Sorting.** `sort()` without a comparator sorts by text, as in JavaScript (`[10, 9, 1]` gives `[1, 10, 9]`, with the exact `Number::toString`; strings by UTF-16 code units). On an array of records or arrays it is [TSN053](errors/TSN053.md).
- **Arrays of objects.** `flat`, `toReversed`, `toSpliced`, `with` and `copyWithin` of an array of records or arrays are [TSN017](errors/TSN017.md) (JavaScript puts the same objects in two places), except `flat` of a new array (`a.map(…).flat()`), whose objects are moved.
- **`toSorted`** is [TSN099](errors/TSN099.md): Hermes (React Native 0.88/0.89) does not implement it on arrays, so the JavaScript side would throw; copy and sort.
- **`undefined` when there is no element.** `pop`, `shift`, `at`, `find`, `findLast` give `T | undefined`, as in JavaScript: test it (`const v = a.pop(); if (v !== undefined) …`), give a default (`a.pop() ?? 0`) or write `x!` when there is always one (`a.pop()!.x` on an empty array throws Hermes's `TypeError`, natively too; `const v = a.pop()!` throws XTR's `TypeError` natively, see [Non-null assertions](#non-null-assertions--and-elements-that-may-not-exist)).
  - `indexOf`, `findIndex`… return `-1`, exactly.
  - An element of an array of objects found with `find` is still part of the array: it can be read (`a.find(cb)?.x`) and named by a local (`const e = a.find(cb)!`, see [A local that names a part](#a-local-that-names-a-part)), but not stored elsewhere ([TSN017](errors/TSN017.md)).
- **`a[i]` is `T`**, not `T | undefined` (TypeScript without `noUncheckedIndexedAccess`), but out of range JavaScript gives `undefined`. Natively the read gives the same result, or the compiler asks for a change ([TSN135](errors/TSN135.md)): see the next section.

### Non-null assertions (`!`) and elements that may not exist

This section covers reading an element that may not be there, and what `!` does.

In JavaScript, `a[i]` with an index that is out of range, negative, not an integer, `NaN` or `±Infinity` is `undefined`, on an `Array`, a typed array or a string. So is `m.get(k)` for a missing key, `a.at(i)` out of range and `a.find(cb)` without a match.

`x!` changes nothing in JavaScript: it only tells TypeScript "this is not `undefined`". If that is wrong, JavaScript carries on with `undefined`. The next operation then gives `NaN`, or `"undefined"` in a text, or throws a `TypeError`, often far from the cause.

XTR never crashes the app on any of these, and never carries on with a value JavaScript would not have. Each read is one of the following cases.

| What you write | What XTR does |
|---|---|
| `a[i]` or `a[i]!` with an index the compiler **proves** in range | The plain read, as fast as a native index. No check is added, with or without `!`. |
| `a[i]` **not proven**, used where `undefined` has an exact native equivalent | The value JavaScript gives there. `NaN` in arithmetic and comparisons (`a[i] * 2`, `a[i] < x`). False in a condition. `"undefined"` in a text (`'x' + a[i]`). `0` as an operand of a bit operator (`a[i] \| 0`). `undefined` where the type allows it (`a[i] ?? d`, `a[i] === undefined`, a `T \| undefined` local or return). |
| `a[i]` **not proven**, used as an object (`ps[i].x`, `m[i][j]`, `ps[i].x = 0`) | Hermes's own `TypeError`, with Hermes's message (`Cannot read property 'x' of undefined`). A `catch` can catch it. |
| `a[i]` **not proven**, used anywhere else (returned as a `number`, stored in an `Array` or a field, passed to a function) | Compile-time error [TSN135](errors/TSN135.md), with the fix in the message. |
| `x!` that is wrong, **used at once as an object** (`a[i]!.x`, `m.get(k)!.push(v)`, `a.find(cb)!.x`) | Hermes's own `TypeError` and message, exactly as in JavaScript. |
| `x!` that is wrong, **anywhere else** (`const v = a[i]!`, `f(m.get(k)!)`, `a.at(i)! * 2`) | A `TypeError` from XTR that names the expression and its place: `XTR: non-null assertion failed: this.#nodeY[i]! is undefined (walk-route.xtr.ts:299)`. A `catch` in XTR catches it. If nothing catches it, the exported call throws it to JavaScript (or rejects, for an `async` export). This is a documented difference: JavaScript would carry on with `undefined`. |

With `noUncheckedIndexedAccess`, TypeScript asks for `a[i]!` on every read. Such code compiles unchanged: `a[i]!` is accepted wherever a proven `a[i]` is. When the index is not proven, `!` means "throw if I was wrong".

**Proven in range.** The compiler proves `0 <= i < a.length` from the code around the read:
- a loop over the array: `for (let i = 0; i < a.length; i++)`, also `i < n` with `const n = a.length`, `i <= a.length - 1`, counting down, `i += 2`, or a step `k = (k + 1) | 0`;
- a check before the read: `if (i >= 0 && i < a.length)`, `if (i >= a.length) return …`, `a.length > 0 && a[0]`, `i < a.length ? a[i] : d`;
- `a[a.length - 1]` after `if (a.length > 0)`;
- parallel arrays after `if (b.length !== a.length) return …` (or `throw`);
- a bound below a length: `const m = (a.length - 1) | 0` or `const m = a.length - k` (`k` a constant, or a variable the compiler proves `>= 0`; with `| 0`, an `i32` variable), then `for (let j = 0; j < m; j++)` reads `a[j]` and `a[j + 1]`;
- a guard on another array's length before the loop, in the same block or an enclosing one: `if (b.length < m) throw …` (or `return`, `break`, `continue`), `if (!(b.length >= m))`, `if (m > b.length)`, `if (b.length !== n)`, and `||` chains of them (`if (lat.length !== n || lon.length !== n) throw new RangeError(…)`); then `j < m` (or `j < n`, `j <= m - 1`) proves `b[j]`.
  - `m` can be a variable, an `i32` parameter, `const n = out.length`, or another length (`if (dx.length < xs.length) return`).
  - The guard counts only while neither `b` nor `m` changes before the read (a reassignment, `pop`, `push` on a bounding `Array`…).
  - When the index comparison is itself the negation of a check (`if (j >= m) break`), `m` must be an integer (an `i32`, `x | 0`), because a `NaN` `m` passes both checks;
- `new Float64Array(n)` read with `i < n`;
- `const k = a.indexOf(x)` after `if (k >= 0)` or `if (k !== -1)`;
- an array literal (`const a = [1, 2]; a[1]`), or elements pushed just before (`a.push(x); a[0]`).

The proof stops at anything that could shorten the array in between: `pop`, `splice`, `a.length = …`, a reassignment, passing the array to a function, or a call that could reach a field. It does not follow reasoning across functions: an index read from a table (`nodeX[edgeA[e]]`), or a heap index (`keys[parent]`), is not proven.

**What to write.** Pick the form that says what you mean:

```ts
// A default: exact, one comparison.
return xs[i];                                // TSN135
return xs[i] ?? 0;                           // ✓

// A range check the compiler sees.
const v = xs[i]; total += v * w;             // fine: NaN when out of range, as in JS
if (i < 0 || i >= xs.length) return 0;       // ✓ then xs[i] is proven
return xs[i];

// Keep the undefined and test it.
const p = ps[i];
if (p === undefined) return -1;              // ✓ (also `p !== undefined`, `p == null`)
return p.x;

// Loop over the array instead of indexing it.
for (const x of xs) s += x;                  // ✓
for (let i = 0; i < xs.length; i++) s += xs[i];  // ✓ proven

// Parallel arrays: check the lengths once.
if (lon.length !== lat.length) return 0;     // ✓ then lat[i] and lon[i] are proven together

// Columns shorter than the line: one guard before the loop.
const m = (x.length - 1) | 0;
if (dx.length < m || dy.length < m) throw new RangeError('columns shorter than the line');
for (let j = 0; j < m; j++) s += x[j]! * dx[j]! + x[j + 1]! * dy[j]!;  // ✓ all four proven

// You are sure the element is there (a table built by your own code).
const a = nodeX[edgeA[e]!]!;                 // ✓ throws a XTR TypeError if you were wrong
```

`!` is fine when you are sure, for example indices into tables your own code built. If you were wrong, you get a `TypeError` at that line instead of a wrong number later. Prefer `?? d` or a check when "not there" is a normal case.

Code that loops over `a[i]!` (`for (const t of trips[p]!)`) is in the same situation: write `const ts = trips[p]; if (ts === undefined) …` when the entry may be missing.

**Destructuring past the end.** `const [a, b] = xs` with one element gives `b = undefined` in JavaScript. With an element type that allows `undefined` (`(number | undefined)[]`), natively it is the same. Otherwise it throws `XTR: destructuring past the end: b is undefined (file.xtr.ts:12)`. To avoid this, give a default (`const [a = 0, b = 0] = xs`) or check the length first.

**Writing out of range** never crashes either:
- **Typed arrays** behave as in Hermes: an integer index at or past the end (below 2^32 − 1) writes nothing. A negative, fractional, `NaN` or `±Infinity` index, where Hermes would add a property to the object, throws a `RangeError` whose message starts with `XTR:`.
- **`Array`**: writing at `a.length` appends (`a[i] += 1` there appends `NaN`, as JavaScript does). Past the end, JavaScript leaves holes; natively it throws the same kind of `RangeError`, which a `catch` can catch.
- A function with such a write can therefore throw (it returns a `Result` natively), unless the index is proven.
- A write such as `out[i] = v`, with `i` bounded by another array's length, checks once that `out` is long enough, and keeps the speed of a proven write.

- **What this costs you:**
  - **TSN135 on correct programs.** A correct program may need a change because JavaScript's `undefined` was never looked at, or because the proof does not follow its reasoning. The fix is one of the forms above; a `?? d` or a check costs one comparison.
  - **A wrong `!` throws instead of carrying on.** In JavaScript the program would carry on with `undefined`.
  - **Writes that would leave holes.** The `XTR:` `RangeError` is XTR's own behavior, not JavaScript's: a program that relies on holes (or on a property such as `a[-1] = x` on a typed array) gets an error instead of a different result.
- **Errors JavaScript throws** keep their class and can be caught: `RangeError` for a negative length, `TypeError` for `reduce` of an empty array without an initial value.

### One object, one owner

This is the main rule that differs from JavaScript: it limits where you can put the same object twice.

In JavaScript an array, or a record inside an array, can be reached from two places; changing it through one shows through the other. Natively every array and record is a value with one owner. The compiler only accepts programs where the two give the same result:

- **Parameters are changed in place, as in JavaScript.** See [Changing a parameter](#changing-a-parameter) below. A parameter cannot be reassigned ([TSN015](errors/TSN015.md)).
- **Storing moves.** Putting a local array or record into another one (`m.push(row)`, `const b = a`, `return a`) moves it: the variable cannot be used afterwards ([TSN017](errors/TSN017.md)).
  - Inside a loop the variable must be declared in that loop, so each pass stores a new object.
  - A parameter, or a part of another object (`p.items`, `a[i]`, `a.find(…)!`), cannot be stored in another object or returned from it: in JavaScript both places would hold the same object.
  - Build a new one (`a.map((p) => ({ x: p.x, y: p.y }))`).
  - A local variable can name a part, though: see [A local that names a part](#a-local-that-names-a-part).
- **Copies of arrays of objects** (`slice`, `concat`, `filter`, spread of a variable, `Array.from(a)`, `fill` with a record) are rejected for arrays of records or arrays: JavaScript copies only the references. `indexOf`/`includes` of a record compare identity in JavaScript ([TSN013](errors/TSN013.md)).
- **Elements are borrowed while iterating.** The variable of a `for … of` over an array of objects, and a callback parameter that is a record or an array, cannot be written or stored. While a callback runs, its array cannot be shortened or reassigned, and an array of objects cannot be changed at all; the same inside a `for … of` over an array of objects ([TSN051](errors/TSN051.md)).

### A local that names a part

You can give a shorter name to an element or a field and change it through that name.

`const r = rows[i]` gives `r` the element itself, as in JavaScript: the same object, not a copy. Reading `r.x` reads the element, and writing `r.x = 1` (or `r.pts.push(…)`, or passing `r` to a function that changes it) changes the element in `rows`:

```ts
type Row = { id: i32; total: f64; pts: Point[] };

function close(rows: Row[]): void {
  for (let i: i32 = 0; i < rows.length; i++) {
    const r = rows[i];
    r.total = r.pts.reduce((s, p) => s + p.x, 0);
    const last = r.pts.at(-1)!;
    last.y = 0;
  }
}
```

- **What can be named.** An element or a field that is a record, an `Array`, a `Map` or a `Set`, written with fields and indices (`rows[i]`, `box.min`, `rows[i].pts`, `grid[i]`), `m.get(k)!`, `a.at(i)!`, `a.find(cb)!` / `a.findLast(cb)!` (only read through), a part of another such local (`const pts = r.pts`), or a part of a field of a class instance (`const row = this.table[i]`).
  - Numbers, booleans and strings are values anyway; instances are always shared.
- **Natively** `r` is a Rust reference into `rows` (`&Row`, or `&mut Row` if something changes the element through `r`): no copy and no cost. The compiler infers which, like it infers [changed parameters](#changing-a-parameter); a change through `r` makes `rows` a changed parameter if it is one.
- **While it is in use.** `r` is in use from its declaration to the last statement of its block that names it (a loop or callback that names it counts whole).
  - Meanwhile the object it comes from cannot change (`rows.push(…)`, `rows[j] = …`, `rows[j].x = 1`, passing `rows` to a function that changes it), be moved, or, when `r` changes the element, be read at all; any of these is [TSN095](errors/TSN095.md), whose message says which line ends the use of `r`.
  - Other fields of the same record are other objects: with `const m = box.min`, `box.max.x = 1` and `box.max.y` are fine.
  - After the last use of `r`, `rows` can change again.
  - For a field of a class instance the same check is [TSN065](errors/TSN065.md): nothing that runs while `r` is in use, including the methods it calls, may change that field.
- **Not stored.** `r` cannot be stored in another object (`out.push(r)`, `{ row: r }`, `[r]`) or returned when it comes from a parameter or a field ([TSN017](errors/TSN017.md)): JavaScript would hold the same object in two places.
  - A part of a local object is returned as a copy, as before (nothing else refers to it).
  - A `let` that names a part cannot be reassigned (TSN017): use `const`.
- **Cost if this design is wrong:** some correct JavaScript is rejected (a change to the array between two uses of `r`, which JavaScript allows because `r` keeps the object alive even after it leaves the array); the fix is to index again after the change. No program gives a different result.

### Changing a parameter

A function can change the arrays, maps, sets and records it receives.

A function can change an `Array`, `Map`, `Set` or record parameter (`a.push(x)`, `a[i] = v`, `a.sort(…)`, `a.length = n`, `p.x = 1`, `r.pts.push(…)`, `m.set(k, v)`, `s.delete(x)`…), and the caller sees the change, as in JavaScript:

```ts
type Point = { x: f64; y: f64 };

function toMove(ps: Point[], dx: f64): void {
  for (let i: i32 = 0; i < ps.length; i++) ps[i].x += dx;
}

export function advance(ps: Point[], dx: f64): i32 {
  toMove(ps, dx);
  ps.push({ x: 0, y: 0 });
  return ps.length;
}
```

- **No annotation**, as for [typed arrays](#in-place-arrays-writable-parameters): a parameter is *changed* if the function changes it, or passes it (or a part of it: `r.pts`, `ps[i]`) to a parameter that another function changes (or itself, recursively). In Rust a changed parameter is a `&mut T`, the others a `&T` or a value: between XTR functions there is no copy.
- **The objects inside keep their identity.** The objects inside a parameter (the records of a `Point[]`, the rows of an `f64[][]`, the arrays of a record, the records of a `Map`) can be changed in place, and new ones can be added at the end (`push`), but not replaced, removed or reordered: `ps[0] = q`, `ps.pop()`, `ps.sort(…)`, `ps.length = 0`, `c.min = {…}`, `m.set(k, {…})` on such a parameter are [TSN046](errors/TSN046.md).
  - In JavaScript the caller may hold those objects elsewhere; natively the bridge writes back position by position into the same objects, so they stay the same objects.
  - On an array of numbers, booleans or strings, and on a `Map` of numbers, every method works.
  - `delete` and `clear` work on any `Map` or `Set`.
- **No aliasing.** The same object (or a part of it) passed to a changed parameter and to another parameter of the same call is [TSN016](errors/TSN016.md): `toMove(ps, ps)`, `f(r, r.pts)`. Calls from JavaScript into an export are checked at runtime (below).
- **Only places can be changed.** The argument of a changed parameter is a variable or a part of one written with fields and indices (`r.pts`, `ps[i]`); `a.find(…)!` or `m.get(k)!` is [TSN046](errors/TSN046.md). A named callback (`ps.forEach(toMove1)`) cannot change its parameter: it receives borrowed elements ([TSN046](errors/TSN046.md), [TSN051](errors/TSN051.md)).
- **Optional values.** A parameter that can be `undefined` or `null` (`xs?: f64[]`, `xs: f64[] | null`) or that has a default value (`xs: f64[] = []`) cannot be changed, not even after narrowing or through a call ([TSN099](errors/TSN099.md)): the bridge writes back only `Array`/`Map`/`Set`/record parameters that are always there.
  - Copy it into a local, or drop the `?`/default.
  - Inside a changed parameter, optional fields, elements and `Map` values work: a number can become `undefined` or `null` and back, `r.q ??= {…}` adds a new object where there was none; an object inside an optional cannot be changed in place (`r.q!.x = 1`, [TSN099](errors/TSN099.md)) nor removed (`r.q = undefined`, [TSN046](errors/TSN046.md)).
  - `pop`/`shift` give `T | undefined`, and on a parameter with objects inside they stay [TSN046](errors/TSN046.md).
  - A read-only optional parameter counts for aliasing ([TSN016](errors/TSN016.md), and at runtime from JavaScript).
- **Async.** An exported async function cannot change a parameter ([TSN010](errors/TSN010.md)): it runs on another thread while JavaScript keeps running, so the caller's object cannot be changed under it; return the new value instead.
  - In `Promise.all` the called functions cannot change their arguments either.
  - Internal (not exported) async functions called with `await` can.

#### At the boundary

An exported function that changes a parameter reads it like any other (a copy, see below), runs, and the bridge then writes the final state back into **the same JavaScript objects**: the same `Array` (its elements and `length`), the same `Map`/`Set` (its entries, in the same insertion order as JavaScript would leave), the same record (its fields), and inside them the same objects the caller passed, changed in place; the ones added by `push` are new objects.

Only what changed is written: an array of 100,000 numbers where one element changed costs one `setValueAtIndex`.

Map and Set entries that did not move are not touched; the bridge deletes and adds again only what JavaScript would have moved to the end (a key deleted and added again, new keys).

- **Optional values inside** are compared by state and value: a field, element or `Map` value that changed between `undefined`, `null` and a value is written whole (a new object if it is one); an object inside an optional that is there before and after is the same JavaScript object and is left alone.
- **Also when it throws.** If the function throws a JavaScript error after changing the parameter, the changes are written back before the error is thrown, as in JavaScript. A Rust panic (a bug, see [the panic inventory](measurements/panics-2026-12-13.md)), or a stack overflow crossing a function value, writes nothing back: the objects keep their state before the call.
- **Aliasing from JavaScript.** Passing the same object to a changed parameter and to another object parameter, or the same object twice inside a changed parameter (`const p = {x: 0, y: 0}; advance([p, p], 1)`), is valid JavaScript but natively throws an `Error` (`"ps" is changed by the function and holds the same object twice (again at "ps[1]"): pass different objects`) and changes nothing.
- **Cost.** Reading is the same as for a read-only parameter.

  After the call, Rust encodes the final value (like a result) and the bridge compares it with what it read: measured on a Mac (Apple Silicon, `-O2`), 2–3 ns per number and about 16 ns per record of two fields for the comparison, plus about 1 ns per number and 18 ns per record for encoding.

  Then one JSI write per changed element or field (like creating a result).

  When a changed parameter has objects inside, the bridge also keeps each object's handle while reading and looks each object up in a JavaScript `Map` to detect aliasing (one `get` and one `set` per object).

  Measured on the iOS simulator (Release, per element, [measurements](measurements/checks-device-2026-12-12.md)): an array of numbers 47.5 ns read only, 53 ns with one element changed, 79 ns with all changed, 54 ns grown with `push` (37 ns in Hermes); an array of two-field records 166 ns read only and 512 ns with all changed; a `Map` of 100,000 entries with 4 changed, 161 ns per entry.

  A function that does not change its parameters costs nothing extra.

### Arrays at the boundary

This section covers what happens, and what it costs, when arrays pass between JavaScript and native code.

An exported function can take and return `Array<T>` (also of records and of arrays), and records that contain them.

The bridge copies them on every call, element by element: in, it reads the JavaScript array with JSI, validates every element and builds the native value; out, it creates a new `Array`.

Typed arrays cross with no copy: for large numeric data use one typed array per field.

Rule of thumb: an exported function that makes one cheap pass over an `Array<number>` argument (a sum, a min, a copy) is slower natively than in JavaScript. Take a typed array instead, or keep the function in JavaScript.

Native code pays off when each element costs Hermes several times a plain addition, or when the function does more than one pass. Records and strings in an `Array` cost far more to cross.

[Designing functions that cross the boundary little](boundary.md) has the measured costs, the `xtrjs/boundary-cost` hint and the patterns that avoid the copy.

- An element of the wrong type (a string in an `f64[]`, a hole, a missing field) throws an `Error` naming the path (`__xtr.center: "xs[2]" must be a number (f64)`), the same class as a scalar parameter of the wrong type.
- The argument must be a real `Array` (`Array.isArray`); an array-like object is rejected.
- These functions are reached only through the registry (`global.__xtr`); the C header has no direct `xtr_<name>` prototype for them.

## Map and Set

Use a `Map` or a `Set` to look things up by key or to keep unique values.

`Map<K, V>` and `Set<T>` (also `ReadonlyMap`/`ReadonlySet` as types), with keys and elements of type `i32`, `f64`, `boolean` or `string`. A value of a `Map` is a number, a boolean, a string, a record or an `Array` (or an optional of one). Records as keys are rejected ([TSN011](errors/TSN011.md), see below), and so are optionals.

**Composite keys and missing values.** A record cannot be a key (JavaScript compares objects by identity), so a key made of several parts is a string built with a template, and a missing value gets its default with `??`:

```ts
const cells = new Map<string, f64>();
cells.set(`${row},${col}`, v);              // one key per (row, col)
const x = cells.get(`${row},${col}`) ?? 0; // 0 when the cell is missing
counts.set(k, ((counts.get(k) ?? 0) + 1) | 0);
```

Choose a separator that cannot appear in the parts (`,` between numbers, `|` or `\u0000` between free text). The key is built and hashed on each access; for dense integer grids an `Array` indexed by `row * width + col` (or a typed array) is faster.

**A `Map` instead of an object as a dictionary.** `Record<string, T>` and index signatures (`{ [k: string]: T }`) are [TSN011](errors/TSN011.md), and the message says to use `Map<K, V>`.

A JavaScript object used as a dictionary lists integer-like keys (`"2"`, `"10"`) first, in ascending order, and only then the others in insertion order, and `"__proto__"` is not an ordinary key; a `Map` keeps every key in insertion order.

Supporting objects exactly would mean a second map type with those rules next to `Map`, for code that is clearer with a `Map` anyway.

```ts
export function frequencies(xs: f64[]): Map<f64, i32> {
  const m = new Map<f64, i32>();
  for (const x of xs) m.set(x, ((m.get(x) ?? 0) + 1) | 0);
  return m;
}
```

- **Create** with `new Map<K, V>()`, `new Set<T>()` (or with the type from the annotation), `new Map<K, V>([[k1, v1], [k2, v2]])` from pairs written in place, `new Map(m)` or `new Map(m.entries())` from another map (not with record or array values: JavaScript would share them, [TSN017](errors/TSN017.md)), and `new Set(x)` from an `Array`, a typed array, another `Set`, `m.keys()` or `m.values()`.
  - An array of pairs in a variable (`[K, V][]`, see [Tuples](#tuples)) works too (`new Map(pairs)`); `new Map(a.map((x) => [x, f(x)]))` is still [TSN099](errors/TSN099.md) (the callback's array literal is not typed as a pair): add the entries with `set` in a loop, or build a `[K, V][]` first.
- **Methods**: `get`, `set`, `has`, `delete`, `clear`, `size` and `forEach` on a `Map`; `add`, `has`, `delete`, `clear`, `size` and `forEach` on a `Set`.
  - `set` and `add` return the collection itself, so they are statements ([TSN017](errors/TSN017.md) as a value).
  - `get` gives `V | undefined`: `undefined` for a missing key, as in JavaScript; write `m.get(k) ?? d`, test it, or `m.get(k)!` when the key is there (otherwise a catchable `TypeError`, see [Non-null assertions](#non-null-assertions--and-elements-that-may-not-exist)).
- **Set operations (ES2025)**: `union`, `intersection`, `difference`, `symmetricDifference` give a new `Set`; `isSubsetOf`, `isSupersetOf`, `isDisjointFrom` a `boolean`.
  - They follow the specification's algorithms step by step, so the order of the result is JavaScript's: `union` is the receiver's elements and then the argument's new ones; `intersection` walks the smaller of the two sets (the receiver when the sizes are equal), so `a.intersection(b)` and `b.intersection(a)` can list the same elements in different orders; `difference` keeps the receiver's order; `symmetricDifference` lists the receiver's elements that are not in the argument and then the argument's that are not in the receiver.
  - The argument is another `Set` with the same element type: JavaScript also accepts any object with `size`, `has` and `keys` (a `Map`, for one), which is [TSN013](errors/TSN013.md) (write `new Set(m.keys())`), and so is a `Set<f64>` with a `Set<i32>` (convert one).
  - Measured on the host (Apple M1 Pro, `benchmarks/sets/bench.ts`, sets of 10 to 100,000 `i32`): 5–31 ns per element for the four that build a set, 2–9 ns for the three tests; 2.5–6.5× and 2–14× faster than Hermes, and from 0.4× (`union` of 10 elements) to 6× Node's V8 (JIT).
- **`Map.groupBy(items, (x, i) => key)` (ES2024)** over an `Array` or a typed array gives a `Map` from each key to an `Array` of its elements: keys in the order they first appear (SameValueZero, so `-0` and `0` are one key, stored as `0`), elements in their order.
  - The callback runs once per element, in order, with its index; the key is a number, a boolean or a string, and the type can come from the annotation (`const g: Map<f64, f64[]> = Map.groupBy(xs, (x, i) => i)`).
  - Grouping records or arrays is [TSN017](errors/TSN017.md) (JavaScript puts the same objects in the groups and in the source: group indices or keys instead), and the source cannot change while the callback runs ([TSN051](errors/TSN051.md): JavaScript's iterator would also see the new elements).
  - `Object.groupBy` is [TSN099](errors/TSN099.md): it builds an object with dynamic keys (see below); `Map.groupBy` gives the same groups.
- **Iterate** with `for (const [k, v] of m)`, `m.keys()`, `m.values()`, `m.entries()`, `for (const v of s)`, `forEach((v, k) => …)` (a `Set` passes the element twice), `Array.from(s)`, `Array.from(m.keys(), (k, i) => …)` and spread (`[...s]`, `[...m.values()]`).
- **Same order and keys as JavaScript.** Natively the entries are kept in insertion order in a vector plus a hash index (no external crates): setting an existing key keeps its place, deleting and adding again moves it to the end.

  Keys use SameValueZero: `NaN` equals `NaN`, and `-0` is stored as `+0` (`m.set(-0, 1)` then `[...m.keys()]` is `[0]`; Hermes's one exception, `new Set(array)`, which keeps `-0`, is followed natively and across the bridge too).

  String keys are equal when their UTF-16 code units are, as with `===`: `'a'` and `'A'`, a precomposed `'é'` and `'e\u0301'`, are different keys, and a lone surrogate is a key like any other.
- **Strings are values.** Reading a string key or value (`m.get(k)`, `for (const [k, v] of m)`, `forEach`) shares the native string (a reference count), so a `Map` of strings can be changed while a `for … of` over it runs, like a `Map` of numbers.
  - Each process hashes keys with a secret seed of its own, so keys chosen by someone else cannot be prepared to collide; string keys use SipHash, which costs more than a plain hash (numbers in [benchmarks/hash](../benchmarks/hash/README.md)).
- **Changing a collection while iterating it** behaves as in JavaScript when its keys and values are numbers, booleans or records: entries added during the iteration are visited, deleted ones are skipped, `clear()` ends it unless entries are added afterwards.
  - Natively a deleted entry leaves a gap that the iteration skips, and gaps are removed only when no iteration is running.
  - Reassigning the variable inside the loop is [TSN051](errors/TSN051.md) (JavaScript would keep iterating the old collection).
  - When the values are arrays, each value is borrowed during the iteration and the map cannot change at all ([TSN051](errors/TSN051.md)).
- **One owner.** The rules of [arrays](#one-object-one-owner) hold: a `Map` or `Set` parameter can be changed and the caller sees the change, in the same order (see [Changing a parameter](#changing-a-parameter)), except `set` of a record or array value on a parameter ([TSN046](errors/TSN046.md)); `m.get(k)!` of an array or record value is a part of the map that can be read and changed in place, and named by a local (`const v = m.get(k)!`, see [A local that names a part](#a-local-that-names-a-part)), but not stored elsewhere ([TSN017](errors/TSN017.md)): `m.get(k)!.push(x)`, `m.get(k)!.x = 1` and `m.get(k)?.push(x)` change the value that is in the map, as in JavaScript (natively `get_mut`).
  - With `?.` a missing key skips the call and its arguments, as in JavaScript; with `!` a missing key throws Hermes's `TypeError` (`Cannot read property 'push' of undefined`).
- **At the boundary** a `Map` or `Set` argument is read with its own `forEach` and a native callback (58–112 ns per entry measured, nothing for the garbage collector; through a whole exported call 157 ns per `Map` entry and 109 ns per `Set` element in, 171 ns per entry out), and a result is a new `Map` filled in order with `Map.prototype.set`, or a new `Set` made with `new Set(array)` (which keeps `-0` as Hermes does; it costs the same as `add` one by one, measured with 10 to 100,000 elements).
  - The argument must be a real `Map`/`Set` (`instanceof`); a key or value of the wrong type throws an `Error` with its path (`"m[2].key" must be a number (f64)`).

## Records

A record is an object with a fixed set of typed fields.

A record is a plain object type declared at the top level of the file with a type alias or an interface. Its fields are `f64`, `i32`, `boolean`, `string`, another record, an `Array<T>`, a typed array, a `Map` or a `Set` (see [Records inside records](#records-inside-records)):

```ts
export type Hit = { index: i32; t: f64; inside: boolean };

export function closest(xs: Float64Array, ys: Float64Array, qx: f64, qy: f64): Hit {
  let best: Hit = { index: -1, t: Infinity, inside: false };
  for (let i: i32 = 0; i < xs.length; i++) {
    const d: f64 = Math.hypot(xs[i] - qx, ys[i] - qy);
    if (d < best.t) best = { index: i, t: d, inside: d < 1 };
  }
  return best;
}
```

- **Where.** As parameters, local variables and return values; read a field with `p.x`. `export type` is allowed (so the app can import the type).
- **Declarations.** `type Name = { field: type; … }` or `interface Name { field: type; … }` at the top level; a record can use one declared further down.
  - The two are the same record (and the same JavaScript object): an interface is accepted when it is a plain list of fields.
  - Generic aliases and interfaces (`type Pair<A, B> = { a: A; b: B }`) are records too, one per list of type arguments (see [Generics](#generics)).
  - Interfaces that `extends` another, a second declaration of the same name (TypeScript would merge the two interfaces), inline object types in annotations, methods and a record that contains itself are rejected ([TSN045](errors/TSN045.md), [TSN011](errors/TSN011.md)).
  - A field can be a typed array (see [Typed arrays inside other objects](#typed-arrays-inside-other-objects)).
  - Record names belong to their file (another file can declare its own record with the same name, or import an exported one: see [Imports between files](#imports-between-files)); class names are still shared by all the `*.xtr.ts` files of the app.
- **Derived records.** `type Pos = Pick<Stop, 'lat' | 'lon'>`, `type NoName = Omit<Stop, 'name'>`, `type Change = Partial<Stop>` (every field `T | undefined`) and `type Fixed = Readonly<Pos>` (also nested: `Partial<Pick<Stop, 'name'>>`) declare a new record whose fields are those of the base record (of the file or imported), in the order of the base.
  - They need a name: `Pick<…>` written directly in an annotation is [TSN011](errors/TSN011.md).
  - The keys are string literals (`'a' | 'b'`); `Required`, and keys from another alias, are [TSN045](errors/TSN045.md).
- **Nominal.** Two record types with the same fields are different types (TypeScript would mix them; the compiler does not, [TSN013](errors/TSN013.md)). Records cannot be compared with `===`.
- **Literals.** `{ x: 1, y: 2 }` (or the shorthand `{ x, y }`) needs its type from the context: an annotated variable, a parameter or the return type ([TSN012](errors/TSN012.md)).
  - It lists every field, in the order of the declaration ([TSN047](errors/TSN047.md)): the keys of the JavaScript object then have the same order as the object the bridge creates.
  - A spread (`{ ...p, x: 1 }`) gives the fields of another record: see [Spread in record literals](#spread-in-record-literals).
- **Writes.** Fields of a record can be written (`p.x = 1`, `p.x += d`, `p.n++`), even if it is `const`. On a parameter the caller sees the change, as in JavaScript (see [Changing a parameter](#changing-a-parameter)); a field that is itself an object cannot be replaced there ([TSN046](errors/TSN046.md)).
- **No aliasing.** A record parameter cannot be stored or returned, and a `?:` branch that is a record variable is rejected ([TSN017](errors/TSN017.md)). Storing a local record somewhere else (`const b = a`, `ps.push(a)`) moves it: `a` cannot be used afterwards. Returning a local record is fine.
- **String fields.** `type Person = { name: string; age: f64; nick?: string }`: reading `p.name` gives the string (shared, as with a variable), writing `p.name = …` or `p.name += …` changes the field.
  - A record with a string field is not `Copy` natively (`#[derive(Clone)]`, passed as `&Person`), so the [one-owner rules](#one-object-one-owner) of records with an `Array` inside apply: `const q = p` moves `p`.
  - At the boundary it crosses like a nested record (below), each string as UTF-16.
- **Natively** a record of scalars is a `#[repr(C)] #[derive(Clone, Copy)] struct`, passed by value.
  - In the C header it is `xtr_<Name>`.
  - The JSI bridge reads each field from the JavaScript object when the call starts (a missing field, or one of the wrong type, throws, like a scalar parameter) and returns a new plain object with the fields in declaration order.
  - The cost is one property read or write per field per call.

### Records inside records

Records can contain other records and collections.

```ts
type Point = { x: f64; y: f64 };
type Boxed = { min: Point; max: Point };
type Route = { id: i32; pts: Point[]; marks: Set<i32> };
```

- **Natively** a record whose fields are scalars or such records stays `Copy` (a value); one with an `Array`, a `Map` or a `Set` inside owns them (`#[derive(Clone)]`, passed as `&Route`).
- **Read and write in place**: `c.min.x`, `c.min.x = 1`, `r.pts.push({ … })`, `r.pts[i].y += 1`, `r.marks.add(3)`, `for (const p of r.pts)`. On a parameter the caller sees the changes (see [Changing a parameter](#changing-a-parameter)), but an object inside cannot be replaced or removed (`c.min = {…}`, `r.pts.pop()`: [TSN046](errors/TSN046.md)).
- **One owner**, as for arrays ([One object, one owner](#one-object-one-owner)): a field that is an object cannot be stored in another object (`[c.min]`, `{ a: c.min }` are [TSN017](errors/TSN017.md): in JavaScript it would be `c.min` itself, natively a copy); a local can name it (`const q = c.min` is `c.min` itself, see [A local that names a part](#a-local-that-names-a-part)), or build a new one (`{ x: c.min.x, y: c.min.y }`).
  - Putting a local record or array into a field or a literal moves it (`{ min: p, max: q }`), so `{ min: p, max: p }` is TSN017.
  - Returning a part of a parameter (`return r.pts`) is TSN017; a part of a local is returned as a copy, which JavaScript cannot tell apart because nothing else refers to it.
- **At the boundary** a nested record or a record with an `Array` inside is copied in both directions like an `Array` (see [Arrays at the boundary](#arrays-at-the-boundary)); the function is reached only through the registry.

### Spread in record literals

You can build a record from the fields of another one with `...`.

```ts
type P = { x: f64; y: f64; name: string };
type Q = { id: i32; x: f64; y: f64; name: string };

function moved(p: P): P { return { ...p, x: p.x + 1 }; }  // copy p, replace x
function tagged(p: P, id: i32): Q { return { id, ...p }; }  // id first, then the fields of p

export function f(x: f64, name: string, c: boolean): f64 {
  const p: P = { x, y: 0, name };                  // a record built here
  const merged: P = { ...p, ...(c ? moved(p) : { x, y: 1, name }) }; // later keys win
  return tagged(moved(merged), 1).x;
}
```

- **The same object as JavaScript.** The literal is evaluated left to right: each spread reads the fields of its value when it is reached (a later explicit value that changes the source does not change what was copied), an explicit value is computed in its place, and a later key replaces the value of an earlier one but keeps its position.
  - The result must be a record of the context type whose keys come out in the order of its declaration and cover every field ([TSN047](errors/TSN047.md)): a key the spread does not have goes before or after it in that order (`{ id, ...p }` above; `{ ...p, id }` is TSN047), so the JavaScript object has the same keys, in the same order, as the object the bridge creates.
  - Natively it is a copy field by field: measured on the host, the same cost as writing the fields out.
- **Only records built in XTR** ([TSN047](errors/TSN047.md)).
  - An object that came from JavaScript can have more own keys than the type declares, or its keys in another order (`f({ y: 2, x: 0, z: 3 })`, or a union value `{ w, kind }`): JavaScript copies them all, in their order (`{ ...p, x: 1 }` gives `{ y: 2, x: 1, z: 3 }`), while natively the record has its declared fields in order.
  - So a spread source must be, for sure, a record built in XTR: an object literal (or `c ? a : b` of two such values), a local variable whose initial value and every assignment are such values, a call to a function of the program whose every `return` is one, or a parameter of a function of the file that is not exported, not used as a value, and receives such a value at every call (`moved(p)` above).
  - Everything else may hold a JavaScript object and is TSN047, with the literal written field by field as the fix (`{ x: 1, y: p.y }`): parameters of exported functions and of methods, constructors and callbacks, fields and elements (`p.min`, `ps[i]`, `this.#p`, `m.get(k)`), and `JSON.parse` results.
  - Records that are not spread cross the boundary as before.
- **Sources**: a record (as above), also of another record type whose fields are all in the target, and a narrowed variant of a [discriminated union](#unions-and-literal-types) (its tag comes from the spread when the literal does not write it). A field the spread gives with another type is [TSN013](errors/TSN013.md), except an `i32` into a number.
- **Object fields** (an `Array`, a record, a `Map`…) of the source would be the same object in the copy and in the source in JavaScript; natively the copy owns its own.
  - So they can come only from a new value (`{ ...make(), x: 1 }`, `{ ...{ items: [] }, … }`) or be replaced explicitly (`{ ...p, items: [...p.items] }`); otherwise it is [TSN017](errors/TSN017.md).
  - Strings and records of scalars are copied.
- **Rejected** ([TSN047](errors/TSN047.md)):
  - a source that may be `undefined` or `null` (JavaScript copies nothing; spread a narrowed value or write the fields);
  - a class instance (JavaScript copies only its own fields, which depend on how the toolchain compiles them);
  - a union that is not narrowed;
  - a source with fields the target does not have (they would be extra keys of the JavaScript object);
  - a spread from something that is not a record;
  - an optional field (`a?: T`) of a later spread replacing an earlier value: in JavaScript a source without the key keeps the earlier value, natively the field is always there (write the field explicitly: `{ ...a, ...b, a: b.a ?? a.a }`).

## Unions and literal types

A value can be one of a few fixed values, or one of several record shapes.

```ts
type Mode = 'bus' | 'train' | 'walk';
type Leg = { kind: 'stop'; id: i32; name: string } | { kind: 'walk'; meters: f64 } | { kind: 'none' };

function speed(m: Mode): f64 {
  switch (m) {
    case 'bus': return 30;
    case 'train': return 80;
    case 'walk': return 5;
  }
}

function describe(l: Leg): string {
  if (l.kind === 'none') return 'none';
  return l.kind === 'stop' ? `stop ${l.id}` : `walk ${l.meters}`;
}
```

- **Literal types** (`'bus'`, `2`, `-1`, `true`) and unions of literals of one primitive type are that primitive natively (`TsnStr`, `f64`, `bool`): TypeScript already checks the values, comparisons and `switch` work as for any string or number, and a `switch` that TypeScript considers exhaustive needs no final `return`. Mixing primitive types (`string | f64`, `'a' | 1`) is [TSN120](errors/TSN120.md).
- **Discriminated unions of records**: every record of the union has a field with a literal type (the *tag*: present in all of them, a different value in each, all of the same primitive type); otherwise [TSN121](errors/TSN121.md).
  - The records can be written inside the union or named (`type Leg = Stop | Walk`), and a union can include another union.
  - Natively the union is a Rust `enum` with one variant per record, and the compiler uses **TypeScript's narrowing** (`if`, `switch`, `===`/`!==` on the tag, early `return`, `?:`) to know which record a value is at each use: a field of one variant can be read and changed only where TypeScript has narrowed to it; fields common to all variants can be read anywhere.
  - `x.kind === 'walk'` compiles to a check of the variant.
- **Literal fields are constants**: a record field with a single literal type (`kind: 'stop'`) is not stored natively; reading it gives the literal.
  - It cannot be assigned, and an object literal gives it as a literal ([TSN123](errors/TSN123.md); the literal `0` must be written `0`, since a variable or `-0` could hold `-0`).
  - To change the kind of a value, assign a new record (`l = { kind: 'walk', meters: 3 }`).
- **Everywhere**: as parameters (changed in place too), results, locals, record and class fields, `Array`/`Map`/`Set` elements, with `| undefined`/`| null`, in `console` (the object of its variant, with the tag), and in `async` functions. The one-owner rules are those of records.
- **At the boundary** a literal type is checked when it comes in: a string, number or boolean that is not one of the literals throws an `Error` naming the parameter (`"m" must be 'bus' | 'train' | 'walk'`), as a value of the wrong type does (comparison as with `===`, except that a single literal `0`, a constant field, does not accept `-0`, which natively would read as `0`); TypeScript cannot check this at run time, and natively a value outside the union would leave the code without a branch.
  - A union value is read as the record its tag says (an unknown tag throws the same way) and goes back to JavaScript as a plain object with its tag.
  - An exported function cannot change a parameter that holds a union, a tuple or a literal type yet ([TSN124](errors/TSN124.md)).

### Tuples

A tuple is an array with a fixed length and a type per position.

```ts
type Point = [f64, f64];

function mid(a: Point, b: readonly [f64, f64]): Point {
  const [x, y] = a;
  return [(x + b[0]) / 2, (y + b[1]) / 2];
}
```

- **Natively** a tuple is a Rust tuple: each element has its own type.
- **Supported:** literals (`[x, 'a']` where a tuple is expected), reading with a constant index (`t[0]`), `t.length` (a constant), destructuring (`const [x, y] = t`, also in `for (const [k, v] of pairs)`), as parameters, results, record and class fields, `Array` elements and `Map`/`Set` values, and named with `type`.
- **One owner.** A tuple is an object (one owner, like an `Array`).
- **Map entries are pairs**: `[...m.entries()]`, `Array.from(m)`, `Array.from(m.entries(), (e) => …)` give `[K, V][]`, and `new Map(pairs)` takes a `[K, V][]` (types inferred from it). With object values the entries would share them in JavaScript ([TSN017](errors/TSN017.md)); `Copy` records and strings are fine.
- Not yet ([TSN122](errors/TSN122.md)): a variable index (`t[i]`), writing an element (`t[0] = x`; build a new tuple), optional and rest elements, the empty tuple.
- **At the boundary** a tuple is a JavaScript `Array` of exactly its length, read element by element (a different length throws an `Error`); a result is a new `Array`.

## Enums

You can use numeric and string enums.

```ts
enum Dir { Up, Down, Left = 10, Right }          // 0, 1, 10, 11
const enum Bits { A = 1 << 0, B = 1 << 1, AB = A | B }
export enum Color { Red = 'red', Green = 'green' }

type Cell = { dir: Dir; color: Color };
type Move = { kind: Dir.Up; n: f64 } | { kind: Dir.Down; m: f64 };

function name(d: Dir): string { return Dir[d] ?? '?'; }  // reverse mapping
```

- **Members are constants.** A member of a numeric enum (automatic, explicit, or computed from numbers, earlier members and `+ - * / % ** << >> >>> & | ^ ~`) is its number natively, an `f64` literal (an `i32` where an `i32` is expected and the value fits); a member of a string enum is its string.
  - There is no enum object natively.
  - `enum` and `const enum` are the same here.
- **As types**: `Dir` is a number (`f64`) and `Color` a string; `Dir.Up` as a type is that literal, so it works as a record field type and as the tag of a [discriminated union](#unions-and-literal-types). Record fields, `Array`/`Map`/`Set` elements, parameters, results, `switch`, `===`: everything of numbers and strings applies.
- **Reverse mapping** `Dir[d]` gives the name of the last member with that value, as JavaScript (`NaN` included); for any other number JavaScript gives `undefined`, so it follows the rules of [an element that may not exist](#non-null-assertions--and-elements-that-may-not-exist): `Dir[d] ?? '?'`, `Dir[d] === undefined`, or in a string (`'dir ' + Dir[d]` gives `"dir undefined"`, like JavaScript); used where `undefined` cannot be reproduced it is [TSN135](errors/TSN135.md).
  - Only numeric enums have it (in TypeScript too).
- **In JavaScript** (Debug, and Release without the native code) the module keeps the enum: React Native's Babel preset compiles `enum` and `const enum` to the same object with the reverse mapping (`Dir[0] === 'Up'`), which an exported enum gives to the app. The values Babel and `tsc` compute are the same as natively: the compiler checks each member against both.
- **At the boundary** a numeric enum is a number, not checked against the members (TypeScript accepts any number as a numeric enum, and so does JavaScript); a string enum is checked like a union of its literals (a string that is not a member throws an `Error` naming the parameter). `JSON.parse` is stricter: there a numeric enum accepts only its members, natively and in JavaScript ([JSON](#json)).
- **Rejected** ([TSN099](errors/TSN099.md) unless said):
  - a heterogeneous enum, with numbers and strings ([TSN120](errors/TSN120.md));
  - `declare enum` (Babel removes it, so in JavaScript there is no value);
  - an enum declared twice (merged);
  - an empty enum;
  - a member computed from something other than numbers, strings and earlier members of the same enum (`A = K`, `A = 'abc'.length`: Babel and `tsc` would not compute it alike);
  - a member with the value `-0` (Babel keeps `-0`, `tsc` writes `0`);
  - an enum inside a function;
  - the enum object as a value (`const e = Dir`, `Object.keys(Dir)`);
  - a `switch` over a numeric enum at the end of a function that returns a value, with a `case` for every member and no `default`: JavaScript can get past it with any other number and return `undefined` (add a `default:` that returns or throws).
- **Imports.** An exported enum can be imported by another `*.xtr.ts` file (see [Imports between files](#imports-between-files)); its members are the same constants there.

## Classes

You can write classes much as in TypeScript.

A class declared at the top level of the file is a reference type, as in JavaScript: `new` creates one object, and every variable, array element or field that holds it refers to the same object.

```ts
class Node {
  value: f64;
  next: Node | null = null;
  constructor(value: f64) {
    this.value = value;
  }
}

abstract class Shape {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  abstract area(): f64;
  describe(): string {
    return `${this.name}=${this.area().toFixed(2)}`;
  }
}

class Rect extends Shape {
  w: f64;
  h: f64;
  constructor(w: f64, h: f64) {
    super('rect');
    this.w = w;
    this.h = h;
  }
  area(): f64 {
    return this.w * this.h;
  }
  get half(): f64 {
    return this.area() / 2;
  }
  static square(s: f64): Rect {
    return new Rect(s, s);
  }
  static readonly UNIT = 1;
}

export function total(ws: Float64Array): f64 {
  const shapes: Shape[] = [];
  for (const w of ws) shapes.push(w > 1 ? Rect.square(w) : new Rect(w, Rect.UNIT));
  return shapes.reduce((s, x) => s + x.area(), 0);
}
```

- **Members.** Fields with a type annotation (or a number, boolean or string literal initializer), with or without an initializer, optional fields (`f?: T`, `f: T | undefined`, `f: T | null`); one constructor; methods; getters and setters (also only one of them); static methods; `static readonly NAME = <literal>` constants; `#private` fields and methods.
  - TypeScript's `private`, `protected`, `public`, `readonly`, `override` and `abstract` are checked by TypeScript and have no native cost.
  - `implements` is type-only.
  - Parameter properties, `x!:` fields, index signatures, overloads and decorators are [TSN061](errors/TSN061.md) or [TSN006](errors/TSN006.md).
- **No static state.** A static field that changes (`static count = 0`), a `static readonly` field holding an object, and `static { }` blocks are [TSN064](errors/TSN064.md), by design, like a top-level `let`: the JavaScript module and the native code would each keep their own copy (the app reads the JavaScript one), and async calls run on other threads.
  - Keep the state in an instance created by the call, or in the app, and pass it.
- **Field types.** `f64`, `i32`, `boolean`, `string`, a `Date`, an instance of a class of the file (also one that refers back: lists, trees, graphs), or an optional of one of these; arrays, typed arrays, `Map`s, `Set`s and records (also of instances, also nested), tuples and discriminated unions of records, see below; literal types (`mode: 'bus' | 'train'`) are their primitive.
  - A union field is read narrowed as TypeScript narrows `this.f` (see [Unions and literal types](#unions-and-literal-types)); `const t = this.f` of a union or tuple that is not `Copy` is [TSN017](errors/TSN017.md), as for a record.
  - An optional collection field (`xs?: f64[]`) is [TSN061](errors/TSN061.md) (pending: it waits for changing objects inside optionals in general; use an empty collection, plus a `boolean` field if absent and empty must differ).
  - A `Date` field holds the object, like an instance field: `const d = this.at; d.setTime(0)` changes `this.at` too, as in JavaScript (natively a `TsnDate` is a shared reference; reading the field shares it, no copy).
  - A custom error class keeps to numbers, booleans and strings (TSN061).
- **Collection fields.** A field that holds an array, a `Map`, a `Set` or a record is the same object for every reference to the instance, as in JavaScript: `a.items.push(x)` is seen through every alias of `a`. Natively the field lives in a cell that each operation borrows only while it runs; the compiler proves at compile time that no borrow can overlap a conflicting one, so a borrow never fails at run time:
  - Reads that give a value (`this.xs[i]`, `this.xs.length`, `this.m.get(k)`, `this.p.x`) borrow only for the read.
  - The arguments of `push`, `unshift`, `Map.set`, `Set.add` and `delete` are evaluated before the field is borrowed, and assignments into it (`this.xs[i] = …`, `this.xs[i] += …`, `this.p.x = …`) compute the value first: `this.m.set(k, (this.m.get(k) ?? 0) + 1)` and `this.xs[i] = this.xs[j] + this.f()` work.
    - What runs first cannot assign a new object to the field (JavaScript would keep changing the old one), or change it at all before a deeper write (`this.rows[i][j] = …`): [TSN065](errors/TSN065.md).
  - `for (const v of this.xs)` over an array of numbers, booleans, strings or instances borrows at each step, like the JavaScript iterator: the body can push, pop or call methods that change the field; assigning a new array to it is [TSN032](errors/TSN032.md).
  - Every other operation (`forEach`, `map`, `filter`, `reduce`, `sort`, `find`…, `for … of` over a `Map`, a `Set` or an array of records, passing the field to a function) keeps the borrow while its callbacks, body or callee run: if that code may change the field (or read it while the operation changes it), in this instance or in any other of the same hierarchy, through any chain of calls, it is [TSN065](errors/TSN065.md).
    - Iterate by index or collect the changes and apply them afterwards.
  - The field itself as a value (`return this.xs`, `this.a = this.b`, `[this.xs]`) would be the same object in JavaScript and a copy natively: [TSN017](errors/TSN017.md); copy it explicitly (`[...this.xs]`, `new Map(this.m)`).
    - A local can name the field or a part of it (`const row = this.table[i]`, `const xs = this.xs`): the field stays borrowed while the local is in use, and nothing that runs meanwhile may change it (see [A local that names a part](#a-local-that-names-a-part)).
    - Passing it to a function of the file (`sum(this.xs)`) lends it, as for any argument.
  - Instances kept in collection fields can form cycles (graphs); they are freed by the [cycle collection](#cycles), like the others.
  - Cost if this design is wrong: the check is conservative (it does not tell instances apart, and a call counts as everything its callee may do), so some correct programs are rejected with TSN065 and have to be rewritten with an index loop or a local; every access pays one borrow flag check (a few ns).
- **Values.** Instances are values like any other inside the file: locals, parameters, return values of internal functions, elements of `Array<C>` (also `(C | undefined)[]`), values of a `Map<K, C>` (`m.get(k)!.method()` changes the instance in the map; not keys of a `Map` or elements of a `Set`, [TSN011](errors/TSN011.md)), optionals (`C | undefined`, `C | null`, with `?.`, `??`, narrowing), callbacks.
  - There is no ownership rule for instances: `const b = a` and `xs.push(a)` share the object, and a change through one name is seen through every other one ([TSN017](errors/TSN017.md) does not apply).
  - `===`/`!==` compare identity, `indexOf`/`includes` find the same object, and `with`, `toSpliced`, `flat`, `slice` and `new Map(m)` put the same instances in the new array or map.
  - A record (a `type` or an `interface`) cannot hold an instance ([TSN045](errors/TSN045.md)): records have one owner, instances are shared; a class may `implements` an interface, which is only checked by TypeScript.
- **Inheritance.** `extends` another class of the file, `super(…)` (a statement of the constructor body, once), `super.m(…)`, `super.x` and `super.x = …` / `super.x += …` on an accessor of the parent class (its getter and setter, without dispatch: what the parent's prototype has, as in JavaScript; `super.x` on a field is TS2855, a getter-only accessor assigned through `super` is [TSN061](errors/TSN061.md)), overriding methods and accessors (with the same parameter and return types, [TSN013](errors/TSN013.md)), `abstract` classes and methods, and `x instanceof C` between classes of the file.
  - A subclass instance can be used where its parent class is expected; after `x instanceof Sub` (or any narrowing TypeScript does) `x` is a `Sub`.
- **Construction order** is JavaScript's: the parent constructor, then the field initializers of the class in order, then the rest of its constructor. Reading a field before it has a value, or letting `this` out of the constructor before the object is complete, is [TSN060](errors/TSN060.md): in JavaScript the field would be `undefined`.
- **At the boundary** only instances of exported classes cross, as parameters (see [Exported classes: state across calls](#exported-classes-state-across-calls)).
  - Returning an instance from an exported function, an instance of a class that is not exported, an instance inside an array, a map, a record or an optional, and an instance in an `async` export or in `Promise.all` are [TSN063](errors/TSN063.md).
  - `console.log(instance)` is [TSN050](errors/TSN050.md).
- **Names.** Class names are shared by all the `*.xtr.ts` files of the app (unlike record and helper names, which belong to their file; a class can be imported from another file, also renamed, but not extended there), and cannot be Rust names the generated code uses (`Vec`, `Rc`, `Box`… [TSN006](errors/TSN006.md)).

**How it works natively.** You can skip this part.

Each hierarchy (a class without `extends` and all its subclasses) is one Rust struct with the fields of all its classes and a tag with the class of the instance; an instance is an `Rc` of it, so copying it shares the object (`===` is `Rc::ptr_eq`).

Each field is a `Cell` (numbers, booleans) or a `RefCell` (strings, instances) that only generated accessors touch, without calling any other code while it is borrowed: a field read or write cannot fail, whatever callbacks and methods run around it.

A method is a function that takes the instance; a method that some subclass overrides is called through a `match` on the tag (one comparison), others are direct calls.

Reading or writing a field costs the same as a record field (measured: 10 ms for 10⁷ `p.step()` calls on an instance and for the same loop on a record).

Creating an instance allocates on the heap: 13 ns per `new` that does not outlive its loop iteration, where a record stays on the stack (1 ns); the memory is freed as soon as the last reference goes, as in a garbage-collected heap but without pauses.

Long chains (a list of a million nodes) are freed without recursion.

### Cycles

Reference counting alone never frees objects that refer to each other (`a.next = b; b.next = a`, or a function value stored in the instance it uses).

A hierarchy whose fields can reach itself or a function value registers its instances, and function values that capture them, and shared cells holding functions, are registered too.

When an exported call returns (and when each call of a `Promise.all` ends), the objects it created that nothing outside reaches are freed: if the call did not receive or create an instance of an exported class, all of them (nothing can have kept them); otherwise a trial-deletion collection counts references to find which ones a kept instance still reaches.

Objects that kept state reached and later dropped are freed by a full collection (when the number of registered objects doubles, or after JavaScript frees an exported instance). Within one call, cycles live until the call returns.

Measured: 38 ns per instance of a ring built and freed in a call, 108 ns for an instance holding a function value that captures it.

### Exported classes: state across calls

An exported class lets native code keep data between calls.

An exported class (`export class C`, not an error class) is a native object that keeps its state between calls: JavaScript creates it with `new`, and its methods run natively on the state that the constructor built, without passing or rebuilding it at each call. This is how an index, a graph or a timetable is built once and queried many times.

```ts
export class StreetGraph {
  #xs: f64[];
  #adj: Map<i32, i32[]>;
  constructor(xs: Float64Array, edges: Int32Array) { /* builds #adj once */ }
  route(a: i32, b: i32): Int32Array { /* runs on #adj */ }
  get size(): i32 { return this.#xs.length; }
  static readonly VERSION = 2;
}

export function degree(g: StreetGraph, n: i32): i32 { /* an instance as a parameter: the same object */ }
```

- **Debug, Jest, and Release falling back to JavaScript** run the class as written.
- **Release with the native library** exports, under the same name, a class with the same constructor, methods, getters, setters and `static readonly` constants (same names, same `length`, methods non-enumerable on the prototype); its constructor creates the instance natively and attaches it to the new object, invisible to JavaScript (JSI native state), and its methods are the native functions.
- **One choice per module.** In a module with exported classes, the choice between native and JavaScript is made once for the whole module, so a native instance never reaches JavaScript code of the module and vice versa.
- **Fields are `#private`** ([TSN090](errors/TSN090.md), by design): JavaScript sees the state only through the methods and accessors, so `Object.keys`, `JSON.stringify` and spread give `[]`, `"{}"` and `{}` on both sides. Expose what the app reads with a getter.
- **Members**: one constructor, methods, getters and setters, `#private` methods, `static readonly` constants; parameters and results of every boundary type (typed arrays without copy, changed `Array`/record parameters written back). Errors thrown by the constructor or a method reach JavaScript with their class and message, as for exported functions.
- **Instances as parameters** of methods, constructors and synchronous exported functions cross by reference: the same native object (`g.merge(g)` gets it twice, `===` holds). An object that is not a native instance of that class (a plain object, an instance of another class, the method called without its object) is a `TypeError`.
- **Lifetime.** The native state is freed when JavaScript's garbage collector collects the object: the collector only queues it (it runs on a thread JSI does not fix), and it is freed on the JavaScript thread at the next call into XTR.
  - A reload frees the instances of the old runtime at the first call of the new one.
  - The collector is told how much native memory each instance keeps alive (an estimate, updated after each call that receives the instance), so a loop that creates big instances without other JavaScript garbage stays bounded.
  - State may hold linked lists, graphs and function values that capture the instance: the [cycle collection](#cycles) frees what no kept instance reaches.
- **Not yet:** returning an instance, instances inside other values at the boundary ([TSN063](errors/TSN063.md)); `extends` to or from an exported class, `abstract`, static methods, generic exported classes and generic methods ([TSN091](errors/TSN091.md)); `async` methods ([TSN010](errors/TSN010.md)).
- **Cost.** A method call costs about 30 ns more than a call of an exported function (measured on the host with Hermes: ~155 ns against ~125 ns; the JavaScript method ~65 ns), and nothing of the state is copied. A shortest path on a 64-node graph kept in the instance: ~2.1 µs natively, ~20 µs in JavaScript.

### Stores: exported classes that notify

A store is an exported class that tells React when it changes.

An exported class that extends `Store` from `xtrjs/store` is a store: when a call from JavaScript changes it, its subscribers are notified once, and React components that read it with `useStore` (from `xtrjs/react`) render again. The guide is [Stores](stores.md); the full reference is [store.md](store.md).

```ts
import { Store } from 'xtrjs/store';

export class Cart extends Store {
  #prices: f64[] = [];
  add(price: f64): void { this.#prices.push(price); }
  get count(): i32 { return this.#prices.length; }
}
```

- **It is an exported class**, with the same rules and the same native object behind it. `extends Store` is the only `extends` an exported class may have ([TSN091](errors/TSN091.md)), and `Store`, `Table` and the types `Row`, `Rows` and `Transient` are the only names a `*.xtr.ts` file may import from `xtrjs/store` ([TSN100](errors/TSN100.md)).
- **Tables.** A `#private` field `#coins = new Table<Coin>('id')` is a keyed collection of flat rows; reading it gives `Row<Coin>` and `Rows<Coin>`, snapshots that arrive frozen in JavaScript. See [Tables](store.md#tables-keyed-rows) and [TSN152](errors/TSN152.md) to [TSN154](errors/TSN154.md).
- **What the compiler adds.** For each public member, the fields it reads and the fields it may write, through `#private` members, accessors and functions of the file, following the names that stand for a part of a field (a `for … of` variable, a callback parameter, a local).
  - For each exported function that takes a store, whether it surely changes it.
  - The module passes them to `xtrjs/store`, which wraps the members and, when the outermost call from JavaScript returns or throws, reruns only the selectors that read a changed field, and calls a listener only if the result differs by value (arrays, records, maps, sets, dates and typed arrays compared at any depth): a call that writes nothing notifies nobody.
- **Selectors only read.** Inside a selector, the call it makes (a member, or an exported function that takes the store) throws if the compiler is sure it writes; the calls that one makes in turn are not checked, in Debug as in Release, where they run inside native code.
- **A store changes only inside a call from JavaScript** ([TSN151](errors/TSN151.md)): it is created in JavaScript, never kept in a field, an array, a map, a record or an optional, and passed only to exported functions, `#private` members, members of classes that are not exported and functions of the file that are not exported.
  - An exported function that takes a store is one action on it.
  - A public member of a store does not take an instance of another exported class.
- **Debug and Release** notify the same way: the same `xtrjs/store` file runs in both, over the class as written in Debug and over the native methods in Release. Without the Babel or Vitest plugin (only `xtrjs/runtime`), the class works but never notifies.
- **Saving.** `persist(store, { name })` (from `xtrjs/store/persist`, in the app's code) loads the store from a file at once and saves it by itself after changes; `flush(store)` writes it now, and `erase(store)` deletes the file, for a sign-out.
  - Every field is saved except those declared `Transient<T>` ([TSN155](errors/TSN155.md)); a field that holds a function or a class instance must be.
  - Debug (JavaScript) and Release (Rust) write the same file.
  - See [Saving a store](store.md#saving-a-store).

### Custom error classes

You can declare your own error classes.

A class that extends `Error`, `RangeError`, `TypeError`… (or another custom error class) can be thrown and caught like the built-in ones:

```ts
class HttpError extends Error {
  status: i32;
  constructor(status: i32, url: string) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
    this.status = status;
  }
}
class NotFound extends HttpError {
  constructor(url: string) {
    super(404, url);
    this.name = 'NotFound';
  }
}

export function fetchCode(url: string): i32 {
  try {
    return load(url);
  } catch (e) {
    if (e instanceof NotFound) return 0;
    if (e instanceof HttpError) return e.status;
    throw e;
  }
}
```

- **What works.** `throw new E(…)`, `e instanceof E` (also for the parent classes, and for the built-in class it extends), `e.message`, `e.name` (the class's own `this.name = …` or `name = …`, else the built-in class's name, as in JavaScript), and the fields of the class after narrowing (`e.status`), `throw e`.
- **Restrictions** ([TSN062](errors/TSN062.md)): fields and a constructor only (no methods, accessors or static members); fields and constructor parameters are numbers, booleans or strings (or optionals of them); the constructor and the field initializers use only their parameters, literals and the language's operations (no `console`, `Math.random`, functions of the file, objects or functions).
  - Like the built-in errors, a custom error is created directly in a `throw` ([TSN049](errors/TSN049.md)).
- **Crossing to JavaScript, exactly.** An error that leaves an exported function reaches the app as an instance of the same class of the `*.xtr.ts` module, built by its own constructor: the bridge receives the class name and the constructor arguments (`XTR_CUSTOM_ERROR`, code 50 in `cpp/xtr_abi.h`; numbers with their exact bits, strings as UTF-16), and the module's Release wrapper, which registers its classes with `extends`, runs `new E(...args)`.
  - So the prototype, `instanceof`, `name`, `message` and every field are those the JavaScript version would have thrown; that is why the constructor must give the same result when it runs twice.
  - The `stack` starts with the XTR frames, as for the built-in errors (see [crash-reporting.md](crash-reporting.md)).
- **Natively** the error is the same `TsnErr` as a built-in one (its kind is the built-in class it descends from) plus a box with the class name, its ancestors, the constructor arguments and the fields; throwing and catching cost the same as a built-in error plus that allocation.

## Generics

You can write generic code.

Generic functions, methods, classes and records (type aliases and interfaces) work as in TypeScript. They are compiled by **monomorphization**: one copy of the declaration for each list of concrete type arguments the program uses, as Rust does with its own generics.

```ts
abstract class Converter<A, B> {
  abstract convert(a: A): B;
}

class Stack<T> {
  items: T[] = [];
  push(v: T): void {
    this.items.push(v);
  }
  pop(): T | undefined {
    return this.items.pop();
  }
  map<U>(f: Converter<T, U>): Stack<U> {
    const out = new Stack<U>();
    for (const v of this.items) out.push(f.convert(v));
    return out;
  }
}

type Pair<A, B> = { a: A; b: B };

function last<T>(xs: T[]): T | undefined {
  return xs.length > 0 ? xs[(xs.length - 1) | 0] : undefined;
}

export function demo(xs: f64[], n: i32): f64 {
  const s = new Stack<string>();
  const p: Pair<f64, i32> = { a: last(xs) ?? 0, b: n };
  return p.a;
}
```

- **What works.** Type parameters on top-level functions, classes, methods (also static methods of a non-generic class), type aliases and interfaces; several parameters, constraints (`T extends Shape`, `T extends HasX`: inside the copy the parameter is the concrete type, so `x.area()` or `p.x` are the calls of that class or the field of that record), defaults (`<T = f64>`); recursion; generic classes with `extends` (`class Named<T> extends Box<T>`, `class Counter extends Box<i32>`), fields of type `T`, `T[]`, `Map<K, V[]>`…, classes that contain themselves (`next: Node<T> | null`, `kids: Tree<T>[]`); callbacks inside generic code (`xs.filter((x) => x !== v)`); `x instanceof Named` when the type of `x` is a `Box<…>` (the copy follows from it).
- **Type arguments.** Written (`id<f64>(x)`, `new Box<string>(s)`) or inferred by TypeScript.
  - TypeScript sees `i32` and `f64` as the same `number`, so where it infers `number` the compiler takes the type from the annotations of the arguments (a variable, a parameter, a field, the result of a function, an element of an annotated array; a numeric literal is an `f64`, as everywhere) or from where the result goes (an annotated variable, a `return`, an assignment).
  - If none of them says which, or two arguments disagree, it is [TSN082](errors/TSN082.md): write the type arguments.
- **Each copy is checked as ordinary code.** A copy is the generic declaration with the type parameters replaced (`function last__f64(xs: f64[]): f64 | undefined`), and every rule of the language applies to it: `function sum<T extends f64>(xs: T[]): f64 { let s = 0; for (const x of xs) s += x; return s; }` called with an `i32[]` compiles to the copy `sum<i32>`, where `s += x` adds numbers; an error in a copy (`const k: i32 = x` in the copy for `number` is [TSN110](errors/TSN110.md)) is reported at the generic declaration with the copy in the message.
  - A generic that is never used is not compiled (it cannot run: only exported functions are called from JavaScript).
- **Same result as JavaScript.** Type arguments are erased in JavaScript, so every copy runs the same JavaScript code; the copy is compiled with the types its values really have.
  - Copies of a class are different native classes: a `Box<f64>` and a `Box<string>` never mix (in JavaScript `instanceof Box` is true for both; natively a value whose type is `Box<f64>` can only hold a `Box<f64>`, so testing `instanceof` against its own copy gives the same answer).
- **Not supported.** Exported generic functions ([TSN082](errors/TSN082.md): JavaScript could call them with any type; export one function per type that calls the generic one).
  - Static members of a generic class, generic methods that are abstract or overridden, a generic function passed by name as a callback (`xs.map(id)`: write `(x) => id(x)`), `instanceof` of a generic class whose type arguments do not follow from the type of the value, polymorphic recursion (`f<T[]>` inside `f<T>`), generic custom error classes ([TSN083](errors/TSN083.md)).
  - Generic arrow functions and function expressions are [TSN011](errors/TSN011.md).
- **Natively** each copy is a separate Rust function, struct or class hierarchy with a name derived from the type arguments (`last__f64`, `Stack__str`, `Pair__f64_i32`); it costs exactly what the same code written by hand for that type costs. Compile time and code size grow with the number of copies.

**How it works natively.** Before any other pass the compiler rewrites the program, replacing each generic declaration with its copies and each use with the name of its copy, and then compiles the rewritten program as usual; diagnostics are reported at the positions of the original file.

So every analysis (changed parameters, functions that throw, collection-field borrows, class hierarchies and dispatch) sees each copy as an ordinary declaration.

Cost if this design is wrong: an error inside a generic is reported once per copy that has it; and inference of `i32`/`f64` follows the annotations around the call, not XTR's full expression typing, so some calls that a person could resolve need explicit type arguments.

## undefined and null

This section covers values that may be missing.

A value that can be missing is written as in TypeScript: `f64 | undefined`, `Point | null`, `string | null | undefined`.

Natively `T | undefined` and `T | null` are an `Option<T>` (`None` is `undefined` or `null`), and `T | null | undefined` is a `TsnNu<T>` with three states, so `null` and `undefined` stay apart.

`T` can be a number, a `boolean`, a `string`, a record, an `Array`, a `Map`, a `Set`, a `Date`, an instance of a class or a [union](#unions-and-literal-types); not a typed array ([TSN099](errors/TSN099.md)).

`undefined` or `null` alone as a type is [TSN011](errors/TSN011.md).

```ts
type Hit = { index: i32; d: f64 };

export function nearest(xs: Float64Array, q: f64, maxD?: f64): Hit | null {
  let best: Hit | null = null;
  for (let i: i32 = 0; i < xs.length; i++) {
    const d = Math.abs(xs[i] - q);
    if (d <= (maxD ?? Infinity) && (best === null || d < best.d)) best = { index: i, d };
  }
  return best;
}
```

- **Narrowing.** After `x !== undefined`, `x !== null`, `x != null` (loose equality with `null` or `undefined` is allowed: it means "neither", exactly), `x === undefined ? … : …`, an early `return`, or `if (x)`, `x` is a `T`, as TypeScript decides; natively the value is unwrapped there.
  - The compiler uses TypeScript's own narrowing, so whatever TypeScript accepts as a `T` is one.
  - Inside a callback, assigning an optional variable declared outside it is [TSN054](errors/TSN054.md): TypeScript would keep the narrowing after the call even if the callback changed the variable.
- **Truthiness.** `if (x)`, `!x`, `x && …` on an optional work as in JavaScript (see [Numbers](#numbers)): on a number or a string, `if (x)` is also false for `0`, `NaN` or `''`. If you mean only "there is a value", write `x !== undefined`.
- **Operators.** `x ?? d` (also with a chain, `a ?? b ?? 0`), `x ??= d`, `p?.x`, `p?.m(…)`, `a?.[i]`, and `===`/`!==` between two optionals of numbers, booleans or strings (between records it would compare identity, [TSN013](errors/TSN013.md)).
  - A chain stops at the first `undefined`/`null`, and its result is `T | undefined`, as in JavaScript.
  - An optional of an object cannot be changed through `?.`, `!` or after narrowing yet (`x!.push(1)`, [TSN099](errors/TSN099.md)): change a local first and store it.
  - So an optional or default parameter is never a [changed parameter](#changing-a-parameter).
  - The exception is the value of a `Map`, `Array` or record found by `m.get(k)` or `a.at(i)`: `m.get(k)!.push(x)`, `m.get(k)?.push(x)` (also `m.get(k)?.sort(cmp);` as a statement) and `a.at(-1)!.x = 1` change the object that is in the collection, as in JavaScript.
  - Through `a.find(cb)!` it is [TSN099](errors/TSN099.md): take the index with `findIndex` and change `a[i]`.
- **`x!`** (non-null assertion) gives the value. If there is none:
  - **used at once as an object** (`x!.p`, `x!.m(…)`, `x!.p = v`, `x!.p += v`, `x![i]`; `m.get(k)!.push(v)`, `a.find(cb)!.x`, `a.at(i)!.x`), JavaScript throws a `TypeError` right there, and natively it is the same error, with Hermes's message (`Cannot read property 'push' of undefined`, `Cannot set property 'x' of null`, `Cannot convert undefined value to object` for an index), which a `catch` can catch and which crosses to JavaScript as a `TypeError` if nothing catches it.
    - Checked against Hermes 0.5 and 0.9, interpreted and compiled with `hermesc -O` (`tests/no-maybeNull.test.ts`).
    - Two forms give XTR's `TypeError` (below) instead of Hermes's, because JavaScript evaluates something before it throws that native code evaluates in another order: when the arguments of the call, the assigned value or the index have side effects (a call to a function of the file, an assignment, `++`), and an element write `x![i] = v` with an index or value that has side effects;
  - **anywhere else** (`const v = m.get(k)!`, `f(x!)`), JavaScript simply goes on with `undefined`.
    - Natively it throws a catchable `TypeError` that names the expression and its line (`XTR: non-null assertion failed: m.get(k)! is undefined (file.xtr.ts:7)`).
    - It never crashes, and never carries on with another value.
    - Use `!` only where the value is always there (see [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist)).
- **Declarations and returns.** `let x: f64 | undefined;` without a value starts as `undefined`. A function that returns `T | undefined` can end without `return`, or with `return;`. `void` stays the type of functions that return nothing.
- **Optional and default parameters.** `function f(x: f64, k?: f64)` and `function f(x: f64, k: f64 = 2)` (also `k = 2` without a type, which takes the literal's type).
  - A call can leave out trailing optional or default parameters; passing `undefined` is the same as leaving it out, as in JavaScript.
  - A default value is used only for `undefined` (not for `null`), and is evaluated when the function starts, in order, so it can use the parameters before it.
  - An exported function can be called from JavaScript with fewer arguments too.
- **Optional record fields.** `type Note = { id: i32; value?: f64 }` makes `value` a `f64 | undefined`.
  - A literal still lists every field, `{ id: 1, value: undefined }` ([TSN047](errors/TSN047.md)): natively every field exists, so the JavaScript object must have the same keys as the one the bridge creates.
  - A field can be set to `undefined` later (`n.value = undefined`); there is no `delete` and no `in`.
- **Methods that may find nothing** return `T | undefined`: `pop`, `shift`, `at`, `find`, `findLast` of an `Array`; `at`, `find`, `findLast` of a typed array; `Map.get`; `s.at(i)` and `s.codePointAt(i)` of a string.
  - `a[i]` and `s[i]` are `T`; out of range they give JavaScript's result where they are used, or [TSN135](errors/TSN135.md) (see [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist)).
- **Not yet.** `console.log` of an optional ([TSN050](errors/TSN050.md): check it first), optionals as `Map`/`Set` keys.
- **At the boundary** an optional crosses as `undefined`/`null` both ways: as a parameter, a result (also of an async function), a record field, an array element or a `Map` value.
  - A record field missing in the JavaScript object is read as `undefined`.
  - `null` where the type admits only `undefined` (or the reverse) throws an `Error` with the path of the value, like any other value of the wrong type.
  - In the C ABI the value is a block of two `XtrValue`, the state (0 `undefined`, 1 `null`, 2 present) and the value (`XTR_OPTIONAL`, `XTR_NULLABLE`, `XTR_NULLISH` in `cpp/xtr_abi.h`).

## Strings

This section covers what you can do with strings.

`string` works as in JavaScript: a sequence of UTF-16 code units, where `length`, indices, `slice`, `<` and `===` count and compare code units, and a lone surrogate (`'\uD800'`) is a valid string.

Natively a string is a `TsnStr`, a shared vector of `u16`: assigning or passing a string shares it (no copy), and `s += x` appends in place when `s` is the only owner, so a loop that builds a string with `+=` is linear.

```ts
export function label(name: string, x: f64): string {
  let s: string = `${name.trim()}: ${x.toFixed(2)}`;
  if (s.length > 20) s = s.slice(0, 19) + '…';
  return s.toUpperCase();
}
```

- **Operators.** `+` and `+=` concatenate when either side is a `string`, converting the other side as JavaScript does (`Number::toString` for numbers, `'true'`/`'false'`); `1 + 2 + s` adds first, as in JavaScript.
  - Template literals, `===`, `!==`, `<`, `<=`, `>`, `>=` (code-unit order, not locale order), and `switch` on a string.
  - A typed array or a record in a concatenation is [TSN013](errors/TSN013.md) (write `a.join()`).
  - A string in a condition follows JavaScript: `if (s)` is false only for the empty string.
- **Maximum length.** The same as Hermes: 2^28 code units (`StringPrimitive::MAX_STRING_LENGTH`, 268,435,456).

  Every operation that would build a longer string throws Hermes's `RangeError`, with the message Hermes gives for that operation and at the same moment:

  - `+` and `+=` (`String length exceeds limit`, checked pair by pair, so the operands after the one that passes the limit are not evaluated);
  - template literals and `concat` (after evaluating every piece: `resulting string length exceeds limit` when the pieces add up to more than 2^32 − 1, `String length exceeds limit` otherwise);
  - `repeat` (`String.prototype.repeat result exceeds limit`);
  - `padStart`/`padEnd` (`String pad result exceeds limit` when the padding alone is longer than the limit, `String length exceeds limit` otherwise);
  - `join` of an `Array` (`String is too long`) and of a typed array (`String.prototype.repeat result exceeds limit` when the separator is longer than the limit divided by the length, `String length exceeds limit` otherwise);
  - `replace`/`replaceAll`, `toUpperCase`/`toLowerCase`, `normalize`, `encodeURI`/`encodeURIComponent` and `JSON.stringify` (`String length exceeds limit`; a `URIError` or a cycle found while converting comes first, as in Hermes).

  Checked against Hermes 0.5 and 0.9 in `tests/limit-strings.test.ts`. V8, and so Node and Jest, has another limit (2^29 − 24) and other messages.

  The error is like any other, as in JavaScript: a `catch` or `finally` sees it, also in a calling function, through methods, function values and comparators, and the parameters a function changed are written back to JavaScript before it is thrown there.

  A function does not become one that can throw because of this (its signature does not change, and it can still be used as a value): where it has no other errors, the error travels up as an unwind (like the stack error of a recursive function, see [Recursion](#recursion)) and becomes an error again at the nearest `try`, comparator or call from JavaScript.

  A string that cannot pass the limit (a template with only numbers, a single string variable) is not checked.
- **Conversions.** `String(x)` and `x.toString()` of a number or a boolean; `x.toString(radix)` of an `i32` (radix 2–36, `RangeError` otherwise); `toFixed(d)`, `toExponential(d?)`, `toPrecision(p?)` with `RangeError` out of range, as in JavaScript.
  - `Number(s)`, `parseFloat(s)`, `parseInt(s, radix?)` (also `Number.parseFloat`/`Number.parseInt`).
  - Natively `Number::toString` gives the shortest digits that round-trip and the exact JavaScript format; `toFixed` and the others round the exact decimal value of the double; parsing is correctly rounded.
  - All of them were compared with Node bit for bit (`tests/strings.test.ts`: 52,000 formatting and 19,000 parsing cases on every run; 208,000 and 108,000 more during development).
- **Methods.**
  - `length`, `s[i]` (out of range, see [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist)), `at` and `codePointAt` (`undefined` out of range: `string | undefined`, `i32 | undefined`).
  - `charAt`, `charCodeAt`, `indexOf`, `lastIndexOf`, `includes`, `startsWith`, `endsWith`, `slice`, `substring`, `trim`, `trimStart`, `trimEnd` (JavaScript's white space and line terminators).
  - `padStart`, `padEnd`, `repeat`, `concat`, `replace` and `replaceAll` with a string pattern and a string replacement (with `$&`, `` $` ``, `$'` and `$$`).
  - `toUpperCase`, `toLowerCase`, `normalize(form?)`, `isWellFormed` and `toWellFormed` (ES2024: a lone surrogate makes it `false` and becomes U+FFFD; a well-formed string comes back shared, without a copy).
  - `String.fromCharCode`, `String.fromCodePoint`, and `join`/`toString` of a typed array.
- **Case mapping and `normalize`** use the engine's own Unicode tables, without going through JavaScript: ASCII text is converted natively (as Hermes does), and non-ASCII text goes to **the same platform function Hermes calls**, from native code on whatever thread runs it: CoreFoundation on iOS (`CFStringUppercase`/`CFStringLowercase` with no locale, `CFStringNormalize`), and on Android Hermes's own Java class `com.facebook.hermes.unicode.AndroidUnicodeUtils` through JNI (`toUpperCase(Locale.ENGLISH)`, `java.text.Normalizer`).
  - Only if that class is missing is the runtime's `String.prototype` asked, through the same host as [`console`](#console) (`XtrHost.string_op`; from a worker thread, on the JS thread).
  - Measured on the host: a short non-ASCII `toUpperCase` 372 ns natively against 436 ns in Hermes, ASCII 48 ns against 101 ns.
  - `x = x.toUpperCase()`, `return x.toUpperCase()` and the same on a temporary write into the string's own buffer when nothing else shares it (one copy of a 2.2 MB text instead of two).
  - An invalid `normalize` form throws Hermes's `RangeError` (`Invalid normalization form: X`).
  - Like `Math`, a JavaScript patch of `String.prototype.toUpperCase` or `normalize` does not reach native code.
  - Details: [measurements/hermes-platform-2026-12-12.md](measurements/hermes-platform-2026-12-12.md).
- **The boundary.** A `string` parameter or result crosses as UTF-16 (`XTR_STRING16` in `cpp/xtr_abi.h`), unit for unit: the bridge reads the engine's own storage (`jsi::String::getStringData`) and creates results with `createFromUtf16`, never through UTF-8, so lone surrogates and `'\0'` survive. A parameter is copied into the native string (the call cannot keep a reference to the JavaScript one).
- **`split(sep, limit?)`** with a string separator (or none) gives a `string[]`, as in JavaScript (`''` splits into code units; `limit` is ToUint32). A RegExp separator is [TSN008](errors/TSN008.md).
- **`for (const c of s)`** iterates code points, see [`for … of`](#do--while-for--of-and-labels). Strings are also `Map` keys and values, `Set` elements and record fields.
- **`encodeURI(s)`, `encodeURIComponent(s)`, `decodeURI(s)`, `decodeURIComponent(s)`** follow the specification's Encode and Decode: every code point outside the unreserved set (`encodeURI` also keeps `;/?:@&=+$,#`) becomes its UTF-8 bytes as `%XX` (upper-case hex), and decoding accepts upper- or lower-case hex.
  - A lone surrogate (encoding), or a `%` without two hex digits or bytes that are not valid UTF-8 (overlong forms, surrogates, above U+10FFFF) (decoding), throw a `URIError`, which a `catch` catches, natively too, with Hermes's message (`Malformed encodeURI input` when encoding, `Malformed decodeURI input` when decoding; V8 and so Node say `URI malformed`); `decodeURI` leaves the escapes of `;/?:@&=+$,#` as they are.
  - Compared with Node over every code point up to U+07FF, the edges of each UTF-8 length and the malformed forms.
- **Locale-dependent methods** (`localeCompare`, `toLocaleUpperCase`, `toLocaleLowerCase`, `toLocaleString` of a number) are asked to the runtime: see [Intl](#intl-and-locale-dependent-methods).
- **Not supported.** `replace` with a function; `f64.toString(radix)` for radix other than 10 (the digits of a fraction in another base are implementation-defined: convert with `i32(x)` first); `substr` (legacy) — all [TSN099](errors/TSN099.md).
  - Regular expressions (`/a+/`, `match`, `search`, `matchAll`) and tagged templates (`String.raw`) are [TSN008](errors/TSN008.md): no Rust regular-expression engine has JavaScript's semantics (backtracking, lookbehind, backreferences, UTF-16 without the `u` flag), so they would give different answers.

## Dates

`Date` is supported.

`Date` works as in JavaScript: a mutable object that holds a time value (milliseconds since 1970-01-01 UTC, an integer, or `NaN` for an invalid date). Natively it is a `TsnDate`, a shared cell: assigning or passing a date shares the object, a setter changes it for every name, and `===` compares identity.

```ts
export function nextMonday(d: Date): Date {
  const r = new Date(d.getTime());
  r.setDate(r.getDate() + ((8 - r.getDay()) % 7 || 7));
  r.setHours(9, 0, 0, 0);
  return r;
}
```

- **Supported:**
  - Creating: `new Date()`, `new Date(ms)`, `new Date(d)`, `new Date(string)`, `new Date(y, m, d?, h?, min?, s?, ms?)`, `Date()`.
  - Static: `Date.now`, `Date.UTC`, `Date.parse`.
  - Reading and writing: every `get…`/`getUTC…` getter, `getTime`, `valueOf`, `getTimezoneOffset`; every `set…`/`setUTC…` setter and `setTime`.
  - Text and comparison: `toString`, `toDateString`, `toTimeString`, `toUTCString`, `toISOString`; `Number(d)`, a date in a template literal or a concatenation (its `toString()`), and `<`, `<=`, `>`, `>=` between dates.
  - Arithmetic goes through `getTime()`.
- **UTC methods are exact**: the spec's `MakeDay`, `MakeTime`, `YearFromTime`, `TimeClip`… are ported from Hermes's `JSLib/DateUtil.cpp`.
- **Local time** (`getHours`, `getTimezoneOffset`, `new Date(y, m, d)`, `setHours`, `toString`…) calls the same function as Hermes, libc's `localtime_r`, in the same process (Apple's libc on iOS, bionic on Android), so it reads the same time zone database and the same `TZ`. Hermes changed its rule between React Native 0.88 and 0.89, and the native code follows the Hermes that runs the app:
  - **Hermes up to `260318099.0.8` (React Native 0.88):** offset = the standard offset *now* plus one hour when `tm_isdst` is set at that instant; years outside 1970–2038 are mapped to an equivalent year. So a date in 1900 in New York is UTC−5, not the local mean time of the time zone database.
  - **Hermes `260318099.0.9` and later (React Native 0.89):** the total offset `localtime_r` gives (`tm_gmtoff`), with the database's history (UTC−4:56:02 in New York before 1883); for a local time in a gap or an overlap, the offset two days before or after, as Hermes does.

  The bridge reads the version (`HermesInternal.getRuntimeProperties()["OSS Release Version"]`) when it installs and passes it to the native code (`XtrRegistry.set_engine`); without it (native code called from C) the 0.89 rule is used.

  Both rules were compared with the real Hermes 0.5 and 0.9 (the macOS `hermesvm.framework` React Native downloads) in 13 time zones (`tests/dates.test.ts`), and on the iOS simulator and the Android emulator (React Native 0.88, which reports `260318099.0.5`) in six zones, around every transition from 1880 to 2040: identical ([measurements](measurements/checks-device-2026-12-12.md#third-round-date-and-the-second-batch-of-classes)).

  **Offset cache:** Hermes caches offsets (`LocalTimeOffsetCache`, one per runtime) and the native code has the same cache, ported line by line for each rule (one per thread): for the same sequence of local-time operations it asks `localtime_r` for the same instants in the same order (checked by logging both processes on the host, 7 time zones).

  On the host `getHours` costs 33–52 ns natively against 105–160 ns in Hermes when the cache hits (on the iOS simulator, where one `localtime_r` costs about 11 µs, 11–13 µs against 0.5 µs).

  See [Known differences](#known-differences-between-javascript-and-native) for what a per-thread cache cannot share with Hermes's.
- **`Date.parse` and `new Date(string)`** port Hermes's parser (`JSLib/DateUtil.cpp`): the ISO format and Hermes's fallback formats (the output of `toString` and `toUTCString`, `GMT±hhmm`, the US time zone abbreviations).
  - Hermes is more lenient than V8 in places and stricter in others: `"2020-13-01"` gives a date in Hermes (the month overflows into the next year) and `NaN` in V8; `"2020/01/01"`, `"01/02/2020"` and `"Tue Mar 10 2020 10:00"` give `NaN` in Hermes and a date in V8.
  - The native code gives Hermes's answer.
- **Text** has Hermes's exact format: `toString()` is `Tue Mar 10 2020 10:00:00 GMT-0400`, without V8's time zone name in parentheses; an invalid date gives `Invalid Date`, and `toISOString()` of one throws `RangeError("Date value out of bounds")` (V8: "Invalid time value").
- **`Date.UTC` with one argument** keeps years 0–99 as they are in Hermes (`Date.UTC(99)` is the year 99), while V8 moves them to 1900–1999 as the spec says; the native code does what Hermes does. With two or more arguments, both move them.
- **`Date.now()`** is the system clock in whole milliseconds, like Hermes.
- **`toLocaleString`, `toLocaleDateString` and `toLocaleTimeString`** are asked to the runtime: see [Intl](#intl-and-locale-dependent-methods).
- **Not supported.** `toJSON` ([TSN071](errors/TSN071.md)): it returns `null` for an invalid date, which its TypeScript type (`string`) does not allow; use `toISOString()`.
  - The Annex B methods `getYear`, `setYear` and `toGMTString` ([TSN071](errors/TSN071.md)).
  - A `Date` as a `Map` key or a `Set` element ([TSN011](errors/TSN011.md)): JavaScript compares the objects, not the times, so use `getTime()` as the key.
  - A `Date` field in a custom error class ([TSN061](errors/TSN061.md)): the error crosses to JavaScript by running its constructor again.
  - A top-level `const d = new Date()` ([TSN064](errors/TSN064.md)): module state.

### Dates at the boundary

This section covers dates passed to and returned from exported functions.

A `Date` parameter or result is the same JavaScript object on both sides, also inside an `Array`, a `Map` value, a record or an optional (`XTR_DATE` in `cpp/xtr_abi.h`):

- the bridge gives each distinct `Date` it reads an id, so the same object passed twice is one date natively (`a === b` is `true`);
- a date the native code changed is updated with `Date.prototype.setTime` on the caller's object when the call returns (also when it throws an error, as in JavaScript), so `d.setHours(9)` inside the function is seen by the caller, even for a date inside an array that the function does not otherwise change;
- returning a date that came in returns the same object; a new date is created once (`new Date(t)`), even if it appears several times in the result.

- **Inside a parameter the function changes** (an `Array`, `Map` or record written back, see [At the boundary](#at-the-boundary)), dates are compared by their id: a slot that now holds another date gets the JavaScript object with that id (the one that came in, from any parameter, or a new one), so `es.push({ when: d })`, `ds[0] = ds[1]` or `m.set('k', new Date(0))` leave the same objects JavaScript would; a date that only changed its time keeps its slot and gets `setTime`.
  - Dates are shared references, so the one-owner rules of objects do not apply to them (`ds[0] = ds[1]` is allowed, unlike for records).
- **An `async` export** can return dates (new ones).
  - A `Date` parameter (or `Date | undefined`, `Date | null`) can only be **read** — its methods that do not start with `set` (`toLocale*String` too), `Intl.DateTimeFormat`'s `format(d)`, or a comparison with `undefined`/`null` — and only **before the first `await`** of the body ([TSN072](errors/TSN072.md)).
  - The bridge reads its time when the export is called, on the JavaScript thread, and that is exactly the time the JavaScript version reads, because an `async` function runs without pausing until its first `await`.
  - After it, JavaScript would see the changes the caller made in the meantime; changing the date would be seen by the caller when the call returns, before the native task runs; returning or storing it would be the caller's object.
  - Write `const t = d.getTime();` first.
  - A `Date` inside another parameter of an `async` export (`Date[]`, a record field) is [TSN072](errors/TSN072.md) too.

## Intl and locale-dependent methods

You can format and compare text by locale.

Formatting and comparing by locale give whatever the engine and the device give: Hermes implements `Intl` with the platform (Foundation on iOS, ICU and `java.text` through JNI on Android), with the device's language, region, time zone and locale data, and those change between OS versions.

The native code does not reproduce any of it: each locale-dependent operation is asked to the runtime, which runs the same JavaScript method, so the result is Hermes's on that device by construction.

```ts
export function priceLabels(prices: f64[], currency: string): string[] {
  const nf = new Intl.NumberFormat('pt-PT', { style: 'currency', currency, maximumFractionDigits: 2 });
  return prices.map((p) => nf.format(p));
}

export function sortNames(names: string[]): string[] {
  const c = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const r = names.slice();
  r.sort((a, b) => c.compare(a, b));
  return r;
}
```

- **Supported:**
  - `Number.prototype.toLocaleString(locales?, options?)` (also on an `i32`).
  - `String.prototype.localeCompare(that, locales?, options?)`, `toLocaleUpperCase(locales?)`, `toLocaleLowerCase(locales?)`.
  - `Date.prototype.toLocaleString`, `toLocaleDateString`, `toLocaleTimeString` (`locales?, options?`).
  - `new Intl.NumberFormat(locales?, options?)` with `format(x)`, `new Intl.DateTimeFormat(locales?, options?)` with `format(d?)` (a `Date`, a number or nothing), `new Intl.Collator(locales?, options?)` with `compare(a, b)`.
  - These are the classes Hermes for React Native 0.88/0.89 has (checked in the real `hermesvm.framework`: `Intl` has `Collator`, `DateTimeFormat`, `NumberFormat` and `getCanonicalLocales`).
- **`locales`** is a string or `undefined` (the device locale). A list of locales is [TSN081](errors/TSN081.md).
- **`options`** is an object literal written in the call, with number, boolean or string fields; each value can be any expression of those types (`{ style: 'currency', currency: c, maximumFractionDigits: d }`).
  - The bridge builds that object for JavaScript, field by field, in the same order.
  - A variable, a spread or an `undefined` field is [TSN081](errors/TSN081.md) (leave the field out instead).
  - TypeScript checks the option names and the literal values.
- **Intl objects** are references, like in JavaScript: locals, parameters and results of functions of the file, and class fields.
  - In an `Array`, a `Map`, a record or an optional, [TSN081](errors/TSN081.md); at the JavaScript boundary, [TSN043](errors/TSN043.md); in `console`, [TSN050](errors/TSN050.md); `===` and conversions to text, [TSN013](errors/TSN013.md); `nf.format` without calling it, [TSN033](errors/TSN033.md).
  - A top-level `const nf = new Intl.NumberFormat()` is [TSN064](errors/TSN064.md) like any object: create it in the function (or pass it in).
- **Errors** are JavaScript's: an invalid option or locale tag (`RangeError: maximumFractionDigits value is invalid.`), an unknown time zone, an invalid date in `format`. Natively they are errors of the same class with the same message, which a `catch` catches; uncaught, the bridge throws `new RangeError(message)` (a new object: the same class, `name` and `message`, its own `stack`).
- **Not in Hermes** ([TSN080](errors/TSN080.md), by design: the JavaScript version of the file would fail too): `Intl.PluralRules`, `RelativeTimeFormat`, `ListFormat`, `Segmenter`, `DisplayNames`, `Locale`, `DurationFormat`, `Intl.supportedValuesOf`, `formatRange`.
- **Not yet** ([TSN081](errors/TSN081.md)): `resolvedOptions()` (an object whose fields differ between iOS and Android), `formatToParts()` (Hermes has it for `DateTimeFormat` only, and not on iOS for `NumberFormat`), `Intl.getCanonicalLocales` and `supportedLocalesOf` (arrays of tags), calling a constructor without `new`.

### Intl natively

While an exported function runs, the bridge leaves a host on the thread (`XtrHost.intl` in `cpp/xtr_abi.h`, the same mechanism as [`console`](#console)). An operation passes its arguments (numbers, strings, a date's time, the options as a record) and the host calls, on the JavaScript thread:

- for the prototype methods, the method itself (`Number.prototype.toLocaleString.call(x, locales, options)`, read on every call, as JavaScript does);
- for `new Intl.X(locales, options)`, the constructor, once: the object is kept for the rest of the exported call (keyed by class, locales and options) and `format`/`compare` call its bound function. The `new` itself is a call, so invalid options throw where they throw in JavaScript.

The text comes back as UTF-16, never through UTF-8. A thrown error comes back as its class and its `message`, so no JavaScript value is kept and it works the same from a worker thread.

**From an `async` function** (a worker thread, see [Async functions](#async-functions)) each operation is sent to the JavaScript thread and the worker waits for it, like `console`. It cannot deadlock: the JavaScript thread never waits for a worker.

If the runtime is gone (a reload), the operation ends the call with a panic and its result is dropped, like every result of a dead runtime. The worker keeps no JavaScript object, so each operation creates its Intl object again.

**Cost** (measured on the host, macOS Hermes 0.9 with the real bridge, `tests/c/intl_jsi.cpp`): `nf.format(x)` 1.5 µs natively against 1.1 µs in Hermes; a `sort` with `a.localeCompare(b)` 1.8 µs per comparison against 0.9 µs, with `collator.compare(a, b)` 0.6 µs against 0.5 µs; from an `async` function about 60 µs per operation (the round trip to the JavaScript thread and a new Intl object).

In Hermes itself `new Intl.NumberFormat` costs about 13 µs and `x.toLocaleString(…)` about 23 µs (it creates a formatter on every call), natively the same plus the crossing.

So the locale methods are never faster natively: they are there so that a kernel that also formats or sorts by locale can run natively, with exact results.

Sort with a `Collator` (created once) rather than `localeCompare`, and in an `async` function keep locale operations out of hot loops (format the results after `await`, in JavaScript or in a sync export).

On the iOS simulator (Release, [fourth round](measurements/checks-device-2026-12-12.md#fourth-round-intl-x-without-a-value-ai-as-a-value-date-in-written-back-and-async-parameters)) the ratios are the same: `nf.format(x)` 1.1 µs against 0.67 µs, 1.3–1.4 µs per `localeCompare` comparison against 1.0 µs, 0.65 µs per `Collator#compare` against 0.5 µs, `x.toLocaleString('de-DE')` 24–25 µs against 23–24 µs, 45–50 µs per operation from an `async` function.

On the iOS simulator and the Android emulator the results were Hermes's in 12 locales and with three app locales (0 differences, after the sign of `NaN`: see *The bits of a `NaN`* in [Known differences](#known-differences-between-javascript-and-native)).

## JSON

You can read and write JSON with `JSON.parse` and `JSON.stringify`.

```ts
type Leg = { kind: 'walk'; meters: f64 } | { kind: 'bus'; line: string; stops: i32[] };
type Route = { legs: Leg[]; total: f64; note?: string; best: boolean };

export function load(text: string): f64 {
  const r = JSON.parse(text) as Route;        // or: const r: Route = JSON.parse(text);
  return r.legs.length + r.total;
}

type Summary = { legs: i32; total: f64; when: Date };

export function save(n: i32, total: f64): string {
  const s: Summary = { legs: n, total, when: new Date(0) };
  return JSON.stringify(s, null, 2);
}
```

Both run natively from the static type, with no JavaScript objects in between, and give Hermes's result.

- **`JSON.stringify(value, replacer?, space?)`** of any type of the language. Values are written like this: numbers as `Number.prototype.toString` (`NaN` and infinities as `null`, `-0` as `0`); booleans; strings (Hermes's escaping: `\n`, `\u001f`, a lone surrogate as `\udXXX`), `Array`, typed arrays (an object with keys `"0"`, `"1"`…, as JavaScript writes them), records with their fields in declaration order (an optional field that is `undefined` is left out; a constant literal field is written), `T | null`, literal types, discriminated unions, tuples, `Map` and `Set` (`{}`: they have no own enumerable properties), `Date` (its `toJSON`: the ISO string, or `null` for an invalid date) and class instances (see below).
  - `replacer` must be `null` or `undefined` ([TSN127](errors/TSN127.md)); `space` is a number (0–10 spaces) or a string (its first 10 units), a literal or a value without side effects.
  - A value that can be `undefined` at the top, a function, an error or an `Intl` object is [TSN125](errors/TSN125.md): JavaScript would not return a string.
- **Class instances** give their own fields, without `#private` ones, in the order JavaScript creates them, and getters and methods are not written.
  - That order depends on how the app compiles class fields: React Native's Babel preset drops a field that has no initializer until the constructor assigns it, while class fields as written (Node, Jest with `useDefineForClassFields`, a debugger running the file) define them all at once.
  - So [TSN128](errors/TSN128.md) asks for a shape that gives the same order both ways: in each class, fields with an initializer first, then the others assigned directly in the constructor body in declaration order, before `this` is used for something else; no `toJSON` method, no parameter properties, no field declared again in a subclass.
  - An instance that holds itself (a cycle) throws Hermes's `TypeError` (`cyclical structure in JSON object`), and more than 511 nested levels Hermes's `RangeError` (`Maximum nesting level in JSON stringifyer exceeded`); only values with class instances can throw, so other calls do not return `Result`.
- **`JSON.parse(text)` needs a type**: `JSON.parse(text) as T`, or `T` from the context (an annotated variable, a `return`, an argument, a record field, an assignment); without one, [TSN126](errors/TSN126.md).
  - `T` can be a record (with optional, literal and `| null` fields), a discriminated union, an `Array`, a tuple, `string`, `number`/`f64`, `i32`, `boolean`, a literal type, an `enum` (see below) or `T | null`; not `Map`, `Set`, typed arrays, `Date` or classes, which JSON never gives (TSN126).
  - A `reviver` is [TSN127](errors/TSN127.md).
- **Errors.** The whole text is read first: an invalid text throws `SyntaxError` with Hermes's message (`JSON Parse error: Unexpected character: x`, `… Unexpected end of input`; Hermes accepts `1.` and `-01`, and so does XTR).
  - Then a text that is valid JSON but not of the type throws a `TypeError` that names the place: `JSON.parse: the JSON does not match the type Route: at $.legs[0].kind: expected "walk" or "bus", got the string "train"`.
  - A missing field that is not optional, `null` where the type has no `null`, a number that is not an integer (or is `-0`) for `i32`, a string outside a literal type and a tuple of another length are all such errors.
  - The value that does not fit is described as `null`, `true`, `false`, `the number 1.5` (as `String(x)`), `the string "…"` (as `JSON.stringify` writes it), `an array of 3 elements` or `an object`.
  - In a `T | null` the error is at the place of the whole value (`at $.stop: expected an object (Stop) or null, got an object`), not inside it.
  - The fields of a record are checked in declaration order and the elements in order, so the error names the first place that does not fit.
  - Both errors are catchable with `try`/`catch`.
- **The same in JavaScript.** The JavaScript version of the file (Debug, Jest, Vitest and the fallback when the native code is not there) does the same check: the Babel plugin (and `xtrjs/metro`, `xtrjs/vitest`) replaces each `JSON.parse` of a `*.xtr.ts` file with a function generated from the type, which calls JavaScript's `JSON.parse` and then checks the value in the same order as the native code.
  - So both accept the same texts, and throw the same `TypeError` (class, message and path) at the same point.
  - The name of that function takes the same room as `JSON.parse`, so lines and columns in the file do not move.
  - Under Node or Jest the `SyntaxError` of an invalid text has V8's message (see [Known differences](#known-differences-between-javascript-and-native)).
  - A `JSON.parse` in a generic function whose type depends on the type parameter (`JSON.parse(s) as T`, used with two types) is [TSN126](errors/TSN126.md): the JavaScript version has one body and could not know which type to check; a generic function used with one type is fine.
- **Keys.** Fields can come in any order, and keys the type does not declare are skipped (they are still checked as JSON).
  - A repeated key takes its last value, as in JavaScript, and `__proto__` is an ordinary key.
  - Numbers round to the nearest double (`1e400` is `Infinity`), and nesting has no depth limit.
- **The value.** Each record is a new object with its declared fields, in declaration order; keys the type does not declare are left out, and an optional field that is missing is there with the value `undefined` (as when the native record crosses to JavaScript).
  - In JavaScript arrays and tuples are the ones `JSON.parse` built, with their elements checked (and records replaced) in place.
  - So `Object.keys`, `JSON.stringify` and key order of a parsed value are the same natively and in JavaScript.
- **Enums.** A field or element of a numeric `enum` type accepts only the members of the enum, compared as `===` does: `JSON.parse('[0, 7]') as Color[]` with `enum Color { Red, Green, Blue }` throws `JSON.parse: the JSON does not match the type Array<f64>: at $[1]: expected Color (0 | 1 | 2), got the number 7`, natively and in JavaScript.
  - TypeScript itself would accept any number as a `Color`, but the code that reads the value expects a member (a `switch` over the enum).
  - `enum` and `const enum` are the same, and members computed at compile time (`A = 1 << 0`, `AB = A | B`, `Half = 1 / 2`) are their values; `-0` is the member `0` (and stays `-0`), and `1e400` is a member `Infinity`.
  - Data with other numbers, such as combinations of flags that are not members, is declared as `number` and converted afterwards.
  - A string enum is checked like a union of its literals (`expected "up" or "down"`).
  - The check costs nothing measurable natively; in JavaScript an enum of consecutive integers is one range check per value (Hermes from source, as in Debug: 6.3 → 9.7 ms for 100,000 bare enum values, +5 % for records with an enum field; [roadmap](roadmap.md)).
  - Only `JSON.parse` checks the members: a numeric enum passed as an argument of an exported function is any number, natively as in JavaScript ([Enums](#enums)).
- **Writing a parsed record back.** `JSON.stringify` of a value that `JSON.parse` read, changed or not, gives the same text natively and in JavaScript: the declared fields in declaration order, keys of the text the type does not declare left out, an optional field that was missing left out (in JavaScript it is there as `undefined`, which `JSON.stringify` skips), `-0` written as `0`.
- **Speed** (host, a 66 KB array of 400 records): `JSON.stringify` 150 µs natively against 235 µs in Hermes 0.9; `JSON.parse` into the typed records about the same as Hermes's own `JSON.parse` (230–255 µs against 230 µs), and the records are then native, with no copy across the boundary.
- **Cost of the check in JavaScript** (host, Hermes 0.5 and 0.9, a 70 KB array of 400 records with a discriminated union of legs, `i32` arrays and an optional field): Hermes's own `JSON.parse` takes 335–355 µs; the checked version takes 1,300–1,320 µs when Hermes compiles the source, as in Debug, and 690 µs from bytecode compiled with `hermesc -O`, as in a Release bundle that falls back to JavaScript.
  - In Node (V8) the check adds about 4 % (402 → 417 µs).
  - Release with the native code does not run it: the text is read natively.

## `console`

You can log from native code.

`console.log`, `console.info`, `console.warn`, `console.error` and `console.debug` work in a `*.xtr.ts` file, with the same output, in the same place, as the same file running as JavaScript:

```ts
export function step(x: f64, k: i32, a: Float64Array, p: Hit): void {
  console.log('x =', x, 'k =', k, x > 0);
  console.warn(a, a.subarray(1), p);
}
```

- **Arguments.** Numbers (`i32`, `f64`), booleans, strings (literals, variables, templates `` `x = ${x}` ``, any `string` expression; lone surrogates included: they cross as UTF-16), typed arrays (also `a.subarray(…)` views and new arrays) and records whose fields are numbers, booleans or strings.
  - Format specifiers (`'%d items'`) behave as in JavaScript, because the engine formats the arguments (React Native's console in Release does not interpret them: it prints the format string and the arguments, natively and in JavaScript alike).
  - Other arguments are [TSN050](errors/TSN050.md): `Array`s, tuples, `Map`s and `Set`s (join them into a string, or log a typed array), records with fields that are not numbers, booleans or strings, class instances, `Intl` objects, functions, optionals, `undefined`/`null`, a `void` value and spread (`...a`).
  - Other console methods (`table`, `trace`, `assert`, `time`, `count`, `group`, `dir`…) are [TSN099](errors/TSN099.md).
- **Order.** Arguments are evaluated left to right, like JavaScript: a number or a boolean when it is evaluated, an array or record variable when the console is called (in JavaScript the console receives the object itself and formats it then).
  - Calls inside callbacks (`a.forEach((v) => console.log(v))`) run the same number of times, in the same order.
  - Not inside a sort comparator ([TSN050](errors/TSN050.md)): how many times it runs depends on the engine.
- **A console that throws.** If the console method throws (a replaced `console`), it is an exception like any other, as in JavaScript: an enclosing `try`/`catch` in the `*.xtr.ts` file catches it, `e instanceof RangeError` (or any other class) tests the class of the value thrown (a thrown value that is not an error, such as a string, is an instance of none), `finally` blocks run, and `throw e` rethrows it.
  - If nothing catches it, the native function stops there and the bridge rethrows the very same exception (the same object, not a copy) to the caller.
  - Natively the host saves the exception and returns its class and its number in this call (`XTR_HOST_THROW(n, class)` in `cpp/xtr_abi.h`); so a function that calls `console` can throw, and it returns `Result` like any other function that can throw (see [Errors](#errors)).
- **How it runs natively.** The native code does not format or print anything itself: it calls back into the runtime's own `globalThis.console[method]`, with `this` = `console`, through JSI.
  - While an exported function runs, the JSI bridge leaves a *host* on the JavaScript thread (`XtrHost` in `cpp/xtr_abi.h`); `console.log(…)` in Rust passes its arguments to it, and the bridge converts them to JavaScript values (a number, a boolean, a string; a typed array becomes a new typed array of the same type with a copy of the elements; a record becomes a new plain object with its fields in declaration order) and calls the console.
  - So the destination is the same as in JavaScript (Metro and React Native DevTools in development; `os_log`/logcat through React Native's `nativeLoggingHook` in Release) and so is the formatting, including numbers (`-0`, `1e21`, `5e-324`), with no reimplementation of `Number.prototype.toString`.
  - `console` and its methods are looked up on every call, as in JavaScript, so an app that replaces them (a logger, a test mock) sees the native calls too.
- **Cost.** Every call crosses JSI back into JavaScript: it reads `globalThis.console`, converts the arguments (copying arrays) and runs the JavaScript console, which then formats the line and sends it on.
  - Measured with React Native 0.89 in Release: the crossing costs about 0.2 µs per call on the iOS simulator (M-series Mac) and 1.4 µs on the Android emulator, against about 0.02 µs for a JavaScript call, measured with a console replaced by an empty function; with the real console, which formats the line and writes it to `os_log`/logcat, a call costs 10–35 µs either way, so the crossing is lost in it.
  - Do not log inside hot loops: a `console.log` per iteration dominates the time, natively as in JavaScript.
  - When no `*.xtr.ts` file of the app calls `console`, the registry has no host function and the bridge does nothing extra; when one does, every native call pays two thread-local writes (nanoseconds).
- **Without the bridge** (native code called from C or Rust directly, as in the tests), there is no host and `console` calls do nothing.

## Async functions

This section covers what you can write in an `async` function, and how it runs.

An `async` function runs **off the JavaScript thread** natively, and returns a `Promise` like in JavaScript:

```ts
async function sleep(ms: f64): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function sum(a: Float64Array): Promise<f64> {
  let s: f64 = 0;
  for (const v of a) s += v;
  return s;
}

export async function halves(a: Float64Array): Promise<f64> {
  const h: i32 = (a.length / 2) | 0;
  const [x, y] = await Promise.all([sum(a.subarray(0, h)), sum(a.subarray(h))]);
  await sleep(10);
  return x + y;
}
```

- **Declaring.** `async function f(…): Promise<T>` at the top level, exported or not (an exported one cannot change an `Array`, `Map`, `Set` or record parameter: [TSN010](errors/TSN010.md), see [Changing a parameter](#changing-a-parameter)), with `T` any type of the language (`void` too).
  - Async arrow functions, function expressions and callbacks are [TSN010](errors/TSN010.md); a function that returns a `Promise` must be `async`.
- **`await`.** Only of a call to an async function of the `*.xtr.ts` files, anywhere an expression can go (`const y: f64 = await g(x)`, `return (await g(x)) + 1`, inside `try`).
  - An async function is always called with `await` (or inside `Promise.all`): a promise cannot be stored, passed or returned.
  - Awaiting a JavaScript promise or a plain value is TSN010: native code would need the JavaScript thread.
- **`Promise.all`.** `const [a, b] = await Promise.all([f(x), g(y)]);` (holes allowed: `const [, b] = …`; no annotation: the types are the return types) or `await Promise.all([f(x), g(y)]);` as a statement.
  - Each element is a call to a XTR async function whose arguments are variables, literals, fields, `subarray`s or arithmetic on them (the calls run in parallel, so arguments cannot have side effects), and that does not write an array in place or change a parameter.
  - `Map` and `Set` arguments and results are allowed (two calls may read the same map at once: natively its only shared state, the counter of running iterations, is atomic).
  - Exported async functions take and return every boundary type (strings, `Array`, `Map`, `Set`, nested records included).
  - The first error by element order is thrown, which is what JavaScript does when the bodies have no timers.
  - `Promise.race`, `any`, `allSettled`, `resolve`, `reject`, `then`/`catch`/`finally` and `new Promise(…)` are TSN010, except the timer below.
- <a id="timers"></a>**Timers.** `await new Promise((resolve) => setTimeout(resolve, ms));` (or `new Promise<void>`, with braces or not) waits `ms` milliseconds; `ms` is an `f64` or `i32`, `NaN` and negative values are 0. It is the only timer: `setTimeout` with any other callback, `setInterval` (write a loop with this wait), `clearTimeout` and the others are TSN010 or TS2304.
- **`console`** works as in a synchronous function (see below for how).
- **Errors.** An error thrown out of an async function rejects its promise with an error of the same class and message; a `try` around an `await` catches the errors of the awaited function, as in JavaScript.

### How it runs natively

The compiled function is the same Rust function as a synchronous one: `await g(x)` is a plain call, on the same thread, with no thread switch. What changes is the bridge (`cpp/xtr_async.h`, `cpp/xtr_jsi.cpp`):

- **Threads.** A fixed pool of worker threads, created on the first async call: one less than the number of cores, between 2 and 4.
  - Calls start in the order they are made (FIFO); with more than one thread they can finish in another order.
  - A thread per call is not used: creating a thread costs tens of microseconds, and a burst of calls would create hundreds.
- **Arguments** are read and **copied** on the JavaScript thread when the function is called, before it returns the promise: JavaScript keeps running and could write or detach a typed array while native code reads it.
  - Cost: one copy of each array argument per call.
  - For the same reason an exported async function cannot write an array parameter in place (TSN010): return a new array instead.
  - Records are copied field by field, as always.
  - An invalid argument rejects the promise (an async function never throws when called).
- **Result.** When the function returns, the bridge schedules the conversion on the JavaScript thread with the TurboModule's `CallInvoker` (`invokeAsync`): there the returned array becomes a typed array over Rust's memory (no copy, as in synchronous calls), a record a new object, and the promise is resolved or rejected.
  - JavaScript callbacks (`resolve`, `reject`) are kept in a JavaScript `Map` (`global.__xtr.__pending`), never in native code.
- **`Promise.all`** runs its calls in parallel on the pool.
  - The thread that waits takes calls too, so it never waits for a call that nobody has started: a `Promise.all` inside another one, or with every thread busy, cannot deadlock (at worst it runs entirely on the waiting thread).
  - Measured on the host (`tests/async.test.ts`): two 150 ms waits take about 150 ms with `Promise.all` and about 300 ms one after the other.
- **Timers** sleep the worker thread: a waiting call occupies a thread of the pool. Many simultaneous long waits delay the other async calls; keep waits for pacing, not for scheduling.
- **`console`** in async code cannot call JavaScript from the worker thread.
  - The worker copies the arguments, schedules the console call on the JavaScript thread, and waits for it.
  - So the output and the formatting are those of JavaScript, the lines of one call come out in order, and a console that throws is an error the XTR code can catch, as in synchronous code (if uncaught, the promise rejects with that same exception).
  - Each call costs a round trip to the JavaScript thread, which waits behind whatever JavaScript is doing; the lines of different calls running at the same time interleave as the calls run.
- **Reload and teardown.** When the runtime is destroyed (a reload in development, the app closing), React Native drops what was scheduled on its JavaScript thread without running it.
  - A call that finishes afterwards frees its result and touches nothing; a call waiting for the console wakes up and continues as if the console did nothing.
  - A call that is running is not interrupted: it finishes on its thread (there are no cancellation points).
  - Checked on the host with a fake JavaScript thread, also under ThreadSanitizer and AddressSanitizer, and on the iOS simulator and the Android emulator (Debug, about 35 reloads with calls, waits and worker `console` in flight: no crash).
- **Without the bridge** (native code called from C or Rust directly), an async function is a synchronous function and `Promise.all` runs its calls one after the other.

In JavaScript (Debug, Jest) the same file runs as ordinary async JavaScript on the JavaScript thread: the body runs synchronously until its first `await`, `Promise.all` is not parallel, and the timer is a real `setTimeout`. The results are the same; only the timing differs (see [Known differences](#known-differences-between-javascript-and-native)).

## Errors

You can throw and catch errors.

`throw`, `try`/`catch`/`finally` and the built-in error classes work as in JavaScript:

```ts
export function checkedRoot(x: f64): f64 {
  if (x < 0) throw new RangeError('x must not be negative');
  return Math.sqrt(x);
}

export function safeRoot(x: f64): f64 {
  try {
    return checkedRoot(x);
  } catch (e) {
    if (e instanceof RangeError) return NaN;
    throw e;
  }
}
```

- **What can be thrown.** A new error created directly in the `throw`: `Error`, `RangeError`, `TypeError`, `SyntaxError`, `ReferenceError`, `EvalError` or `URIError`, with `new` or without it (`throw TypeError('…')` is the same in JavaScript), with any `string` as its message (a literal, a template, `'x = ' + x`…; a number is [TSN013](errors/TSN013.md): write `String(x)`), or with no message (`new Error()`).
  - And the error of an enclosing `catch`: `throw e`.
  - Throwing a number, a boolean, an array or a record is [TSN009](errors/TSN009.md); an error created anywhere else (`const e = new Error('…')`), the `{ cause }` option and `AggregateError` are [TSN049](errors/TSN049.md).
  - Custom error classes (`class MyError extends Error`) are thrown the same way: see [Custom error classes](#custom-error-classes).
- **What can be done with a caught error.** `e instanceof C` with one of those classes (every error is an `Error`; the other classes match only themselves; what a [`console`](#console) that throws threw keeps its own class, or none if it is not an error), `e.message` and `e.name` (on `e` narrowed with `instanceof`, or written `(e as Error).message`; for what a console threw, the runtime is asked for its own `message` and `name`), and `throw e`.
  - `e.stack` and other properties are [TSN048](errors/TSN048.md), and errors are not values yet (they cannot be stored, passed or returned): [TSN048](errors/TSN048.md).
  - `catch` without a binding (`catch { … }`) and `catch (e: unknown)` are fine.
- **`finally`** runs on every way out of the `try` and the `catch`: normal completion, `return`, `break`, `continue` (also to a label several loops out) and a thrown error, like JavaScript.
  - A `return`, `break`, `continue` or `throw` inside the `finally` replaces the pending one (a `return` in `finally` discards an error being thrown); otherwise the pending one resumes after it, passing through outer `finally` blocks.
- **Errors JavaScript itself throws** are the same errors, and can be caught: `new T(n)` with a negative `n` throws a `RangeError`, `reduce`/`reduceRight` of an empty array without an initial value a `TypeError`, and `set` with a source that does not fit a `RangeError`.
  - Their class is JavaScript's and their message is Hermes's, word for word (React Native 0.88/0.89: `reduce needs to provide an initial value for an empty TypedArray`, `Array.prototype.reduce() requires an initial value with empty array`, `A negative value cannot be an index`…); V8, and so Node and Jest, words them differently.
- **Callbacks.** An error thrown in a callback (`a.map((v) => checkedRoot(v))`), or in a function it calls, leaves the method and reaches the enclosing `try`, like JavaScript: the callback has run the same number of times. A sort comparator can throw too: the error leaves `sort` before anything is written to the array (as the specification says: the values are sorted in a copy).
- **Uncaught errors cross the boundary.** An error that leaves an exported function reaches the app as a real JavaScript error: the bridge creates `new RangeError(message)` (the same class, the same `message`, unit for unit: it crosses as UTF-16 in `XtrAbiError.message16`; no own `message` property for `new Error()`, as in JavaScript), so `e instanceof RangeError`, `e.name` and `e.message` in the app are the same in Debug (JavaScript) and in Release (native).

  Its `stack` starts with the XTR frames, the function, file and line where the error was created and each call it passed through (`at checkRadius (src/geometry.xtr.ts:5:20)`), followed by the JavaScript stack of the call, so crash reporters point at the `*.xtr.ts` file: see [crash-reporting.md](crash-reporting.md).

  Writes made before the error (to an array parameter written in place, or to a changed `Array`, `Map`, `Set` or record parameter) stay, as in JavaScript.

**Natively, errors are values.** A function that can throw an error it does not catch (directly, through a call, or through one of the operations above) returns `Result<T, TsnErr>`, where `TsnErr` is a pointer to the class and the message (so the result still fits in two registers).

The compiler finds these functions itself, and the others keep their plain signature and cost nothing.

A `throw` is `return Err(…)`, or a `break` to the labeled block of the enclosing `try`; a call to a function that throws is followed by one test of the result.

`finally` is a labeled block that yields how it was left (normal, `return` with its value, an error, or which `break`/`continue`) and resumes it after the `finally` body.

Unwinding is used only where an error has to leave code whose signature cannot carry it (a stack overflow in [recursion](#recursion), a string over the maximum length) and for Rust panics.

Valid XTR code has no panic that a JavaScript program would see as an error: out of range, a wrong `!`, a narrowing a call undid and too deep a recursion are each a catchable JavaScript error or a compile-time error (the list is in [the panic inventory](measurements/panics-2026-12-13.md)).

What is left is a bug or a broken host.

The bridge runs every call inside `catch_unwind` and the crate is always built with `panic = "unwind"` (`xtr` refuses a `RUSTFLAGS` with `panic=abort`), so even then the app gets an `Error` (`__xtr.<fn>: Rust panic: …`; an `async` export rejects with it), not a crash.

**Cost.** On the host (Apple M1 Pro, `node benchmarks/errors/bench.ts`, 10 M values that never throw), a loop that sums `checkedRoot(a[i])` runs at the same speed as one that sums a version returning `NaN` (0.93 ns per element both, with the helper inlined or not), and a `try`/`catch` inside or outside the loop or a `finally` on every iteration adds nothing measurable.

The cost appears where the loop could have been vectorized: writing `checkedRoot(a[i])` into an output array is 0.71 ns per element against 0.31 ns for the `NaN` version, because a loop that may stop at any element (as JavaScript requires: the elements before the error are written, the later ones are not) cannot be turned into SIMD; with the helper not inlined, 1.12 ns against 0.93 ns.

In hot loops over large arrays, validate the input before the loop (or return `NaN`) and throw once outside it.

## Names

Some names are reserved.

Names starting with `tsn_` or `__`, and `f64`, `i32`, `NaN`, `Infinity`, `Math` are reserved ([TSN020](errors/TSN020.md)). Exports cannot be called `free_f64`, `free_i32`, `free_f32`, `free_i8`, `free_i16`, `free_u8`, `free_u8c`, `free_u16`, `free_u32`, `free_string`, `free_error`, `free_array`, `install` or `registry` ([TSN041](errors/TSN041.md)).

## Known differences between JavaScript and native

The compiler cannot rule these out; avoid depending on them:

- **Writing out of range, except a typed array past its end.** JavaScript adds a property (`ta[-1] = x`, `ta[1.5] = x`) or leaves holes (`a[a.length + 1] = x`, or a longer `a.length`; writing at `a.length` appends on both sides); natively it throws a `RangeError` whose message starts with `XTR:`, which a XTR `catch` catches (in JavaScript there would be nothing to catch).
  - Reading out of range is exact or rejected at compile time: see [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist).
- **Destructuring past the end, with a type that has no `undefined`.** `const [a, b] = xs` with one element: JavaScript binds `b` to `undefined`; natively it throws a catchable `TypeError` (`XTR: destructuring past the end: b is undefined (file:line)`).
  - With `(T | undefined)[]` it is exact.
  - Check the length first, or give each name a default (`const [a = 0, b = 0] = xs`).
- **`sort` with a comparator, ties and inconsistent comparators.** For a comparator that is a consistent order and never returns `0` for two different values (`(a, b) => a - b` on numbers), every engine gives the same result.
  - When it returns `0` for different values (comparing by `Math.floor(x)`, by a key), the specification requires a stable sort, which V8 (Node) and the native code follow, but Hermes's comparator sort is a quicksort that does not keep the order of ties (read in its source, `typedArrayPrototypeSort`; to measure on a device).
  - With an inconsistent comparator (`() => 1`, a `NaN`, a random one) the order is unspecified everywhere.

  Hermes before Static Hermes also sorted typed arrays without a comparator in place with a comparison that treats `NaN` as equal to everything, so `NaN`s may not end up last there; the specification and the native code put every `NaN` last.

  Measured with React Native 0.89 in Release (iOS simulator and Android emulator): `sort()` with `NaN`, `-0` and infinities, and `sort((a, b) => b - a)` over values without `NaN`, give the same bytes in Hermes and natively for the nine array types; with `NaN`s that comparator is inconsistent and the two orders differ, as expected.
- **`x!` without a value, not used at once as an object.** JavaScript goes on with `undefined`; natively it throws a catchable `TypeError` right there.
  - Used at once as an object it is exact.
  - See [Non-null assertions and elements that may not exist](#non-null-assertions--and-elements-that-may-not-exist).
- **A union narrowed by TypeScript whose value a call may have changed.** TypeScript keeps a narrowing across calls that might change the value (`if (this.leg.kind === 'walk') { this.reset(); use(this.leg.meters) }` where `reset` replaced the union in the field).
  - JavaScript then reads `undefined` from the other record, which native code has no value for: that shape is [TSN136](errors/TSN136.md) (a call of code of the file between the check and the read).
  - Read the field into a local before the call (`const m = this.leg.meters`), which is exact.
  - Without such a call nothing can change it; natively the read is still checked and would throw a catchable `TypeError`.
- **A narrowed field that a call changed.** After `if (this.left !== undefined)`, TypeScript keeps `this.left` narrowed across method calls (`this.clear(); this.left.insert(k)`), even if the method set the field to `undefined`.
  - Used as an object (`this.left.insert(k)`, `this.left.v`), JavaScript throws a `TypeError`, and native code throws a catchable `TypeError` too (`XTR: this.left is undefined here, although TypeScript narrowed it: …`; the message differs, as for a wrong `!`).
  - Used as a value (`return this.n`, `this.n + 1`), where JavaScript would read `undefined` or `NaN`, it is [TSN136](errors/TSN136.md).
  - The same for a local that a local function sets to `undefined` (`let x: string | undefined`; `function clear() { x = undefined }`).
  - Read the field into a local first (`const l = this.left; if (l !== undefined) …`), which is exact.
- **`Array`, `Map` and `Set` parameters from JavaScript.** Natively the whole array is read and checked when the call starts (and copied); JavaScript reads an element when the function uses it.
  - Record parameters are read the same way.
  - A hole, an element or field of the wrong type or a missing record field throws natively (an `Error`, like a scalar parameter), while in JavaScript it gives `undefined`/`NaN` results; a getter on an element or a field runs once natively (in JavaScript, once per read).
  - A non-`Array` object with indices and `length` is rejected natively, and so is an object that is not an `instanceof` `Map`/`Set`.
  - A `Map` or `Set` subclass that overrides `forEach` is read through `Map.prototype.forEach`/`Set.prototype.forEach`.
- **Messages of the errors JavaScript throws.** The built-ins that throw natively (`new Float64Array(-1)`, `new Array(-1)`, `a.length = -1`, `reduce`/`reduceRight` of an empty array, `set` out of range, `toFixed`/`toExponential`/`toPrecision` and `toString(radix)` out of range, `repeat`, `encodeURI*`/`decodeURI*` of malformed text, `with` out of range, `toISOString` of an invalid date, `JSON.stringify` of a cycle or too deep) throw the same class and Hermes's exact message (checked against Hermes 0.5 and 0.9 in `tests/messages-hermes.test.ts`).
  - V8 words most of them differently, so under Node or Jest the JavaScript version of the file gives other messages (`Reduce of empty array with no initial value`, `Invalid typed array length: -1`…).
  - A string longer than Hermes's limit throws Hermes's error too (see [Strings](#strings)).
  - Errors thrown with `throw` have exactly the same message.
- **A sort comparator that throws.** Natively (and by the specification) the array is left as it was. Hermes sorts the array itself: an error thrown by the comparator leaves it partly sorted (measured with React Native 0.89 on the iOS simulator and the Android emulator).
- **A `Rows` comparator that returns `NaN`.** `sort` on a `Rows` of a table counts a `NaN` as a tie, and the order it then gives is not specified, but Debug and Release give the same one: both run the same merge sort, asking the comparator in the same order (natively, a comparator the compiler recognises is not called while the keys it compares are finite; a `NaN` or infinite key sends the sort back to that merge sort).
  - Only the warning differs.
  - The sort in the JavaScript core (`xtrjs/store`) warns once per process, with `console.warn('[xtr] a sort comparator returned NaN: it counts as a tie, and the order is not specified (docs/language.md)')`; a sort inside native code never warns.
  - So Debug warns at the first such sort, and Release warns only when JavaScript code itself sorts a `Rows` (in a selector or a component).
  - See [Sorting and the top n](store.md#sorting-and-the-top-n).
- **`++`/`--` past the `i32` limits.** Natively they wrap; in JavaScript they do not. This needs 2^31 increments of a counter.
- **The same array twice, one of them written in place.** Calling an exported function from JavaScript with the same typed array (or overlapping views of one `ArrayBuffer`) for a writable parameter and another array parameter is valid JavaScript, but natively it throws an exception (`"dst" is written in place and shares memory with "src"`) and writes nothing.
- **The same object twice, one of them changed.** Calling an exported function from JavaScript with the same `Array`, `Map`, `Set` or record for a changed parameter and another parameter, or twice inside a changed parameter, is valid JavaScript (each change shows through every name) but natively throws an `Error` and changes nothing (see [Changing a parameter](#at-the-boundary)).
- **Changed parameters and getters, subclasses, extra properties.** The bridge writes back with plain property writes (`length`, indices, the declared fields) and with `Map.prototype.set`/`delete` and `Set.prototype.add`/`delete`: a setter runs once per changed field (in JavaScript once per write), a subclass's overridden `set`/`add` is not called, and properties the function does not declare are left as they were.
  - A panic in the middle of the function writes nothing back, while JavaScript would have kept the changes made before the error.
- **`-0` in a `Set<number>` under Node or Jest.** Hermes (React Native 0.88/0.89) keeps `-0` as it is when a `Set` is made from an `Array` (`new Set([-0])`) or copied (`new Set(otherSet)`), and the set operations copy elements as stored; `add`, a typed array, an iterator (`m.values()`) and `Map` keys store `0`.
  - Native code does exactly what Hermes does, also across the bridge (a returned `Set` is built with `new Set(array)`, an argument keeps its `-0`), so Debug and Release agree; V8 (Node, Jest) follows the specification and stores `0`.
  - Only `Object.is(x, -0)` and `1 / x` tell them apart (`String(-0)` is `"0"`).
- **The bits of a `NaN`.** A `NaN` is a `NaN` on both sides, but its sign and payload can differ. They are visible in two places: the bytes of a typed array (a `DataView` or an `Int32Array` over the same buffer), and, on Android, Hermes's `Intl`, which writes the sign (`(NaN).toLocaleString()` is `-NaN` there, `NaN` on iOS).

  Hermes's own `NaN` (the global, `0/0`) is `0xfff8000000000000`; operations propagate the sign of their operand (`x + 1`, `Math.floor`, `Math.sqrt`…) or give `0x7ff8000000000000` (`Math.abs`, `Math.min`/`max`, `Math.sign`, `Math.hypot`, `Number('x')`, `parseFloat`); and Hermes turns every number that enters through JSI into `0x7ff8…`.

  The native code follows the same rules where they can be seen: `NaN` in the code is `0xfff8…`, the operations give the same sign as Hermes's (compared through `Intl` in `tests/intl-jsi.test.ts`), and a locale operation on a `NaN` with the sign gets Hermes's own `NaN`, not a number through JSI (found on the Android emulator: `-NaN` in JavaScript, `NaN` natively, until the fix).

  What remains: a `NaN` *returned* to JavaScript (a result, a field, a written-back value) always arrives as `0x7ff8…`, because Hermes canonicalizes it, while the JavaScript version may return its `0xfff8…`: formatting that result with `Intl` on Android gives `NaN` instead of `-NaN`.

  Literal-only expressions that `hermesc` folds at build time (`-NaN` in the source) can also get another sign. The JavaScript spec leaves these bits to the engine, so code should not depend on them; the tests compare any `NaN` as equal.
- **`0.5000000000000001` into a `Uint8ClampedArray` in Hermes.** The specification (and V8, Node, Jest and the native code) stores the double right after `0.5` as `1`, because it is above the tie; Hermes stores `0`.
  - It looks like Hermes rounds `x + 0.5`, which for that one value is exactly `1` and is then taken as a tie (to even, `0`).
  - Measured in Release on the iOS simulator and the Android emulator, over `k + 0.5` and the two doubles on each side of it for every `k` in 0 … 254 (1275 values): it is the only value that differs.
- **Transcendental `Math` functions in Node or Jest.** `Math.sin`, `Math.pow`, `**`… give the device's bits natively and in Hermes (measured on the iOS simulator and the Android emulator), but V8 (Node, Jest) uses its own math library and can differ in the last bits (at most 2 ULP measured). See [Transcendental functions](#transcendental-functions-and-).
- **`**` with constant operands on Android.** `hermesc` (the Hermes compiler, which runs on the Mac at build time) computes `7 ** 19`, `10 ** -2` or `const e = 19; 7 ** e` once, with the Mac's `pow`, and stores the result in the bundle; at runtime the same `**` on variables, and every `Math.pow` call, use the device's `pow`.
  - The Mac's and bionic's `pow` disagree in the last bit for about 0.2 % of operand pairs (measured: 422 of 200,000), so on Android Hermes is not even consistent with itself: `7 ** 19` gives `0x43443f9e0d2d93eb` while `Math.pow(7, 19)` and `x ** y` with `x = 7`, `y = 19` give `0x43443f9e0d2d93ec` (measured on the emulator).
  - Native code never folds, so it always gives the device's value, the same as `Math.pow`.
  - Where the bits matter, write `Math.pow(a, b)` instead of `a ** b` with constant operands.
  - The iOS simulator uses the Mac's library, so there it does not show; a real iOS device has not been measured.
- **`Math.random`.** Both sides give uniform values in `[0, 1)`, but not the same sequence: natively each thread has its own generator (splitmix64, 53 random bits per value) seeded from the operating system; Hermes uses its own engine, also seeded randomly.
  - Neither sequence is reproducible, so code cannot depend on the values; a test that needs repeatable numbers should take a seed and use its own generator (for example a `mulberry32` written with `Math.imul`, which gives the same bits on both sides).
- **Very deep recursion: the depth.** Both sides throw `RangeError: Maximum call stack size exceeded`, and a XTR `catch` catches it natively too (see [Recursion](#recursion)), but not at the same depth.
  - Hermes counts its own register stack: a function without parameters that calls itself throws after about 10,900 calls (measured with the Hermes of React Native 0.88/0.89 on the host), V8 (Node, Jest) after about 10,400; natively the limit is the thread's native stack, so the same function goes hundreds of thousands of calls deep on the JavaScript thread, fewer on the 512 KB worker threads of async functions.
  - A function whose recursive calls are all tail calls (`return n === 0 ? true : isOdd(n - 1)`) may become a loop in release builds and then has no limit at all.
  - A program that relies on the error at a given depth gets a result natively where JavaScript threw.
  - Keep recursion depth bounded (a few thousand calls are fine everywhere).
- **Spreads in calls near Hermes's argument limit.** Natively a call with a spread throws Hermes's `RangeError` only above the number of arguments Hermes never accepts (see [Rest parameters and spread arguments](#rest-parameters-and-spread-arguments)).
  - Hermes's own limit is lower by what the JavaScript stack already holds (measured: about 20 fewer arguments per enclosing call of a small function, 128,938 instead of 130,990 under 100 calls), so in that narrow band a deep JavaScript stack throws where native code does not (the same effect as in *Very deep recursion*, above).
  - Pass large arrays as an `xs: T[]` parameter, or loop, instead of spreading them.
- **`console` with arrays and records.** Natively the console receives a copy of a typed array, and a new object with the declared fields of a record, made when the console is called; in JavaScript it receives the object itself.
  - The printed line is the same, but a console that keeps the object and shows it later (an object expanded in React Native DevTools after the function wrote to the array) shows the values at the time of the call natively.
  - A record parameter that came from JavaScript with extra properties, or with its properties in another order, prints only the declared fields, in declaration order, natively.
- **Optional fields and parameters from JavaScript.** A record field `a?: T` that the JavaScript object does not have is read as `undefined`, and the record the bridge returns always has the key (`'a' in o` is `true`, with the value `undefined`); XTR code itself cannot leave a field out (see [undefined and null](#undefined-and-null)).
  - An exported function called with more arguments than it declares throws natively; JavaScript ignores the extra ones.
- **Strings: `toUpperCase`/`toLowerCase` and `normalize` of non-ASCII text on Android without Hermes's Java class or the runtime.** iOS always uses CoreFoundation (see [Strings](#strings)).
  - On Android, if `AndroidUnicodeUtils` is missing and no runtime is reachable (native code called from C or Rust), the case mapping uses Rust's Unicode tables (on one Mac 41 code points differ from CoreFoundation's) and `normalize` panics.
  - Worker threads of `async` functions no longer use Rust's tables: they use the platform function or hop to the JS thread.
- **Strings: `parseInt(s, radix)` above 2^53 in radices other than 2, 4, 8, 16 and 32.** The specification lets the engine approximate.
  - Natively the digits are accumulated one by one in doubles, as Hermes does (also in radix 10: Hermes rounds radix 10 correctly only since its commit `d4914febb4`, newer than the Hermes of React Native 0.88/0.89); measured equal to Hermes on devices.
  - V8 rounds radix 10 correctly, so the JavaScript version under Node or Jest can differ there in the last bit.
- **Timing of async functions.** In JavaScript the body of an async function runs on the JavaScript thread, synchronously until its first `await`; natively it runs later, on a worker thread.
  - So, natively, `f(); console.log('after')` prints `after` before the lines of `f`; independent calls can settle in a different order; a typed array written by JavaScript after the call is not seen by the native call (it read a copy when called), while JavaScript code after an `await` would see the write; the lines of calls running at the same time interleave differently; and `Promise.all` runs its calls in parallel.
  - Results do not depend on any of this.
- **Dates: one offset cache per thread.** The native code has Hermes's offset cache, but its own (per thread) and fed only by native calls.
  - If the device's time zone changes while the app runs, Hermes's cache and the native one each notice it at their own next miss (Hermes 0.9 checks a fixed instant on each miss; before 0.9, only when a `localtime_r` result shows a different standard offset), so JavaScript and native code can disagree for a while.
  - With two time zone transitions less than 4 days apart (19 before Hermes 0.9), which no current time zone has, the answer depends on earlier queries in both engines, and the queries differ.
- **Dates under Node or Jest.** The JavaScript version run by V8 differs from Hermes (and from the native code) in `toString` (V8 adds the time zone name in parentheses), in the `RangeError` message of `toISOString`, in `Date.UTC` with one argument, in several `Date.parse` formats and, under React Native 0.88, in local times before 1970 or after 2038 (see [Dates](#dates)).
- **Intl: device settings that change during an `async` function.** In an `async` function each locale operation creates its Intl object again (see [Intl natively](#intl-natively)), so if the user changes the device's language or time zone in the middle of the call, later operations use the new one; in JavaScript an `Intl` object keeps the settings it was created with.
  - Synchronous calls keep each object for the whole call, like JavaScript.
- **Intl without the runtime.** Native code called from C or Rust (no bridge) has nobody to ask: a locale operation panics.
- **Intl under Node or Jest.** V8 has full ICU data and more `Intl` classes, and formats with its own rules: the JavaScript version under Node or Jest can give other strings than Hermes on a device (and accept `Intl.PluralRules`, which Hermes does not have). Natively the result is always the device's Hermes.
- **Exported classes: what JavaScript can still tell apart.** `Object.getOwnPropertyNames` and `Reflect.ownKeys` of an instance: React Native's Babel preset compiles `#x` to a non-enumerable own property (`__private_0_x`), which the native object does not have.
  - `Function.prototype.toString` of the class and its members.
  - A method called on an object that is not an instance (`C.prototype.m.call({})`, `const m = g.m; m()`) throws a `TypeError` natively, while JavaScript throws one only if the method touches a `#private` member.
  - `new g.m()` throws a `TypeError` in JavaScript at once, and natively when the method reads its (new, empty) object.
  - The native memory of a collected instance is freed at the next call into XTR, not at collection.
- **`JSON.parse` messages in Node or Jest.** An invalid text throws `SyntaxError` everywhere, with Hermes's message natively and in Hermes, and V8's (`Unexpected end of JSON input`…) under Node or Jest; V8 also rejects `1.` and `-01`, which Hermes accepts. A valid text of another shape gives the same `TypeError` everywhere (see [JSON](#json)).
- **`JSON.stringify` nesting limit and messages in Node or Jest.** Natively, as in Hermes, more than 511 nested levels of class instances throw a `RangeError` and a cycle a `TypeError` with Hermes's messages; V8 words them differently and has no fixed level limit. A device whose Hermes is built with a smaller limit (Hermes's own build option) would stop earlier.

## How it runs in an app

This is a short summary of what happens at run time.

See [How XTR works](how-it-works.md). In short: during development Metro serves the file as JavaScript; in a Release build the exported functions are replaced by the native ones when the native library was built from the same version of the file (a SHA-256 fingerprint is compared), and otherwise the JavaScript version is used with a warning.
