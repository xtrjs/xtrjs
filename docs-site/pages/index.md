---
layout: home
hero:
  name: XTR
  text: Typed TypeScript, compiled to Rust, for React Native
  tagline: Write hot code once in a *.xtr.ts file. Debug runs it as JavaScript; Release runs it natively, with the JavaScript version as the fallback. Native code gives exactly JavaScript's result, or the compiler rejects the file and says why.
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: Examples
      link: /examples/
    - theme: alt
      text: When it pays off
      link: /performance/
features:
  - title: One file, two builds
    details: A *.xtr.ts file is valid TypeScript. In Debug it runs as JavaScript in Hermes, with Fast Refresh and the debugger. In Release each export is replaced by its native Rust version, loaded through JSI.
  - title: Exact, or rejected
    details: The subset accepts only code whose meaning is the same in JavaScript and in Rust. Anything else is a TSN error at its line, in Metro, in the editor and in the Release build, with the fix.
  - title: Measured on devices
    details: Performance is measured, and each number says where it was measured, on the host, the iOS simulator, the Android emulator, a physical iPhone 16 and a physical moto g8 plus.
  - title: Fits a normal app
    details: npm install, npx xtr init, build in Release. No Podfile line, no MainApplication change, no Metro config. Bare React Native and Expo development builds.
---

<div class="vp-doc" style="max-width: 760px; margin: 48px auto 0">

## In thirty seconds

```ts
// src/ema.xtr.ts
export function ema(values: Float64Array, period: number): Float64Array {
  if (values.length === 0) return new Float64Array(0);
  const k = 2 / (period + 1);
  const out = new Float64Array(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}
```

```ts
// anywhere in the app: an ordinary import
import { ema } from './src/ema.xtr';
```

![Bar chart of ema over 1 million values: 42.5 ms in Hermes against 1.69 ms native on a physical iPhone 16, and 276 ms against 9.44 ms on a physical moto g8 plus.](../../docs/charts/ema.svg)

On a physical iPhone 16, `ema` over 1 million values took 1.69 ms natively against 42.5 ms in Hermes; on a physical moto g8 plus, 9.44 ms against 276 ms ([measurements](../../docs/measurements/devices-2026-12-13.md)). Small calls and copied data can make native code slower than JavaScript: read [when it pays off](./performance/index.md) before moving a function.

In a real app: [Praça](https://getpraca.app), the city app of Covilhã, Portugal (live bus arrivals and journey planning, on iPhone and Android), is the test bed: an experimental port of its core to XTR, not the version in the stores, runs trip search about 9× and walking 7–9× faster than in Hermes with identical results (iOS simulator and Android emulator) ([case study](./performance/praca.md)).

XTR is in **public beta**. It is not on the npm registry yet: the [getting started guide](../../docs/getting-started.md) installs it from the tarball of a [GitHub release](https://github.com/xtrjs/xtrjs/releases).

</div>
