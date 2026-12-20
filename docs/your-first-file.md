# Your first `.xtr.ts` file

A `.xtr.ts` file is TypeScript. It holds the work of your app: calculations, searches, parsing. Your components stay where they are and call it.

**You will learn**

- What you can write in a `.xtr.ts` file
- What to do when XTR says no

## Functions and numbers

Export a function to use it from your app. Write the type of each parameter and of the result.

```ts
// src/stats.xtr.ts
export function average(values: Float64Array): number {
  let total = 0;
  for (const v of values) total += v;
  return values.length > 0 ? total / values.length : 0;
}
```

`number` works as it always does.

A function you do not export is a helper for this file only.

## Objects and arrays

Describe the shape of your objects with a `type`.

```ts
// src/shop.xtr.ts
export type Product = { name: string; price: number; inStock: boolean };

export function affordable(products: Product[], budget: number): Product[] {
  const result: Product[] = [];
  for (const p of products) {
    if (p.inStock && p.price <= budget) result.push({ name: p.name, price: p.price, inStock: true });
  }
  result.sort((a, b) => a.price - b.price);
  return result;
}
```

Arrays of objects are copied on the way in and on the way out. That is fine when the function does real work. See [Crossing the boundary](boundary.md) when speed matters.

## Text and maps

Use a `Map` when your keys are not known in advance.

```ts
// src/words.xtr.ts
export function countWords(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of text.toLowerCase().split(' ')) {
    if (word !== '') counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}
```

## Keep data between calls

Some data you prepare once and ask about many times. Put it in an exported class.

```ts
// src/search.xtr.ts
export class Search {
  #names: string[];

  constructor(names: string[]) {
    this.#names = names.map((n) => n.toLowerCase());
  }

  find(prefix: string): string[] {
    return this.#names.filter((n) => n.startsWith(prefix.toLowerCase()));
  }
}
```

```ts
// anywhere in your app
import { Search } from './search.xtr';

const search = new Search(['Lisbon', 'Porto', 'Covilhã']);
search.find('po'); // ['porto']
```

The list is sent once. Each `find` only sends the text you are looking for. Fields of an exported class start with `#`.

A class does not update your screen. For that, use a [store](stores.md).

## Errors

Throw and catch as you always do.

```ts
// src/price.xtr.ts
export function discount(price: number, percent: number): number {
  if (percent < 0 || percent > 100) {
    throw new RangeError('percent must be between 0 and 100');
  }
  return price - (price * percent) / 100;
}
```

Your app catches it like any other error.

## Long work

Mark a function `async` to run it away from the JavaScript thread, so your app stays responsive.

```ts
// src/primes.xtr.ts
export async function countPrimes(limit: number): Promise<number> {
  let count = 0;
  for (let n = 2; n <= limit; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        prime = false;
        break;
      }
    }
    if (prime) count++;
  }
  return count;
}
```

In a Debug build it still runs on the JavaScript thread.

## What you cannot write

XTR accepts a part of TypeScript. For example, there is no `any`, no regular expressions and no `Record<string, T>` (use a `Map`). Components, hooks and calls to the camera or the network stay in your regular files.

If you write something XTR does not accept, you see an error with a code, like `TSN008`, and a way to rewrite it. Your editor shows it while you type if your app uses ESLint.

Two things to remember:

- Export names must be unique across all your `.xtr.ts` files.
- A `.xtr.ts` file can only import from other `.xtr.ts` files (and from `xtrjs/store`, to write a [store](stores.md)).

## Next steps

- [Stores](stores.md): keep state and update your screen when it changes
- [Examples](../docs-site/pages/examples/index.md): larger files you can copy
- [Language reference](language.md): every rule
- [Error codes](errors/README.md): what each error means
