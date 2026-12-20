# Quick start

XTR lets you write the slow parts of a React Native app in TypeScript and run them as native code.
You keep writing TypeScript. In Release builds, XTR turns those files into Rust for you.

**You will learn**

- How to write your first native function
- How to call it from your app
- When it is worth doing

Already have XTR installed? Keep reading. If not, start with [Installation](installation.md).

## Write a function

Say your app draws a price chart and needs an exponential moving average (EMA). Put the function in a file
that ends in `.xtr.ts`:

```ts
// src/ema.xtr.ts
export function ema(prices: Float64Array, period: number): Float64Array {
  const result = new Float64Array(prices.length);
  if (prices.length === 0) return result;

  const k = 2 / (period + 1);
  result[0] = prices[0];
  for (let i = 1; i < prices.length; i++) {
    result[i] = prices[i] * k + result[i - 1] * (1 - k);
  }
  return result;
}
```

There is nothing new here: it is ordinary TypeScript. The file name is what tells XTR to compile it.

## Call it

Import it like any other function:

```tsx
// src/PriceChart.tsx
import { ema } from './ema.xtr';

export function PriceChart({ prices }: { prices: Float64Array }) {
  const average = ema(prices, 20);
  return <Chart lines={[prices, average]} />; // Chart stands for your chart component
}
```

## Run it

While you develop, run your app as usual. The function runs as JavaScript, so Fast Refresh and the debugger
work as always.

To run it natively, make a Release build:

```sh
npx react-native run-ios --mode Release
npx react-native run-android --mode release
```

That is all. Your code does not change between the two.

## Is it faster?

We timed this function with 1 million prices, in Release builds, on two physical phones and on the simulator
and emulator of a MacBook Pro (M1 Pro):

| Where it ran | JavaScript | Native |
| --- | --- | --- |
| iPhone 16 (physical phone) | 42.5 ms | 1.69 ms |
| moto g8 plus (physical phone, 2019) | 276 ms | 9.44 ms |
| iOS simulator, on the MacBook | 56.6 ms | 2.92 ms |
| Android emulator, on the MacBook | 119 ms | 9.2 ms |

The native time includes passing the data from JavaScript and back. Take the phones as your reference: the
simulator and emulator use the computer's processor, and emulator times change a lot from run to run.

Not every function gets faster. Moving data between JavaScript and native code has a cost, so a small function
that you call many times can end up slower. Good candidates do a lot of work in each call: loops over large
arrays, searches, parsing.

## What if XTR cannot compile my code?

XTR accepts a subset of TypeScript. If you use something it does not support, you get an error on that line,
in your editor and in the build, with a suggestion for how to write it instead. XTR is built so that native code gives
the same result as JavaScript; the few exceptions are listed in
[Known differences](language.md#known-differences-between-javascript-and-native).

## Next steps

- [Your first `.xtr.ts` file](your-first-file.md): what you can write inside one
- [Stores](stores.md): keep state in native code and update your screen when it changes
- [How XTR works](how-it-works.md): for the curious
