# Word count and top words

In this example you count the words of a text and get the most frequent ones. You will see strings, a `Map<string, number>` and a sort with a comparator, all running as native code.

<<< @/docs-site/examples/word-count.xtr.ts

## Calling it

```ts
import { topWords, wordCount } from './word-count.xtr';

const text = 'The cat and the hat. The END, and the café: café!';
wordCount(text);
topWords(text, 3);
```

`wordCount(text)`:

<!-- check: word-count.count -->
```text
11
```

`topWords(text, 3)`:

<!-- check: word-count.top -->
```json
[{"word":"the","count":4},{"word":"and","count":2},{"word":"café","count":2}]
```

## Notes

- `let start: i32 = -1` is an `i32` (a 32-bit whole number) because `slice(start, i)` needs an integer, and the compiler must be able to prove it. With `let start = -1` (a `number`) the file is rejected with [TSN110](../../../docs/errors/TSN110.md): JavaScript would truncate a fraction there, and your program has to say how.
- The comparator never returns `0` for two different words, so the order is the same in every engine (see *sort with a comparator* in [Known differences](../../../docs/language.md#known-differences-between-javascript-and-native)).
- `toLowerCase` of non-ASCII text (`café`) calls the same platform function Hermes uses (CoreFoundation on iOS, Hermes's own Java class on Android).

## What crosses to native code

The text crosses once. It is read natively only because its characters are used. The result is three small records.

Returning an array of records copies each record on its way back to JavaScript. Three records cost nothing measurable; a hundred thousand would (see [Crossing the boundary](../../../docs/boundary.md)).
