# Tooling: tests, editor, monorepos and updates

How XTR fits with the tools around your app. To install it first, see [Installation](installation.md).

## Jest

Nothing to configure. The template's Jest preset runs Babel with the app's `babel.config.js`, and the plugin serves `*.xtr.ts` files as JavaScript with `f64()`/`i32()` defined locally in each file. Tests run the JavaScript version.

A test file is a normal file: `i32(x)` there is [TSN150](errors/TSN150.md), because the function does not exist outside `*.xtr.ts` files. To build test inputs with the same semantics, `import { i32, f64 } from 'xtrjs/runtime'` in the test.

## Vitest

Vitest does not run Babel, so a `*.xtr.ts` file under Vitest has no `f64()`/`i32()` (`ReferenceError: i32 is not defined`). Add the XTR Vite plugin, which does what `xtrjs/babel` does in Jest: it checks the subset (a file outside it fails the test run with its TSN code) and defines `f64()`/`i32()` locally in each `*.xtr.ts` file:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';
import xtr from 'xtrjs/vitest';

export default defineConfig({ plugins: [xtr()] });
```

The plugin also rejects `i32()`/`f64()` used as values in normal files, test files included ([TSN150](errors/TSN150.md)), as `xtrjs/babel` does in Jest; import them from `xtrjs/runtime` there.

Without the plugin, one line in the config also works, but does not check the subset: `test: { setupFiles: ['xtrjs/runtime'] }` (it defines `f64()`/`i32()` as globals). The same `xtrjs/runtime` serves any other runner that executes the files directly (`node --test`, Bun): `import 'xtrjs/runtime'` once, before the `*.xtr.ts` modules.

## TypeScript

`npx tsc --noEmit` type-checks `*.xtr.ts` files like any other file (with the prelude that [`xtr init`](getting-started.md#3-npx-xtr-init) adds). The prelude also brings `lib.es2023.array` (`findLast`, `findLastIndex`, `toReversed`, `toSpliced`, `with`), `lib.es2024.collection` (`Map.groupBy`), `lib.es2024.string` (`isWellFormed`, `toWellFormed`) and `lib.es2025.collection` (`union`, `intersection` and the other `Set` methods), which XTR compiles and Hermes implements: the `lib` of `@react-native/typescript-config` does not include them, and without them `tsc` rejected them with TS2550. `tests/tsc-fixtures.test.ts` runs `tsc` with that `lib` over every test fixture. The subset rules are checked by the Babel plugin (Metro, Jest), by the build phase and by the ESLint plugin ([Editor and lint](#editor-and-lint)), not by `tsc`.

## Editor and lint

A `*.xtr.ts` file can type-check and run as JavaScript and still be outside the subset: for example `export function total(a: Meters, b: Meters): f64`, with `type Meters = f64`, passes `tsc`, but XTR rejects the alias ([TSN011](errors/TSN011.md)). Metro reports it when it bundles the file, and the Release build when it compiles it. The ESLint plugin `xtrjs/eslint` reports it while you type, in the editor and in `npx eslint .`:

```
calc/total.xtr.ts
  3:26  error  TSN011 unsupported type "Meters": use number (or i32, f64), boolean, string, a typed array (…), Array<T>, Map<K, V>, Set<T>, Date, a record type or void (see file:///…/node_modules/xtrjs/docs/errors/TSN011.md)  xtrjs/subset
  3:37  error  TSN011 unsupported type "Meters": …  xtrjs/subset

calc/mean.ts
  4:10  error  TSN150 `i32()` exists only in *.xtr.ts files (XTR prelude): in this file it throws `ReferenceError: i32 is not defined` at run time. Use Math.trunc(x) or `x | 0`, import { i32 } from 'xtrjs/runtime', or move this code into a *.xtr.ts file (as a type, `i32` is fine here) (see file:///…/node_modules/xtrjs/docs/errors/TSN150.md)  xtrjs/no-prelude-outside
```

`npx xtr init` sets it up when the app has an ESLint config, and `npx xtr doctor` checks it. It has four rules:

- **`xtrjs/subset`** (in `*.xtr.ts` files): every diagnostic of the compiler, computed by the compiler itself: TypeScript errors under the XTR options (`TSxxxx`), the subset rules, the Rust generation and the native boundary (`TSNxxx`), each at its line and column with a link to its page in `docs/errors/`.

  When the file has no errors of its own, it is also checked together with the other `*.xtr.ts` files of the app (the folder with the nearest `package.json`), like `xtr build` does: that adds [TSN042](errors/TSN042.md) (two files export the same name) and a record name declared in two files ([TSN045](errors/TSN045.md)); as in the build, these show up only when the other files have no errors either, and on the file that comes later in path order.

  Options: `{ project: false }` checks the file alone (like Metro), `{ typescript: false }` leaves `TSxxxx` errors to your TypeScript setup.
- **`xtrjs/prefer-nullish`** (in `*.xtr.ts` files, a warning): `x || d` where `x` is an optional number or string (`m.get(k) || 0`). It compiles, with JavaScript's result, but `||` also replaces `0`, `-0`, `NaN` and `''`; if you mean only a missing value, the editor offers the quick fix "Replace `||` with `??`" (not applied by `--fix`, because it changes the result for those values).
- **`xtrjs/boundary-cost`** (in `*.xtr.ts` files, a warning): an export that copies more across the boundary than the native work it does, so the call is likely slower than the same function in JavaScript: [TSN140](boundary.md#tsn140) (records or strings in an `Array`, with at most one cheap pass over them) and [TSN141](boundary.md#tsn141) (records as parameters of a function without loops, called in a loop from JavaScript). The message says what crosses, what it costs and what to do; the thresholds and the patterns are in [boundary.md](boundary.md). Silence one case with `// eslint-disable-next-line xtrjs/boundary-cost`.
- **`xtrjs/no-prelude-outside`** (in every other `.js`/`.ts` file, outside `node_modules`): the functions `i32()` and `f64()` only exist in `*.xtr.ts` files ([TSN150](errors/TSN150.md)). The prelude in `tsconfig.json` makes them visible to TypeScript everywhere, but outside a `*.xtr.ts` file a value use such as `i32(x)`, `const f = i32` or `typeof i32` throws a `ReferenceError` at run time. As types (`x: i32`) they are fine in any file: they are erased and mean `number`. A file that declares or imports its own `i32`/`f64` (for example `import { i32 } from 'xtrjs/runtime'`) is not affected. The same check stops the build in Metro, Jest and Vitest, with the same message; the rule shows it while you type.

For a field of an exported class that is not `#private` ([TSN090](errors/TSN090.md)), the editor offers the quick fix "Make `x` a #private field"; `npx eslint --fix` applies it by itself to TypeScript `private` fields.

**ESLint 8 with `.eslintrc.js`** (the React Native 0.89 template): `init` adds one entry to `extends`:

```js
module.exports = {
  root: true,
  extends: ['@react-native', require.resolve('xtrjs/eslint/legacy')],
};
```

`.eslintrc` loads plugins by package name (`eslint-plugin-<name>`), and the plugin is inside the `xtrjs` package: loading `xtrjs/eslint/legacy` makes the name `eslint-plugin-xtrjs` resolve to it in that ESLint process, and adds its rules for the right files. In a `.eslintrc.json`, use the path that `node -p "require.resolve('xtrjs/eslint/legacy')"` prints.

**ESLint 9 or later, or 8.57 with `eslint.config.js`** (flat config): `init` adds

```js
import xtr from 'xtrjs/eslint';

export default [
  ...xtr.configs.recommended,
  // the rest of your config
];
```

(`xtr.configs.recommended` also works as an argument of `defineConfig(…)` or `tseslint.config(…)`.) `*.xtr.ts` files are parsed by the TypeScript parser of your config (`@react-native/eslint-config` and `typescript-eslint` set it up); the rule only needs the file name and its text.

**After updating `xtrjs`, restart the editor's ESLint server** (in VS Code: *ESLint: Restart ESLint Server*). The server keeps the plugin it loaded at startup, so until then the editor shows the errors of the old version while `npx eslint .` shows the new ones.

**In the editor:** editor integrations such as VS Code's ESLint extension (`dbaeumer.vscode-eslint`) lint the unsaved text through ESLint's API, which the rule uses instead of the file on disk, so errors appear as you type with no extra setting. (Tested through ESLint's API, `lintText`, not inside VS Code.)

The first check takes about 0.2 s (TypeScript loads its library files once per ESLint process); after that each keystroke costs about 25–30 ms on a 330-line file, ESLint's own parsing included (about 15 ms when the file has errors, since then it is checked alone), and an unchanged text is cached.

The Node.js that runs ESLint must meet the same [requirement](getting-started.md#requirements) (22.18 or later); if your editor runs an older one, point it to yours (in VS Code, the `eslint.runtime` setting).

XTR uses its own TypeScript program (the prelude, `lib` ES2022 and the compiler's options), not the one of `typescript-eslint`: the app's program has another `lib`, other `types` and other options, and would give different errors than the build.

## Splitting code across files

As the code grows, split it into several `*.xtr.ts` files that import each other (`import { haversine, type Point } from './geo.xtr'`, `import * as geo from './geo.xtr'`, or a barrel with `export … from`): they all compile into the same native library, and a call from one file to another is a plain native call, with no JSI crossing. A `*.xtr.ts` file imports only from other `*.xtr.ts` files, also for types; see [Imports between files](language.md#imports-between-files). All exports of the app share one library, so export names must be unique across files ([TSN042](errors/TSN042.md)).

## Monorepos

In a monorepo (pnpm, npm or yarn workspaces) the `*.xtr.ts` files can also live in a shared package of the repository that the app depends on, for example `packages/core/src/geometry.xtr.ts` imported by `apps/mobile`. Metro compiles those packages from source like the app's own files, and so does XTR:

- The Release build (Xcode build phase and Gradle task) compiles the `*.xtr.ts` files of the app **and** of every package of the repository reachable through the `dependencies` of the app's `package.json` (and theirs, recursively). A package of the repository is one that `node_modules` links to a folder outside any `node_modules`, as pnpm, npm and yarn do for workspace packages and `file:` folders. `devDependencies` are not followed (they are not bundled), and packages installed from a registry never are.
- `babel.config.js` of the app applies to those files too (it is a project-wide Babel config), so the same `xtrjs/babel` validates and wraps them.
- The package that holds the files needs the prelude for its own `tsc` (`"files": ["node_modules/xtrjs/types/prelude.d.ts"]` in its `tsconfig.json`, with `xtrjs` as a `devDependency`), and its tests run the files as plain TypeScript: Jest through `xtrjs/babel` with no setup, Vitest with the `xtrjs/vitest` plugin (see [Vitest](#vitest)).
- Exported names stay unique across all those files ([TSN042](errors/TSN042.md)).

A shared package that other runtimes also import (a server, Deno, the web) should import its `*.xtr.ts` files only from where the app uses them, or export them under their own subpath (`"exports": { "./geometry.xtr": "./src/geometry.xtr.ts" }`), so the other runtimes never see `i32`/`f64`.

**pnpm.** pnpm keeps most packages out of the app's `node_modules`, and its `.bin` scripts add `node_modules/.pnpm/node_modules` to `NODE_PATH`. In an Expo app, `npx xtr init` therefore installs `babel-preset-expo` in the app (`npx expo install babel-preset-expo`) unless the app itself has it: Babel, inside the Xcode and Gradle builds, does not see `NODE_PATH`. With pnpm, add XTR with `pnpm add xtrjs@beta`.

## Metro's cache

Metro caches transformed files by their content and by the transformer's own version, but **not** by `babel.config.js` or by the Babel plugins it lists. After adding `xtrjs/babel` ([`xtr init`](getting-started.md#3-npx-xtr-init)) or installing a new XTR version, restart Metro once with:

```sh
npx react-native start --reset-cache
```

Otherwise Metro can serve `*.xtr.ts` files transformed before the change (without validation, or with an older XTR). Editing a `*.xtr.ts` file always invalidates its own entry. Release builds bundle from a clean cache.

## Updating XTR

Run `npm install xtrjs@beta` again; `npx xtr --version` shows the version you have. Read the release notes in [CHANGELOG.md](../CHANGELOG.md) first: while XTR is in beta a release can change the language rules. Then:

- CocoaPods: `cd ios && pod install` (the pod's version changed);
- Swift Package Manager: `npx react-native spm update`;
- Android: nothing (Gradle picks the new library up on the next build);
- restart Metro with `--reset-cache`.
