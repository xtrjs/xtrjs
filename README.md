# XTR

[![CI](https://github.com/xtrjs/xtrjs/actions/workflows/ci.yml/badge.svg)](https://github.com/xtrjs/xtrjs/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/xtrjs/xtrjs?include_prereleases&label=release)](https://github.com/xtrjs/xtrjs/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Hire me](https://img.shields.io/badge/hire%20me-available-2ea44f)](https://www.linkedin.com/in/juanpaternina/)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-ffdd00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/juanpaternina)

XTR lets you write the slow parts of a React Native app in TypeScript and run them as native code. It compiles a typed subset of TypeScript to Rust and exposes it to React Native through JSI.

**Documentation: [xtrjs.github.io/xtrjs](https://xtrjs.github.io/xtrjs/)**

[![88-second video. Heavy logic is slow in React Native and the usual fix is writing a native module in Swift and Kotlin; with XTR you keep writing TypeScript in *.xtr.ts files, which run as JavaScript in Debug and as native Rust in Release. 100 runs of one trip search in Praça take 3.04 s in JavaScript and 0.29 s with XTR. Sorting and filtering 100,000 items is 14 to 30 times faster (Hermes on a Mac), and async exports run off the JavaScript thread. Then the four steps to add it to an app.](docs/video/xtr-intro.gif)](docs/video/xtr-intro.mp4)

```ts
// src/add.xtr.ts
export function add(a: number, b: number): number {
  return a + b;
}
```

```ts
// anywhere in the app
import { add } from './add.xtr';
```

While you develop, `add` runs as JavaScript. In a Release build it runs natively.

## Start here

- [Quick start](docs/quick-start.md): your first native function
- [Installation](docs/installation.md): add XTR to your app, or [let an AI agent do it](docs/ai-setup.md)
- [Stores](docs/stores.md): state that updates your screen
- [How XTR works](docs/how-it-works.md), including its [limits](docs/how-it-works.md#limits)

## Status

**Public beta.** Install it with `npm install xtrjs@beta`. The language subset, the generated code and the setup can still change between beta releases (see [CHANGELOG.md](CHANGELOG.md) and [versions](docs/releasing.md)). Bug reports are very welcome, above all a result that differs between Debug and Release.

iOS, Android and Expo development builds work: see [what was tested](docs/getting-started.md#tested-with).

## Contributing

Issues and pull requests are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) first. Error pages marked *pending* describe features that are not implemented yet and are good places to start. Report security problems privately (see [SECURITY.md](SECURITY.md)).

## License

[MIT](LICENSE).
