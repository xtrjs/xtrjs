# Changelog

All notable changes to XTR are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and versions follow [Semantic Versioning](https://semver.org/) as described in [docs/releasing.md](docs/releasing.md).

## [Unreleased]

### Fixed

- `xtr compile` reports `export default` ([TSN044](docs/errors/TSN044.md)); before, only Babel/Metro and ESLint did.
- Calling a record field named `push` is no longer reported as `push` on a typed array
  ([TSN029](docs/errors/TSN029.md)).
- More accurate messages for [TSN006](docs/errors/TSN006.md), [TSN010](docs/errors/TSN010.md) and
  [TSN048](docs/errors/TSN048.md).

### Added

- Stores: `export class X extends Store` (from `xtrjs/store`) in a `*.xtr.ts` file notifies its subscribers once per
  action from JavaScript, in Debug and in Release. See [docs/store.md](docs/store.md).
  - `subscribe` (`xtrjs/store`) and the `useStore` hook (`xtrjs/react`, with React 19 as an optional peer
    dependency) read it through selectors; a listener is called only when the result changed by value (compared at
    any depth), so a call that writes nothing notifies nobody. A selector that calls a member or an exported
    function the compiler is sure writes throws, in Debug and in Release.
  - New error code [TSN151](docs/errors/TSN151.md).
- Tables: `Table<T>` (`xtrjs/store`) in a `#private` field of a store is a keyed collection of flat rows in
  insertion order, keyed by an `i32` or `string` field, with `set`, `patch`, `remove`, `clear`, `replaceAll`, `get`,
  `has`, `size`, `rows` and `pick`.
  - Reads give `Row<T>` and `Rows<T>`: snapshots that later changes do not modify, frozen in JavaScript, with
    `filter`, `sort` and `slice` giving a new `Rows`. In Release a row that did not change is the same object within
    a subscription or a `useStore` component, so `React.memo` skips it.
  - `rows().filter(p).sort(cmp).slice(0, n)` with a comparator the compiler recognises keeps the best n rows without
    sorting the table, and a recognised comparator sorts natively over each row's keys, read once; `rows().slice(s,
    e)` reads only its window.
  - `replaceAll` also takes the table's own rows (`replaceAll(this.#t.rows().filter(p))` prunes it), `pick` takes an
    `Int32Array` for an `i32` key, rows can be destructured, and `console.log(row)` passes a frozen row in both
    builds.
  - New error codes [TSN152](docs/errors/TSN152.md), [TSN153](docs/errors/TSN153.md) and
    [TSN154](docs/errors/TSN154.md). See [Tables](docs/store.md#tables-keyed-rows).
- Saving stores: `persist(store, { name })` (`xtrjs/store/persist`, an entry of its own: an app that only imports
  `xtrjs/store` bundles none of it) loads a store from a file of the app at once and then saves it by itself, 1 s
  after the last change, at most 5 s after the first unsaved one, and when the app leaves the foreground;
  `flush(store)` writes it now and waits for the disk, and `erase(store)` deletes the file and the files kept aside,
  for a sign-out (see [Clearing a store on sign-out](docs/store.md#clearing-a-store-on-sign-out)).
  - The file is binary and describes its own types, so another version of the app reads it: new fields, `i32` to
    `f64`, new optional fields and renumbered enums convert by themselves, and a file that cannot be read is kept
    aside (the three most recent) and given to `onMismatch` with its data as plain values.
  - Debug (the JavaScript twin) and Release (Rust, encoded and written on a worker thread) write the same bytes.
  - `Transient<T>` marks a field that is not saved; new error code [TSN155](docs/errors/TSN155.md). In Jest and
    Vitest the files are in memory; on the web `persist` warns that nothing is kept. The file is not encrypted. See
    [Saving a store](docs/store.md#saving-a-store) and [The store file format](docs/store-format.md).
- The exports of `xtrjs/store` whose names start with `__` (`__storeClass`, `__storeTable`, `__storeRows`…) are
  internal: the code the compiler generates calls them, and they may change in any release without notice. That code
  needs the `xtrjs` runtime of the same version that generated it; an app loads one copy of `xtrjs/store`.
- `withXtr` (`xtrjs/metro`) records, in the text it generates for a `*.xtr.ts`, the `*.xtr.ts` files that text was
  made from (what it imports, transitively, by path from the project root and a hash of each), and wraps the
  configured `cacheStores` (or Metro's default) so that a cached text whose imported files changed is transformed
  again. A bundle built from a warm cache after a change to an imported type now has the current types, the checks
  of `JSON.parse` and what `persist` saves, in Debug and in Release, with or without `experimentalImportSupport` (on
  by default in Expo), `inlineRequires` or a minifier. `withXtr` goes last in `metro.config.js`, after any
  `mergeConfig` that sets `cacheStores`.

### Changed

These touch every app that installs xtrjs, with a store or without one.

- Native size on iOS: the store's bridge and the files of persisted stores add about 68 KB on arm64 to the stripped
  native code (540,496 to 608,688 bytes for an app with one exported function); there is no flag to leave them out.
- Native size on Android arm64-v8a: the stores add about 116 KB, but `libxtr.so` now exports only `JNI_OnLoad` and the
  `Java_*` native methods, so the release build drops the code nobody reaches: for the same app it went from 1,672,560
  to 718,696 bytes stripped. See [App size](docs-site/pages/performance/app-size.md).
- Android: the library's manifest adds `dev.xtrjs.XtrFilesProvider`, a content provider that is not exported and serves
  nothing. Android creates it at start in the main process; it only keeps the path of `files/xtr-store`, for persisted
  stores. It adds no permission, and an app that never persists a store can remove it with `tools:node="remove"` (see
  [How Android finds the folder](docs/store.md#how-android-finds-the-folder)).
- Native ABI version 10 (it was 8): a Rust library built by an earlier xtrjs, such as a stale `.xtr/` build, is not
  loaded; the app logs `native code built for another XTR ABI` and runs every `*.xtr.ts` as JavaScript. Build the app
  again after upgrading.
- [TSN050](docs/errors/TSN050.md) (a value `console.log` cannot pass natively) now names the field and the reason (null
  or undefined, an array, a nested record, a `Map`…), or why an array, `Map`, `Set`, tuple or `Rows` is not converted,
  and what to log instead.
- `xtr init` adds `xtrjs/babel` right after React Compiler's plugin when `babel.config.js` already has it, the order
  the guide gives; otherwise first, as before.
- Android autolinking: the package ships `react-native.config.ts`, which the community CLI's sync and async loaders
  and Expo's read. It creates `XtrPackage` with the app's `Context`.

### Fixed

- `m.get(k)![i] += v` (and `=`, `++`, `--`) on an array inside a `Map` compiles; it gave a Rust error.
- `rs[i].b = rs[j].a` with both indices out of range throws the same `TypeError` as JavaScript (reading `a`).
- `++` and `--` on a field of a row found with an index that reads the same collection field are accepted, as `+= 1`
  already was.

### Security

- `Map`, `Set` and tables hash their keys with a secret seed drawn by each process. Before, keys chosen by someone else
  (sent by a server, say) could all collide and hold the app: 100,000 of them took minutes. String keys now use SipHash
  and are slower than before: about 10 % on a moto g8 plus, up to 2.5 times on an Apple M1 (see
  [benchmarks/hash](benchmarks/hash/README.md)).

## [0.1.0-beta.0]

First public beta. Not published yet.

- Compiler from a typed subset of TypeScript (`*.xtr.ts`) to Rust, exposed to React Native through JSI. Files run as
  JavaScript in Debug builds and Jest, and natively in Release builds, with a fallback to JavaScript when the native
  version does not match the file.
- Language: numbers (`f64`, `i32`), booleans, strings, typed arrays, `Array`, `Map`, `Set`, records, tuples, unions,
  enums, classes and error classes, closures, generics, `Date`, `Intl`, `JSON`, `try`/`catch`/`throw` and exported
  `async` functions. See [docs/js-support.md](docs/js-support.md).
- One package, `xtrjs`: Babel plugin, ESLint plugin, the `xtr` command (`init`, `doctor`, `build`, `compile`), types,
  iOS pod and Swift Package Manager plugin (autolinked), Android library (autolinked) and Expo config plugin.
- iOS and Android with React Native 0.88 and 0.89 (New Architecture, Hermes); Expo SDK 58 and 59 development builds.
