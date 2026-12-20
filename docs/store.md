# Stores: state that tells React when it changes

This is the full reference for stores: every method, rule and limit, and what they cost.

**New to stores?** Start with [Stores](stores.md).

## What a store is

A **store** is an exported class of a `*.xtr.ts` file that extends `Store` from `xtrjs/store`.

- Its state lives where the rest of the file runs: natively in Release, in JavaScript in Debug and in Jest.
- An **action** is a call from JavaScript into the store. When one changes the state, the store notifies its
  subscribers once.
- `useStore` then renders again only the components whose selector result changed. A **selector** is the function that
  picks what you read from the store.

A store holds two kinds of data:

- ordinary fields: numbers, strings, arrays, maps, records and anything else an
  [exported class](language.md#exported-classes-state-across-calls) can keep;
- [tables](#tables-keyed-rows): keyed collections of rows, read as snapshots, for lists that change a few rows at a
  time.

`persist` keeps a store in a file and loads it when the app starts again ([Saving a store](#saving-a-store)).

A store pays off for large state that changes often, and costs more than plain JavaScript for small state: see
[When not to use a store](store-when-not.md) before choosing one.

## How this page is organised

1. **Using a store:** [Declaring a store](#declaring-a-store), [Using it from the app](#using-it-from-the-app) and
   [When subscribers are notified](#when-subscribers-are-notified).
2. **Lists:** [Tables: keyed rows](#tables-keyed-rows).
3. **Keeping it on disk:** [Saving a store](#saving-a-store).
4. **Underneath:** [Debug and Release](#debug-and-release) (how the same file runs in each build) and [Cost](#cost).

## Declaring a store

You declare a store as a class. This section shows one, then lists the rules.

```ts
// cart.xtr.ts
import { Store } from 'xtrjs/store';

export class Cart extends Store {
  #prices: f64[] = [];
  #label: string;
  constructor(label: string) {
    super();
    this.#label = label;
  }
  add(price: f64): void { this.#prices.push(price); }
  clear(): void { this.#prices = []; }
  rename(label: string): void { this.#label = label; }
  get label(): string { return this.#label; }
  get count(): i32 { return this.#prices.length; }
  total(): f64 {
    let s: f64 = 0;
    for (const p of this.#prices) s += p;
    return s;
  }
}

export function addAll(cart: Cart, prices: Float64Array): void {
  for (const p of prices) cart.add(p);
}
```

A store is an exported class, with the same rules: `#private` fields ([TSN090](errors/TSN090.md)), no static methods,
no `abstract` and no generics ([TSN091](errors/TSN091.md)). `extends Store` is the only `extends` an exported class
may have. On top of that ([TSN151](errors/TSN151.md)):

- The class is exported, and its constructor, if it has one, starts with `super()` without arguments and calls it only
  there.
- A store is created in JavaScript, never with `new` inside a `*.xtr.ts` file.
- A store can be a parameter only of an exported function (`addAll` above), of a `#private` member, of a member of a
  class that is not exported, or of a function of the file that is not exported. It is never a parameter of a public
  member of an exported class, stores included, and never kept in a field, an array, a map, a record or an optional.
- A public member of a store does not take an instance of another exported class. Pass the instance's data, or write
  an exported function that takes both.
- No class extends a store inside a `*.xtr.ts` file.
- A `*.xtr.ts` file imports only `Store`, [`Table`](#tables-keyed-rows) and the types `Row`, `Rows` and
  [`Transient`](#fields-that-are-not-saved-transient) from `xtrjs/store` ([TSN100](errors/TSN100.md)). `subscribe`
  belongs to the app's code.

Every rule keeps the same guarantee: a store changes only inside a call that comes from JavaScript. So the JavaScript
wrapper around that call sees every change, in Debug and in Release alike.

## Using it from the app

You create the store once, then call it and read it.

Create it outside React:

```ts
// stores.ts
import { Cart } from './cart.xtr';

export const cart = new Cart('main');
```

Call its members from event handlers, effects or anywhere else. Each call from JavaScript is an action:

```tsx
<Button title="Add" onPress={() => cart.add(9.5)} />
```

### `useStore`

`useStore` reads a store from a React component.

```tsx
import { useStore } from 'xtrjs/react';
import { cart } from './stores';
import type { Cart } from './cart.xtr';

const total = (c: Cart) => c.total();

function Total() {
  const value = useStore(cart, total);
  return <Text>{value.toFixed(2)}</Text>;
}
```

`useStore(store, selector)` returns the selector's result and renders the component again when that result changes. It
is `useSyncExternalStore` over the same core as `subscribe`.

An inline selector works, including one that depends on props (`(c) => c.price(id)`): the latest one is always used,
and an inline selector that builds a new array on every call does not loop.

Still, prefer a selector defined outside the component, or kept with `useCallback`: an inline one is a new function on
every render, and `useStore` subscribes again each time.

**In a render, read the store only through `useStore`.** A store changes in place: the object stays the same while its
state changes.

React Compiler memoises what a component computes from values that keep their identity, so a direct call such as
`cart.total()` in the render runs once and its result stays on the screen after the cart changes.

Without the compiler the same code is still wrong: the component does not render again when only the total changes.

```tsx
const count = (c: Cart) => c.count;

// Wrong: React Compiler computes cart.total() on the first render and keeps it.
function StaleSummary() {
  const n = useStore(cart, count);
  return <Text>{n} items, {cart.total().toFixed(2)}</Text>;
}

// Right: every value the render shows comes from a selector (`total` is the one above).
function Summary() {
  const n = useStore(cart, count);
  const value = useStore(cart, total);
  return <Text>{n} items, {value.toFixed(2)}</Text>;
}
```

The same holds for an exported function that reads the store (`coinOf(market, id)`) and for a store passed as a prop:
put the call in a selector. Event handlers and effects can call the store directly: they run when something happens,
not during the render.

`xtrjs/react` imports only `react` and `xtrjs/store`. React is an optional peer dependency of `xtrjs` (`>=19`): an app
without React can use `xtrjs/store` alone. React 18 is not supported: React Native 0.88 and later already need React
19.

### `subscribe`

`subscribe` runs your own function when a result changes, with or without React.

```ts
import { subscribe } from 'xtrjs/store';

const stop = subscribe(cart, (c) => c.count, (count, previous) => console.log(`${previous} → ${count}`));
cart.add(1); // logs "0 → 1"
stop();
```

`subscribe(store, selector, listener)` runs the selector once to remember its result and returns the function that
stops the subscription. It does not call the listener right away. After each action, it calls `listener(value,
previous)` if the result changed.

## When subscribers are notified

This section explains when a change reaches your components. What you can rely on is point 4; points 1 to 3 are how unneeded work is avoided.

1. **What changed.** For each public member, the compiler computes which fields it reads and which it may write,
   through `#private` methods, accessors and functions of the file.
   - It follows the names that stand for a field or a part of it (a local, a `for … of` variable, the parameter of a
     callback of `map`, `find`, `reduce`…), so a getter that sums the prices of a list of records only reads it.
   - When it cannot tell, it counts a write.
   - An exported function that takes a store is one action that reads and writes all the store's fields.
2. **When.** When the outermost action called from JavaScript returns, or throws, the store notifies once,
   synchronously, on the JavaScript thread.
   - A member that calls other members, or a loop of a thousand `add` calls in `addAll`, is one action and one notice.
   - A call that writes nothing notifies nobody: when the compiler counted a write it could not be sure of, the
     selectors run again, give equal results, and no listener is called.
3. **Whom.** Only the subscriptions whose selector last read a field that the action may have written.
4. **What they see.** The selector runs again and its result is compared with the previous one. If they are equal, the
   listener is not called, the component does not render, and the previous object is kept.

Points 1 to 3 are an optimisation. The number of times a selector runs is not part of the contract, and it may run
more often than strictly needed. Point 4 is the contract.

**The comparison.** Results are compared by their full value, at any depth: arrays with the same prototype, the same
length and equal items (so a `Rows` and a plain array with the same rows are different), plain objects (literal
objects and records, also without a prototype) with the same keys and equal values, maps and sets with equal entries
in the same order, dates with the same time, and typed arrays of the same type with the same items.

So `[[1]]` equals `[[1]]`, and a selector that returns new records every time does not notify while they hold the same
values.

Anything else is compared with `Object.is`: numbers (`NaN` equals `NaN`, `0` differs from `-0`), strings, instances of
classes and functions. A value nested more than 64 levels deep, or one that contains itself, is taken as different.

Comparing a large result takes time on every run of its selector: return what the screen needs.

### Edge cases

These are the less common situations, and what happens in each.

- **An action throws.** What it already wrote stays written, as in JavaScript, and the store notifies as usual. Then
  the action's error continues on its way. There is no rollback. If a subscriber also throws during that notice, the
  action's error is the one that comes out.
- **A subscriber throws.** The other subscribers are still notified. Then the first error is thrown from the action,
  after its changes are written.
- **A subscriber calls an action.** That is allowed.
  - On the same store, the new notice waits for the current one to finish and then runs as another round.
  - If subscribers keep changing the store for 100 rounds, the action throws `[xtr] Cart: subscribers keep changing
    the store (100 rounds)`.
  - The wait is per store: an action on another store, called from a subscriber, notifies that store's subscribers
    right away, inside the current notice.
- **A subscriber stops itself or another one during a notice.** A stopped subscription is not called again, also in
  the notice that is running.
- **A selector calls something that writes.** Only the call the selector makes is checked, a member of the store or an
  exported function that takes it, not the members that call makes in turn: in Release those run inside native code,
  where JavaScript cannot see them, and Debug lets them through as well.

  If the compiler is sure the call writes, it throws before it runs, in Debug and in Release: `[xtr] Cart.add changes
  the store: a selector only reads` for a member that assigns a field, calls `push` on it and so on (even inside an
  `if`), and `[xtr] addAll changes the store: a selector only reads` for an exported function that, during the call,
  calls such a member or setter on the store or passes it to a function of the file that does.

  If the compiler is not sure (the write goes through a value passed to another function, or sits in a closure that
  may run later), the call runs: if it does write, the state changes and nobody is notified, in both builds. Selectors
  never notify, so this cannot start a loop. Keep selectors to getters and methods that only read.
- **A selector reads another store.** A selector reads a single store: calling a member of another store inside it
  throws `[xtr] the selector reads another store: subscribe to each store separately`. Subscribe to each store, or
  call `useStore` once per store, and combine the results in JavaScript.
- **A selector computes in JavaScript** (`(c) => c.total() > 100`): that works. What it read is what it called.
- **The selector changes between renders** (`(c) => c.price(id)` with another `id`): `useStore` always uses the latest
  one.
- **A selector throws during a notice.** With `useStore`, the action does not throw: the component renders again, the
  selector throws during that render, and the nearest error boundary catches it.
  - If the same action makes a parent unmount the component first (a row whose item was just removed), nothing is
    reported.
  - With `subscribe`, the error is thrown from the action, after the other subscribers are notified.
- **Instances of helper classes in fields.** Two fields can hold the same instance of another class (one that is not a
  store), so a change through one is seen through the other.
  - The compiler therefore treats every field that may hold such an instance as one: an action that changes one of
    them makes the selectors that read any of them run again.
  - If one of those classes can hold a function value, every field of the store is treated that way.
  - The results are the same; selectors only run more often.
- **More than 31 fields.** Fields are tracked as bits: from the 31st field on, they share one, and a change to any of
  them makes the selectors of all of them run again.
- **A JavaScript subclass of a store** (in the app's code, not in a `*.xtr.ts` file) works: inherited members notify.
  - Its own methods are not wrapped, so one that calls two inherited actions notifies twice.
  - A member it overrides is used when the store's own members call it in Debug, but not natively in Release, as with
    any exported class.
- **An `async` export** cannot take a store ([TSN063](errors/TSN063.md)): it runs on another thread, and a store is
  used only on the JavaScript thread.

## Tables: keyed rows

A table is a keyed collection of rows inside a store: `Table<T>` from `xtrjs/store`, kept in a `#private` field, where
`T` is a flat record and one of its fields is the key. It is for many records of one shape that the app finds by key,
shows as a page or a top n, and changes a few at a time: prices, messages, stops of a line.

Three things make it different from an array of records in a field:

- **A row is a snapshot.** What a read gives does not change when the table changes later. In JavaScript it arrives
  frozen.
- **An unchanged row keeps its object.** In Release, within a subscription or a `useStore` component, a row that did
  not change is the same object from one result to the next, so `React.memo` on a row component skips it.
- **A top n does not sort the table.** `rows().sort(cmp).slice(0, n)` keeps only the best n rows natively, when the
  compiler recognises the comparator.

### A complete example

This example has a store with a table, and two ways to show it.

The store:

```ts
// market.xtr.ts
import { Store, Table, type Row, type Rows } from 'xtrjs/store';

export type Coin = { id: i32; name: string; price: f64 };

export class Market extends Store {
  #coins = new Table<Coin>('id');

  load(json: string): void { this.#coins.replaceAll(JSON.parse(json) as Coin[]); }
  add(id: i32, name: string, price: f64): void { this.#coins.set({ id, name, price }); }
  setPrice(id: i32, price: f64): boolean { return this.#coins.patch(id, { price }); }
  applyTick(ids: Int32Array, prices: Float64Array): void {
    for (let i: i32 = 0; i < ids.length && i < prices.length; i++) this.#coins.patch(ids[i], { price: prices[i] });
  }
  remove(id: i32): boolean { return this.#coins.remove(id); }

  get size(): i32 { return this.#coins.size; }
  coin(id: i32): Row<Coin> | undefined { return this.#coins.get(id); }
  page(ids: i32[]): Rows<Coin> { return this.#coins.pick(ids); }
  top(n: i32): Rows<Coin> {
    return this.#coins.rows().sort((a, b) => b.price - a.price).slice(0, n);
  }
}
```

The app creates it once and calls its members, as with any store:

```ts
// stores.ts
import { Market } from './market.xtr';

export const market = new Market();

market.load('[{"id":1,"name":"BTC","price":64000},{"id":2,"name":"ETH","price":3100},{"id":3,"name":"SOL","price":140}]');
market.top(2).map((c) => c.name);           // ['BTC', 'ETH']
market.setPrice(3, 70000);                  // true
market.setPrice(9, 1);                      // false: there is no row 9
market.page([3, 9, 1, 3]).map((c) => c.id); // [3, 1, 3]
```

A feed of prices goes in through one action, however many rows it changes: one call of `applyTick` is one notice.

A list of the top 20, with one subscription for the whole list and a row component that renders only when its row
changed:

```tsx
// TopCoins.tsx
import { memo } from 'react';
import { FlatList, Text } from 'react-native';
import { useStore } from 'xtrjs/react';
import type { Row } from 'xtrjs/store';
import type { Coin, Market } from './market.xtr';
import { market } from './stores';

const top20 = (m: Market) => m.top(20);

export function TopCoins() {
  const coins = useStore(market, top20);
  return <FlatList data={coins} keyExtractor={(c) => String(c.id)} renderItem={({ item }) => <CoinRow coin={item} />} />;
}

const CoinRow = memo(function CoinRow({ coin }: { coin: Row<Coin> }) {
  return <Text>{coin.name} {coin.price.toFixed(2)}</Text>;
});
```

A row component subscribed to its own row, for a few rows spread over a screen (a watchlist, a detail view):

```tsx
// WatchedCoin.tsx
import { useCallback } from 'react';
import { Text } from 'react-native';
import { useStore } from 'xtrjs/react';
import type { Market } from './market.xtr';
import { market } from './stores';

export function WatchedCoin({ id }: { id: number }) {
  const coin = useStore(market, useCallback((m: Market) => m.coin(id), [id]));
  if (coin === undefined) return <Text>{id}: not listed</Text>;
  return <Text>{coin.name} {coin.price.toFixed(2)}</Text>;
}
```

Both work. They cost differently: see [Cost of tables](#cost-of-tables).

### Declaring a table

You declare a table as a private field.

```ts
#coins = new Table<Coin>('id');
#coins: Table<Coin, 'id'> = new Table('id');   // the same, with the key in the type
```

- **Where.** Only as a `#private` field of a store, created in the field's declaration. It is never assigned, passed,
  returned or kept anywhere else: empty it with `clear()` and refill it with `replaceAll(rows)`
  ([TSN152](errors/TSN152.md)).
- **The key** is a string literal naming a required field of type `i32` or `string` (an `f64` cannot be a key: declare
  the field `i32`).
  - Keys are compared as `Map` keys are: a string by its exact code units, an `i32` by value.
  - TypeScript checks the key's type in `get`, `patch` and the rest, and keeps the key out of `patch`, only when the
    key is in the type (`Table<Coin, 'id'>`).
  - The compiler checks both in every form ([TSN152](errors/TSN152.md)).
- **One field.** For change tracking a table is one field of the store, like an array: any write to it is a change of
  that field, whichever rows it touched (see [Cost of tables](#cost-of-tables)).

### Operations and queries

These are the calls a table has.

Writes. Each one is an action's write, and a member that makes one is one the compiler is sure writes: a selector that
calls it throws.

| operation | returns | an id that is not there | a repeated id |
|---|---|---|---|
| `set(row)` | nothing | adds the row at the end | replaces the row with that key, in the same place |
| `patch(id, { field: value })` | `true` if the row is there | `false`, nothing written | |
| `remove(id)` | `true` if the row was there | `false` | |
| `clear()` | nothing | | |
| `replaceAll(rows)` | nothing | | keeps the first place and the last value |

Reads:

| query | returns | an id that is not there | a repeated id |
|---|---|---|---|
| `get(id)` | `Row<T> \| undefined` | `undefined` | |
| `has(id)` | `boolean` | `false` | |
| `size` | `i32`, the number of rows | | |
| `rows()` | `Rows<T>`: every row, in insertion order | | |
| `pick(ids)` | `Rows<T>`: the rows of `ids` (an array, or an `Int32Array` for an `i32` key), in the order of `ids` | left out | its row again |

- **Order** is insertion order, as in a `Map`. Replacing a row with `set` or changing it with `patch` keeps its place.
  A key removed and set again goes to the end.
- **`set` copies** the declared fields of the object it is given.
  - It never keeps that object, and leaves out properties the record does not declare.
  - So does `replaceAll`, which also takes rows of the same row type: the natural way to prune a table is
    `this.#coins.replaceAll(this.#coins.rows().filter((c) => c.price > 0))`.
  - The rows are read before the table is emptied, in both builds.
- **`patch`** takes an object literal of the fields to change, without the key, and writes each field in place.
  - A value that may be `undefined` is refused, so an optional field is cleared only by writing `undefined`
    (`patch(id, { note: undefined })`).
  - To change the key, `remove` the row and `set` it again ([TSN152](errors/TSN152.md)).
- **A write with the same values** still replaces the row: it gets a new object. Subscribers whose result is equal by
  value are still not notified, and keep their previous object ([the comparison](#when-subscribers-are-notified)).

A `Rows<T>` is a list of rows. In a `*.xtr.ts` file it has `length`, a number index (`rows[i]`), `for … of`, and five
methods:

| method | returns |
|---|---|
| `filter((row, i) => boolean)` | a new `Rows` |
| `sort((a, b) => number)` | a new `Rows`, in a stable order; the one it is called on does not change |
| `slice(start?, end?)` | a new `Rows` |
| `map((row, i) => value)` | a plain array |
| `reduce((acc, row, i) => acc, init)` | the value; the initial value is required |

The other methods of an array, a `this` argument, a callback with a third parameter, and `sort`, `filter` or `slice`
as a statement (which would do nothing) are [TSN154](errors/TSN154.md).

In JavaScript a `Rows` is a frozen `Array` (`Array.isArray` is true) whose own `filter`, `sort` and `slice` give a new
`Rows`, so it can be the `data` of a `FlatList`, and the read-only array methods work on it.

`push`, `splice`, `reverse` and `Array.prototype.sort` throw a `TypeError` and change nothing.

### Rows are snapshots

A row keeps what was read, whatever the table does afterwards. This holds inside the store and in JavaScript, in Debug
and in Release:

```ts
const eth = market.coin(2)!;
market.setPrice(2, 3200);
eth.price;                // 3100: what was read
market.coin(2)!.price;    // 3200
Object.isFrozen(eth);     // true
```

- **Frozen in JavaScript.** Rows and `Rows` arrive frozen. Writing a field fails (a `TypeError` in strict-mode code,
  which modules are). Change the table instead: `market.setPrice(id, price)`.
- **Inside the store too.** A member may read rows, change the table and still use what it read: the rows it holds
  keep their values. `for (const c of this.#coins.rows()) this.#coins.patch(c.id, { price: c.price / 2 })` works.
- **A plain record result is a copy.** A public member or an exported function that declares the plain record as its
  result returns a fresh, unfrozen object on every call, in both builds:

  ```ts
  plain(id: i32): Coin | undefined { return this.#coins.get(id); }   // a new, writable Coin on each call
  ```

  Nothing is reused for such a result, so `React.memo` cannot skip it. Declare `Row<Coin>` unless the caller needs to
  write the object.

Because a row is a snapshot, the compiler keeps a `Row` or `Rows` out of places where it would quietly go stale or
change by another path ([TSN154](errors/TSN154.md)): a field, an array, a map, a record, a tuple, a parameter that
comes from JavaScript, and a place that expects the plain record (`const c: Coin = row`).

Keep the key and read the row again when needed (`#selected: i32`, then `this.#coins.get(this.#selected)`); from
JavaScript, pass ids, not rows.

What reads a row's fields is fine: `r.price`, destructuring (`const { price, name } = r`, `for (const { price } of
this.#coins.rows())`), and a `#private` member or a function of the file that is not exported and only reads the
record it takes (`function worth(c: Coin): f64 { return c.price * c.units; }`).

Natively such a function reads the row's record in place, without a copy.

`console.log(row)` gives the console a frozen object in both builds; like a plain record, only a row without optional
or `| null` fields can be logged whole ([TSN050](errors/TSN050.md)): log its fields otherwise.

### The same object for an unchanged row

This section is about which rows keep the same object, so that `memo` can skip them.

**In Release**, the bridge keeps the objects of the rows each subscription and each `useStore` component last read:

- A row that did not change is the same frozen object from one result to the next.
- A list whose rows did not change (`rows()`, `pick`, a top n…) is the same array.
- A row that changed (a `set` or a `patch`, even with the same values) is a new object; the rest of the list keeps its
  objects. After one price changes in the top 20, the new array has 19 of the previous objects.

So `React.memo` on a row component works without extra code: the list renders again, and only the rows that changed
render. The bridge keeps only the rows of the last two results of each reader, and forgets them when the subscription
stops or the component unmounts: walking 10,000 rows in pages of 50 with one reader keeps at most 100.

**Outside a subscription** nothing is reused in Release: each call (`market.coin(1)` twice) gives new objects.

**In Debug** (and Jest, and [Release falling back to JavaScript](#debug-and-release)) there is no bridge. The
JavaScript table happens to give the same object for a row it has not replaced, inside a subscription or not, while
each call builds a new array.

Results are equal to Release's by value, and the comparison of results keeps an equal result's object in both builds,
but do not rely on object identity in Debug. In either build, write components that are correct with new objects:
`memo` only saves renders.

### Row types

This section says what a row can hold.

A row is a **flat record** today: its fields are `i32`, `f64`, `boolean`, `string`, enums, literal types, and
optionals or `| null` of them.

```ts
type Coin = { id: i32; name: string; price: f64; note?: string; owner: string | null };   // a flat row
```

Not yet ([TSN153](errors/TSN153.md)): a field that is a nested record, an array, a `Map`, a `Date`, a union of records
or a function, and a field named `__proto__`.

Until then, keep nested values in a second table with their own key, and store a date as its time in milliseconds.

A key that is not a required `i32` or `string` field is [TSN152](errors/TSN152.md); a row kept, written or used as an
array is [TSN154](errors/TSN154.md).

### Sorting and the top n

You can sort rows, and take only the first few.

`sort(cmp)` gives a new `Rows`, stably sorted (ties keep their order), and leaves the one it is called on as it was.

Debug and Release give the same order with any comparator, even one that is not a consistent order: both run the same
merge sort, except that Release sorts over keys when it recognises the comparator (below), which gives that same
order.

A comparator that returns `NaN` counts as a tie; see [Known
differences](language.md#known-differences-between-javascript-and-native) for its warning.

A chain on the table's own rows, in one expression, `this.#t.rows()` then optionally `.filter(p)`, then `.sort(cmp)`,
then `.slice(0, n)`, is compiled natively as a walk over the table, without the list of every row.

If, in addition, the compiler recognises the comparator, the filter has no side effects and `n` is a plain expression,
it keeps only the best `n` rows instead of sorting them all. The result is the same as sorting everything and cutting.

The comparators it recognises are a consistent order by their syntax, with two unannotated parameters and one
expression as the body:

- `(a, b) => a.f - b.f`, or `b.f - a.f`, on an `i32` or `f64` field;
- `(a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : 0)`, or the same with `>` first and the signs swapped, on a `string`
  field; with `b` first (`b.f < a.f ? -1 : …`) it sorts descending;
- `||` chains of those, in any order, for example `(a, b) => b.price - a.price || a.id - b.id` or `(a, b) => (a.name <
  b.name ? -1 : a.name > b.name ? 1 : 0) || a.price - b.price`.

Natively, a recognised comparator is not called: the fields it compares are read once per row and sorted with the
row's position, which gives the same order. This also applies to a full sort of rows (`rows().sort(cmp)`, or `sort` on
any `Rows`).

If one of those `f64` fields is `NaN` or infinite in some row, the sort runs with the comparator instead, with the
same result as Debug.

A filter without side effects is an arrow with one expression made of literals, locals, field reads (of the row or of
`this`), arithmetic, comparisons, logical operators and `Math` functions other than `Math.random`; it may not call a
getter or a method, concatenate strings, or use its index parameter. `n` follows the same rule (`n`, `this.#limit`,
`(n + 1) | 0`).

- **Any `n`.** The selection keeps the best `n` rows for every `n`; a row that does not enter costs one comparison of
  keys.
- **At run time**, if an `f64` key of a row that passed the filter is `NaN` or infinite, or `n` is negative, the sort
  with the comparator runs instead, then the cut, with the same result.
- **Any other comparator** (`(a, b) => (a.price > b.price ? -1 : 1)`, one that can throw) still walks the table, then
  sorts every row that passed the filter with the comparator.
- **A window:** `this.#t.rows().slice(s, e)` (also `slice(s)` and `slice()`), alone and with arguments that follow the
  rule for `n`, reads only the rows of the window, not every row.
- **Not fused:** `sort(cmp).slice(s, e)` or `sort(cmp).slice(n)`, `filter(p).slice(…)` without a sort, `map` or
  `reduce` straight on `rows()`, `rows()` kept in a local first, and any chain whose callbacks could write the table.
  These take the snapshot of `rows()` and then run the list methods.
- **Debug** always sorts fully and cuts. The result is the same.
- **A `sort` in JavaScript** (on a `Rows` a selector received) is the core's merge sort, in both builds: a full sort.

### Cost of tables

This section tells you what tables cost, with measurements, and ends with advice.

**What a notice does.** A table is one field for change tracking. After an action that writes it, every subscription
whose selector read the table runs again, whichever rows changed.

Each run calls into native code, which builds the result (reusing the objects of unchanged rows, in Release); the core
then compares it with the previous result, which is quick for the rows that are the same object.

Only a different result reaches the listener or renders.

Measured on an Apple M1 Pro, Hermes 260318099.0.5, the script compiled to bytecode, through the real bridge (medians):

| case | µs |
|---|---|
| a page of 50 unchanged rows read again by a reader (`pick` of 50 ids; `pick([])` alone is 0.46) | 3.1 |
| every row of a 50-row table read again by a reader (`rows()`) | 0.7 |
| the same two reads outside a reader | 15.2 and 12.7 |
| a page of 50 with one row changed: the action and its notice | 16.4 |

A top n is a scan of the table on every run of its selector, also after a change to a row outside the top n: the
selector runs, finds the same rows and notifies nobody.

**Many subscriptions or one list.** Fifty components that each subscribe to their own row make fifty selector runs,
fifty calls into native code, after every write to the table, also when only one row changed, because the table is one
field.

One subscription to the list makes one run; with `memo`, only the changed rows render. Prefer one subscription per
list, with the rows passed down. Keep per-row subscriptions for a few rows, or rows that are not in a list.

On the phones, fifty row subscriptions and a top 20 took 2.73 ms of JS per tick on the iPhone 16 and 4.86 ms on the
moto g8 plus, against 2.62 and 3.68 ms for a top 20 and one list (the phone table below).

**A query scans the table.** `get`, `has`, `set`, `patch` and `remove` find the row by key, without walking the table.
`rows()`, a filter, a sort and a top n walk every row, on every run of the selector; `rows().slice(s, e)` reads only
its window.

Measured with `node benchmarks/store/table.ts` on an Apple M1 Pro: Hermes 260318099.0.5, the script compiled to
bytecode, the real bridge, a table of 100,000 rows, 9 runs in separate processes (`--runs 9`), medians:

| case | table | the same store written by hand without `Table` |
|---|---|---|
| top 20 | 146 µs | 252 µs |
| a full sort by price | 8.9 ms | 11.3 ms |
| a page of 50 read again, `rows().slice` | 1.20 µs | 1.41 µs |
| change one price | 0.59 µs | 0.47 µs |
| `remove` (median / p99.9) | 0.82 / 5.2 µs | 335 µs |
| `set` that compacts the holes left by removes (worst) | 1,033 µs | |

- **The top n depends on the order of the rows.** When almost every row enters the best n as the walk goes, as with
  prices that grow with the insertion order and a top n by price descending, it costs more: `top(20)` of 100,000 rows
  took 391 µs with prices growing with the id and 138 µs with shuffled prices (44.5 and 21.0 µs for 10,000 rows).
- **Text keys** are read without a copy. In a Rust benchmark of the table alone on the same Mac (100,000 rows with
  names of 6 to 11 letters), a sort by name took 8.3 ms and a top 20 by name 0.28 ms.
- **The compaction** happens once in a while, in a `set` after many removes; a `remove` never walks the table.
- **After a mass `remove`** the holes stay until a later `set` compacts them: until then `rows()`, a filter, a sort, a
  top n and `for … of` cost what the table cost at its largest size, not its current one. To shrink a table at once,
  prune it with `replaceAll(this.#coins.rows().filter(…))`, which builds it again without holes.

**On phones.** Release builds, a table of 100,000 rows, `MODE=storebench` of `examples/rn-bench` (its
[README](../examples/rn-bench/store/README.md)), medians of 3 runs, measured on 2026-12-17 (before the `Map`, `Set`
and `Table` hashers were [seeded](../benchmarks/hash/README.md)) on an iPhone 16 and a moto g8 plus ([the final
run](measurements/store-phones-2026-12-17.md#final-run)). "By hand" is the same store written without `Table`
(columns, an index, a view of ids).

A tick is 1,000 new prices.

| case | iPhone 16: table | by hand | moto g8 plus: table | by hand |
|---|---|---|---|---|
| a tick and its top 20 | 246 µs | 209 µs | 2.13 ms | 2.21 ms |
| top 20 alone | 245 µs | 175 µs | 1.39 ms | 1.67 ms |
| a full sort by price | 8.38 ms | 9.30 ms | 49.2 ms | 55.7 ms |
| change one price, no subscribers | 0.47 µs | 0.43 µs | 2.97 µs | 3.58 µs |
| `remove` (median / p99.9) | 0.50 / 0.92 µs | 296 µs | 3.35 / 23.9 µs | 8.49 ms |
| `set` after many removes, worst (it compacts the holes) | 917 µs | | 5.61 ms | |
| a page of 50 read again by a reader (`rows().slice` / `pick` of a view) | 0.82 / 0.93 µs | 1.58 µs | 6.36 / 8.24 µs | 13.4 µs |
| React, 60 ticks/s, a top 20 and a list: ticks applied per second | 60.1 | 60.1 | 59.7 | 59.8 |
| the same: tick → commit (median / p95) | 6.91 / 9.56 ms | 5.81 / 7.62 ms | 13.9 / 20.2 ms | 12.8 / 16.0 ms |
| the same: JS time of the tick | 2.62 ms | 0.31 ms | 3.68 ms | 0.65 ms |
| React, 60 ticks/s, a top 20 and 50 row components: ticks applied per second | 60.0 | 60.1 | 56.9 | 59.6 |
| the same: tick → commit (median / p95) | 4.83 / 6.34 ms | 4.16 / 5.58 ms | 9.35 / 12.3 ms | 9.78 / 12.6 ms |
| the same: JS time of the tick | 2.73 ms | 0.76 ms | 4.86 ms | 2.06 ms |

- **JS time of the tick is not the cost of a tick.** It is the action and its notices.
  - With a table the selectors run in the notice: the top 20 scans the table there, and the page is built there.
  - The store written by hand only bumps a version in the notice and computes the same rows later, while React renders.
  - Compare tick → commit, which includes both.
  - The rows without React run back to back; the React rows run one tick every 16.7 ms, with the CPU at lower clocks
    and its caches cold, and every time is larger there.
- **The rare `set`.** The worst `set` of the moto runs was 5.57, 15.7 and 5.61 ms, and the worst `remove` 0.59, 49.6
  and 0.46 ms. A `remove` never walks the table nor reallocates, so those pauses of a single `remove` come from
  outside the call. What paused the thread was not recorded.

**Advice.**

- Return what the screen shows: a top n or a page by ids, not every row of a large table to a selector that runs on
  every tick.
- Apply a batch of changes in one action (`applyTick`): one notice, one run of each selector.
- Put data that changes at different rates in different tables or fields. A selector that reads only the coins' static
  data, kept in another table, does not run when prices change.
- Sort for display with a recognised comparator and a top n, not with a full sort of a large table on every change.

### When a table is the wrong tool

Sometimes something else fits better.

- **A few values or one record:** plain fields of the store.
- **Rows with nested values** (lists, records, dates): not supported yet ([TSN153](errors/TSN153.md)). Split them into
  tables with keys, or keep them as ordinary fields.
- **An ordered list edited by position** (insert at an index, move an item): a table keeps insertion order and is read
  in another order by sorting. Keep an array, or a field with the order of the ids next to the table.
- **Data computed once and not changed,** or that only one call needs: pass it to an exported function. A store and
  its notices add nothing.
- **Small state, or rows that JavaScript mostly reads:** maybe not a store at all ([When not to use a
  store](store-when-not.md)).
- **Secrets** (passwords, tokens, keys): a saved store is not encrypted ([Saving a store](#what-not-to-keep-in-it)).
  Keep them in the system's keychain or keystore.

## Saving a store

`persist(store, { name })`, from `xtrjs/store/persist`, keeps a store in a file of the app and loads it when the app
starts again. It loads at once, synchronously, so the first render already has the data, and from then on it saves the
store by itself.

`persist`, `flush` and `erase` live in that entry of their own, so an app that never saves a store bundles none of
their code (about 50 KB minified); `Transient` stays in `xtrjs/store`, which the `*.xtr.ts` files import.

```ts
// todos.xtr.ts
import { Store, Table, type Rows, type Transient } from 'xtrjs/store';

export type Todo = { id: i32; text: string; done: boolean };

export class Todos extends Store {
  #todos = new Table<Todo>('id');
  #nextId: i32 = 1;
  #editing: Transient<i32> = 0; // the row being edited: not kept across launches

  add(text: string): void {
    this.#todos.set({ id: this.#nextId, text, done: false });
    this.#nextId++;
  }
  toggle(id: i32): void {
    const t = this.#todos.get(id);
    if (t !== undefined) this.#todos.patch(id, { done: !t.done });
  }
  edit(id: i32): void { this.#editing = id; }

  get editing(): i32 { return this.#editing; }
  all(): Rows<Todo> { return this.#todos.rows(); }
}
```

```ts
// stores.ts
import { persist } from 'xtrjs/store/persist';
import { Todos } from './todos.xtr';

export const todos = new Todos();
persist(todos, { name: 'todos' });
```

The first time there is no file, and the store keeps its constructor's values. Every later launch starts with what was
saved. Components read it with `useStore` as usual.

### What is saved, and when

This section says which data is saved, when, and what you can lose.

- **What.** Every field of the store, tables included, except the fields declared `Transient<T>`
  ([below](#fields-that-are-not-saved-transient)). `readonly` fields are saved too.
- **When.** 1 s after the last change, and at most 5 s after the first change that is not saved yet, so a store that
  changes all the time is still saved every 5 s.
  - Also at once when the app goes to the background or becomes inactive (on iOS, opening the app switcher makes it
    inactive).
  - A change is a call to an action whose code can write a saved field.
  - This is decided from the code, not from what the call wrote: an action with a branch that writes a saved field
    counts as a change every time, even when the branch did not run.
  - An action that only reads, or whose code writes only `Transient` fields, saves nothing.
- **Loading** is one action: subscribers are notified once, and only if there was a file. What they change during that
  notice is saved like any change.
- **How.** In Release with native code, the JavaScript thread copies the store's state and a worker thread encodes it;
  without native code (Debug, and Release after a JavaScript-only update, which runs the file as JavaScript: see
  [Debug and Release](#debug-and-release)) the JavaScript thread also encodes it, which for a large store (100,000
  rows) can take hundreds of milliseconds on a slow phone.
  - Then a worker thread writes a temporary file, syncs it and renames it over the old one.
  - A crash or a kill in the middle leaves the previous file whole: a file is always one complete save.
  - On iOS the app asks the system for time in the background to finish a write it started.

**What can be lost.** If the system kills the app, or it crashes, the changes of the last 5 s at most, while writes
succeed.

MMKV and other stores that write on every change lose nothing when the app is killed (a power cut can still lose their
last writes, which may be in the system's cache); this is the price of not writing on every action.

When a write fails (a full disk), `persist` reports it once with `console.error`, keeps the changes in memory and
tries again with the next change, when the app leaves the foreground, or with `flush`.

Until a write succeeds, everything since the last good one can be lost.

**`flush(store)`** writes the store now, waits until the file is on disk and returns, or throws the reason it could
not (a full disk). When nothing changed since the last save, it only waits for a write still in flight, if there is
one, and returns.

It waits on the JavaScript thread, so use it for the moments that matter: before signing the user out, after importing
data, before a step that must not be lost. Not after every action.

```ts
import { flush } from 'xtrjs/store/persist';

function importDone() {
  flush(todos); // throws if the file could not be written
}
```

### Create it once, at the top level of a module

Create a persisted store and call `persist` in a module's top level, as above, never inside a component:

- **StrictMode.** In development React runs a component's code twice, a `useState` initializer too, and keeps the
  first result. The second `persist` takes the name from the first store, so the store the app keeps is not saved.
- **Fast Refresh** evaluates the module again after an edit. With `__DEV__`, a second `persist` with a name already
  taken warns and replaces the first store: the old store's changes are written first, so the new one loads them, and
  the old one is not saved any more.
- **In Release a name already taken is an error.** Names are compared without case (`Todos` and `todos` are one file
  on the file systems of the Mac and the iOS simulator). A name is 1 to 64 characters of `A-Z a-z 0-9 _ . -`, does not
  start with `.`, and does not end in `.tmp`, `.old` or `.old-<n>`.

A persisted store stays in memory until the JavaScript runtime ends. `persist` also throws for a store persisted
already, for something that is not a store, inside a selector, and for a field that cannot be saved.

### Fields that are not saved: `Transient`

You can leave fields out of the file.

`Transient<T>` from `xtrjs/store` marks a field that `persist` leaves out: a cache, a callback, a value derived from
others, state of the screen. For TypeScript and the compiled code it is `T`. After a load, the field keeps the value
its declaration or the constructor gave it. It is the whole type of a field ([TSN155](errors/TSN155.md)).

`readonly` fields are saved like the others, because a `readonly` table or array holds state. A constant that must
follow the app's version is the exception: saved, the old value comes back from the file after an update that changed
it. Mark it `Transient`:

```ts
export class Todos extends Store {
  #todos = new Table<Todo>('id');
  readonly #limit: Transient<i32> = 500; // an update that raises it to 1000 takes effect
  #onChange: Transient<(n: i32) => void> = (n: i32): void => {}; // a function cannot be saved
  #editing: Transient<i32 | undefined> = undefined; // the screen's state: starts empty on every launch
}
```

### What can be saved

This section lists the types a saved field can have.

Numbers (`i32`, `f64`), booleans, strings, `Date`, string and numeric enums, literal types and unions of them,
records, tuples, arrays, typed arrays, `Map`, `Set`, discriminated unions of records, optionals (`T | undefined`, `T |
null`) and tables, nested in any way up to 64 levels.

Not, and `persist` throws with the field's name: a function, an instance of a class (another store, an error class),
an `Intl` object, or anything that holds one. Mark such a field `Transient`, or keep the plain data it is built from.

```text
[xtr] persist: onTick cannot be saved: a function; mark the field Transient<T> to leave it out
```

**A numeric enum mixed with plain numbers cannot be saved.** A member of a numeric enum is saved with its name, so
that renumbering the enum does not change what a saved value means. A type that mixes an enum's members with plain
numbers, or with members of another enum, cannot be saved that way, wherever it is (a field, an element, a key):

```ts
enum Level { Low = 1, High = 2 }

export class Prefs extends Store {
  #level: Level | 0 = 0;                  // cannot be saved: 0 is a plain number
  #chosen: Level | undefined = undefined; // saved: undefined is not a number
}
```

A discriminated union whose variants are told apart only by such a mix cannot be saved either. Use members of one
enum, or plain numbers, or an optional.

### When the types change

Your app's next version may change the types of a store. This section says what is kept.

The file describes its own types, and `persist` compares them with
the app's before it reads any value. Fields of the store and of records are matched by name; their order does not
matter.

| change | what `persist` does |
|---|---|
| a new field in the store | the field keeps its constructor's value |
| a new optional field in a record or a table's row (`note?: string`, `T \| undefined`) | `undefined` |
| a field removed (of the store or of a record) | dropped |
| `i32` → `f64`; `T` → `T \| undefined`, `T \| null` or `T \| null \| undefined` | converted |
| a member of a numeric enum moved (`enum { A, B }` → `enum { A, X, B }`) | read by its name: `B` stays `B` |
| a new member of an enum, a new value of a literal union, a new variant of a union | read as before (unless the variant moves the union's tag, below) |
| a new required field in a record or a row | incompatible |
| any other change of type: `f64` → `i32`, `string` → a union of strings, an optional → required, another table key… | incompatible |
| a value saved that the app's type does not have (a member or variant removed) | incompatible |

Renaming a field is removing one and adding another: the new one starts empty. To keep its data, keep reading the old
field for a version, or rescue it with `onMismatch` (below).

**A new variant can move a union's tag.** A union of records is saved by its tag: the field that tells the variants
apart. When several fields do, the tag is the first of them by name. A new variant that shares a value of that field
with another variant moves the tag to another field, and the saved file becomes incompatible:

```ts
// Version 1: both `from` and `kind` tell the variants apart, and `from` comes first: it is the tag.
type Input = { from: 'screen'; kind: 'tap'; x: f64 } | { from: 'keyboard'; kind: 'key'; code: i32 };
```

```ts
// Version 2: `from: 'screen'` is in two variants now, so the tag is `kind`. A file of version 1 is incompatible.
type Input =
  | { from: 'screen'; kind: 'tap'; x: f64 }
  | { from: 'keyboard'; kind: 'key'; code: i32 }
  | { from: 'screen'; kind: 'swipe'; dx: f64 };
```

Give every variant its own value of one field (`kind` here) and no other field that tells them apart, or test the
update with the old file before shipping it.

**Going back to an older version** follows the same rules. The older app drops, at its next save, the fields it does
not know, and a value it cannot hold (an `f64` where it has an `i32`, a member its enum does not have) makes the file
incompatible. Going forward again, the dropped fields start with the constructor's values.

The exact rules are in [The store file format](store-format.md#compatibility).

### A file that cannot be read: `onMismatch`

You can decide what happens to a file that cannot be loaded.

A file is not loaded when its types are incompatible with the app's, when it is damaged (cut short, changed on disk),
or when it is newer: a later version of the app, built with a later xtrjs, wrote a type or a format version that this
one does not know. In every case `persist` first moves the file aside, so nothing can lose it, then:

- without `onMismatch`, the store starts with its constructor's values and `persist` warns once on the console;
- with `onMismatch(problem, old)`, it calls it.
  - `problem` is `{ kind, detail, keptAs }`: `kind` is `'incompatible'`, `'damaged'` or `'newer'`, `detail` says what
    did not match (`todos[].due: a new required field`), and `keptAs` is the name of the kept file.
  - `old` holds the file's data as plain values when the types changed (`undefined` for a damaged file): each field by
    its name without `#`, a table as an array of its rows.
  - Convert it with the store's own methods.
  - When `onMismatch` returns (inside an action, when the action ends), `persist` writes the store at once and waits
    until the file is on disk, so a rescue is not lost if the app is killed right after. No `flush` is needed.
  - If that write fails, `console.error` says so and it is tried again 1 s later.

Do not throw inside `onMismatch`. What it throws comes out of `persist`, and the old data stays in the kept file, but
whatever the store holds then, including what `onMismatch` changed before throwing, is written 1 s later: the next
launch loads that and does not call `onMismatch` again.

Without `onMismatch`, the store's state replaces the file 1 s after `persist` (a change before then moves the write to
1 s after that change, at most 5 s after `persist`).

**When the file cannot be read or kept aside** (it exists but reading it fails: an I/O error, no permission, or iOS
before the first unlock when the app is started in the background; native code fails while loading it; or the folder
is not writable when it must be kept aside), `persist` does not throw, so the app starts: it leaves the file as it is
and does not save this store until the app starts again, so the file is not overwritten.

The store keeps its constructor's values, `onMismatch` is not called, and `flush` throws. A `console.error` says why.

A complete example. Version 2 adds a due date to every todo, a new required field, so a file of version 1 is
incompatible. `onMismatch` puts the old todos back:

```ts
// todos.xtr.ts, version 2
import { Store, Table, type Rows } from 'xtrjs/store';

export type Todo = { id: i32; text: string; done: boolean; due: f64 }; // due: ms since 1970, 0 for none

export class Todos extends Store {
  #todos = new Table<Todo>('id');
  #nextId: i32 = 1;

  add(text: string, due: f64): void {
    this.#todos.set({ id: this.#nextId, text, done: false, due });
    this.#nextId++;
  }
  /** Puts back a todo of an older version, with its id. */
  restore(id: i32, text: string, done: boolean, due: f64): void {
    this.#todos.set({ id, text, done, due });
    if (id >= this.#nextId) this.#nextId = (id + 1) | 0;
  }
  all(): Rows<Todo> { return this.#todos.rows(); }
}
```

```ts
// stores.ts
import { persist } from 'xtrjs/store/persist';
import { Todos } from './todos.xtr';

type TodoV1 = { id: number; text: string; done: boolean };

export const todos = new Todos();
persist(todos, {
  name: 'todos',
  onMismatch(problem, old) {
    if (problem.kind !== 'incompatible' || old === undefined) return; // damaged or newer: start empty
    for (const t of old.todos as TodoV1[]) todos.restore(t.id, t.text, t.done, 0);
  },
});
```

Had `due` been optional (`due?: f64`), version 2 would read the file by itself, with `due` `undefined` in every old row.

**Where the kept file is.** In the same folder as the store's files, as `<name>.old`, then `<name>.old-2` and
`<name>.old-3`: the three most recent are kept, and a fourth replaces the oldest.

The folder is `Library/Application Support/xtr-store` in the app's container on iOS and `files/xtr-store` in the app's
data on Android.

Nothing in xtrjs reads the kept files again; they are there to be rescued by hand, or by a later version of the app
with its own code.

### How Android finds the folder

This section is about Android only. You can skip it unless you edit your manifest or register packages by hand.

The library's manifest declares `dev.xtrjs.XtrFilesProvider`, a content provider that serves nothing and is not
exported.

Android creates it in the app's main process before `Application.onCreate`; its `onCreate` only asks for
`getFilesDir()` (Android creates `files/` if it is missing) and keeps the path of `files/xtr-store` as a string.

It starts no thread, loads no native library and writes nothing; the folder itself is made by the first save. It adds
no permission. Every app that installs xtrjs has it, with a store or without one.

Autolinking also gives the folder: it creates `XtrPackage` with the app's `Context` (`react-native.config.ts`), in
every process that runs React Native.

An app that never persists a store, or that relies on autolinking, can remove the provider in its own
`AndroidManifest.xml`:

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
  <application>
    <provider android:name="dev.xtrjs.XtrFilesProvider" android:authorities="${applicationId}.xtrjs-files" tools:node="remove" />
  </application>
</manifest>
```

Without either one (a package list written by hand with `new XtrPackage()`), `persist` warns that the store is not
saved.

### What not to keep in it

Think about these before saving a store.

- **Secrets.** The file is not encrypted. It sits in the app's private folder, where other apps cannot read it, but a
  backup, a rooted or jailbroken device, or a debugging tool can. Keep passwords, tokens and keys in the iOS Keychain
  or the Android Keystore.
- **Backups.** The folder is part of the system's backups by default: iCloud and computer backups on iOS, and Auto
  Backup on Android, which restores it on a new phone or after a reinstall.
  - A restored file may come from another version of the app; the rules above apply.
  - To leave it out on Android, exclude `xtr-store/` of the `file` domain in the app's backup rules
    (`android:dataExtractionRules` and `android:fullBackupContent`).
- **Several Android processes.** Each process that runs React Native has its own copy of every store, and `persist`
  reads the file only at start.
  - Two processes that persist the same name overwrite each other's changes: the last write wins.
  - Persist a store in one process only.
  - A process other than the main one has a folder for files only through React Native's autolinking of `xtrjs`;
    without it, `persist` warns that the store is not saved there.

### Clearing a store on sign-out

`erase` deletes what is saved of a store: its file, the `.tmp` a killed write left, and every file kept aside
(`<name>.old`, `.old-2`, `.old-3`). It returns once they are gone and the folder is synced, and throws the reason
otherwise, as `flush` does. It leaves the store in memory alone and notifies nobody, so put it back to its starting
value with an action first:

```ts
// session.xtr.ts
import { Store, Table } from 'xtrjs/store';

export type Todo = { id: i32; text: string; done: boolean };

export class Session extends Store {
  #todos = new Table<Todo>('id');
  #nextId: i32 = 1;

  reset(): void {
    this.#todos.clear();
    this.#nextId = 1;
  }
}
```

```ts
import { erase, persist } from 'xtrjs/store/persist';
import { Session } from './session.xtr';

export const session = new Session();
persist(session, { name: 'session' });

function signOut() {
  session.reset();
  erase(session);
}
```

- **Nothing comes back.** `erase` cancels the save that `reset` scheduled, and no write that was queued or running
  before it lands after it: when it returns, the folder holds nothing of the store.
- **The store stays persisted, and counts as saved.** `flush`, the app leaving the foreground and a Fast Refresh
  replacement write nothing until it changes; its next change (the next user's data) is saved 1 s later, as usual.
- **Inside an action**, everything the action changes, before or after the call to `erase`, is saved 1 s after the
  action ends: call `erase` after the action that resets the store, as above. From `onMismatch`, it removes the file just kept aside
  too, and nothing is rescued.
- **When the file could not be read or kept aside** this run, the store is not saved; `erase` still removes the file,
  and the store is saved from then on.
- **Killed halfway**, it never leaves a file that `persist` would load: the file goes first, then the kept files from
  the oldest, so at most the newest kept files remain, in their order, and the next `erase` removes them.
- **What it does not erase:** copies outside the app. iCloud backups, Android's Auto Backup and device backups made
  before the sign-out still hold the file, and a restore brings it back (see **Backups** above).
- **An app binary built with an xtrjs from before `erase`** saves files but cannot remove them: `erase` throws, and
  the app must be rebuilt.

### Debug, tests and the web

This section covers how saving behaves outside a Release build of a phone app.

- **Debug and Release write the same file**, and each reads the other's: an app installed over a development build
  keeps its data, and the other way round.
- **Metro's cache.** Without native code (Debug, and Release after a JavaScript-only update), the types `persist`
  saves come from the compiled text of the store's file, and that text also depends on the `*.xtr.ts` files it
  imports.
  - `withXtr` records those files with the text, and Metro's cache gives a miss once one of them changed, so a bundle
    built from a warm cache (`react-native bundle`, Xcode's bundle phase, `expo export`, `eas update`) has the current
    types, with or without `experimentalImportSupport` (on by default in Expo), `inlineRequires` or a minifier.
  - `withXtr` wraps the config's `cacheStores` (a list, a function, or Metro's default when there are none), so it
    goes last, after any `mergeConfig` that sets `cacheStores`:

  ```js
  // metro.config.js
  module.exports = withXtr(mergeConfig(getDefaultConfig(__dirname), { cacheStores: [new FileStore({ root: '.cache' })] }));
  ```

  A `cacheStores` merged in after it is not wrapped, and its entries can be stale. Two cases still keep the old types:
  - a **running** Metro server, after you change only an imported type (a record, an enum, a union): it transforms
    again the file you changed, not the store's file. Restart it, or save the store's file once;
  - a bundler that uses `xtrjs/babel` without `withXtr`: build with its cache reset.

  With the old types, Debug saves and reads the old fields, and may set the file aside as incompatible. Release with
  native code saves with the types its native code was compiled with.
- **Jest and Vitest** keep the files in memory, silently, and they belong to the module: each test file starts with no
  files and no names taken, and so does each `jest.resetModules()` or `jest.isolateModules()`. To persist the same
  name again in one test file, reset the modules and require the store's module again:

  ```ts
  beforeEach(() => jest.resetModules());

  test('a new todo', () => {
    const { todos } = require('./stores'); // persist(todos, { name: 'todos' }) runs again, on empty files
    todos.add('milk');
    expect(todos.all()).toHaveLength(1);
  });
  ```

  With Jest's React Native preset `__DEV__` is true, so a name taken twice in one module registry warns instead of
  throwing.

  A save that is due when its test file ends never runs: Jest goes on with the next file in the same worker, and the
  timers of a file whose modules were torn down do nothing, require nothing and print nothing. No timer keeps the
  process alive.

  With fake timers (`jest.useFakeTimers()`, `vi.useFakeTimers()`) the saves come 1 s after the last change and at most
  5 s after the first one, as in the app.

  With Vitest's `isolate: false` the files share their modules, and so their stores: a save due at the end of one file
  runs during the next, into the same files in memory.
- **The web** (React Native for Web, or a plain web page) has nowhere to keep the file: `persist` warns once and keeps
  the files in memory, so every page load starts with the constructor's values.
- **An app binary built with an older xtrjs** has no files: the store works without being saved, and one warning says
  why. Rebuild the app.
- **A reload of the JavaScript runtime** (Debug's reload, `Updates.reloadAsync()` of Expo, a CodePush restart) loses
  the changes not written yet, up to the last 5 s, like a kill. Call `flush` on each persisted store before a reload
  your code starts.
- **Two JavaScript runtimes in one process** (a brownfield app with two React Native hosts) each have their own copy
  of a store, writing the same file: the last write wins, and a failed write of one is reported in the other too.
  Persist a name in one runtime only.
- **iOS app extensions** have a folder of their own, not the app's, so they do not see the app's files; and they get
  no time in the background to finish a write, so a write when the extension leaves the foreground may not finish (the
  previous file stays whole).

## Debug and Release

The same `*.xtr.ts` file runs in both builds. This section says what differs underneath.

The core that notifies is `xtrjs/store`, one JavaScript file that both builds load, and `xtrjs/react` loads the same
file. What changes is the class underneath:

- **Release with native code:** the module exports a JavaScript class over the native methods (as for any exported
  class), and the core wraps each member with what it reads and writes.
- **Debug, Jest and Vitest** (with `xtrjs/babel` or `xtrjs/vitest`) run the class as written, and the plugin wraps its
  members with the same data. Notices follow the same rules.
- **Release falling back to JavaScript** (the native code was built from another version of the file) is the Debug case.
- **One copy of `xtrjs/store` per app.** The core keeps the state of subscriptions and readers, and in Release the
  bridge finishes each `Rows` with the copy that was loaded last. Two copies (two versions of `xtrjs` in
  `node_modules`, or a bundler alias that loads it twice) would split them: make sure the app resolves one (`npm ls
  xtrjs`).

Running a `*.xtr.ts` file without the plugin, with only `xtrjs/runtime` for `f64()` and `i32()` (Node's type
stripping, `tsx`, a test runner without the plugin), gives a working class that never notifies: nothing wraps its
members, so subscribers are not called.

A store with a table cannot even be created that way: `new Table` throws `[xtr] new Table('id') needs the xtrjs
compiler or its Babel plugin …`, because only the compiler knows the shape of the rows.

## Cost

These measurements show what a store adds to a plain class.

Measured on the host with `node benchmarks/store/bench.ts`: native code through the real JSI bridge, in the macOS
Hermes 260318099.0.5 from React Native's cache, the script compiled with `hermesc -O` to bytecode as a Release app
ships it, on an Apple M1 Pro.

One class, plain and extending `Store`, each case in a fresh runtime, median of 5 batches. Subscribers read the field
that `inc` writes and do nothing else; `bump` writes another field.

The last two rows are a store of 50 records of 4 fields with one subscriber whose selector returns a copy of them: an
action that writes the records but leaves an equal result, and one that changes one record.

| case | µs per call | added by `extends Store` |
|---|---|---|
| action (`inc()`), plain class | 0.15 | |
| action, store, no subscribers | 0.33 | 0.17 |
| action, store, 1 subscriber | 1.03 | 0.88 |
| action, store, 30 subscribers | 17.0 | 16.9 |
| action on another field (`bump()`), plain class | 0.15 | |
| action on another field, store, 30 subscribers | 4.7 | 4.6 |
| getter, plain class | 0.17 | |
| getter, store | 0.32 | 0.15 |
| selector of 50 records, run again: equal result | 64 | |
| selector of 50 records, run again: one record changed | 39 | |

- Without subscribers, `extends Store` adds about 0.17 µs to each action.
- Each subscriber that a change reaches costs about half a microsecond here, most of it its selector calling a native
  getter again. A subscriber whose fields did not change still costs about 0.15 µs per action, to check them.
- A selector that returns 50 records costs tens of microseconds each time it runs: the records cross the bridge and
  are compared with the previous ones. An equal result is compared to the end; a different one only up to the first
  difference.
- Run from source text instead of bytecode (`--source`), the same overhead is about 0.4 µs per action.

A store does not make small state faster. Each action and each read still crosses into native code, and the wrapper
adds to that. Nothing has been measured against a JavaScript store for state of a few fields, and nothing here claims
an advantage there.

A store pays off when its actions or its selectors do enough work for native code to matter: see [When not to use a
store](store-when-not.md) and [When it pays off](../docs-site/pages/performance/index.md).

### Saving

These are the measured costs of `persist` on two phones.

Measured on 2026-12-17 (before the `Map`, `Set` and `Table` hashers were [seeded](../benchmarks/hash/README.md)) on an
iPhone 16 and a moto g8 plus with `examples/rn-bench/scripts/run-final.sh` ([the final
run](measurements/store-phones-2026-12-17.md#final-run); how it works: [Saving and
loading](../examples/rn-bench/store/README.md#saving-and-loading)), in Release: a store of 100,000 rows of 4 fields
(`id`, `name`, `price`, `category`), against the same rows as JSON in MMKV with Zustand.

The save rows are medians of 7 runs in one launch; the cold load is the median of 3 launches. Times in ms, except the
action.

| case | iPhone 16 | moto g8 plus |
|---|---|---|
| save, time on the JavaScript thread | 0.83 | 5.7 |
| JSON + MMKV + Zustand, same | 61 | 318 |
| save, until the file is on disk | 29.5 | 89 |
| cold load (`persist` at start) | 6.5 | 61.5 |
| JSON + MMKV + Zustand, cold load | 29.8 | 184 |
| memory 3 s after the load, MB: XTR / JSON + MMKV + Zustand | 41.6 / 44.6 | 162 / 191 |
| action (`setPrice`), µs: not persisted / persisted | 0.56 / 0.85 | 4.0 / 7.1 |
| file size, KB: XTR / JSON | 3481 / 6523 | 3481 / 6523 |

- The JavaScript thread only copies the state; encoding and writing run on a worker thread. JSON + MMKV does all of
  its work on the JavaScript thread.
- Persisting adds about 0.3 µs to an action on the iPhone, and about 3 µs on the moto.
- The cold load is one launch's `persist` call: reading the file, checking it and building the rows. On the moto,
  reading the file is 4.1 ms of it.
- Launches vary: the slowest cold load of the three took 6.76 ms on the iPhone and 67.1 ms on the moto.
- The memory is the whole process's, 3 s after the load and before anything reads the rows.
- With 6 fields (`open` and `change` added, a 5043 KB file) the cold load is 8.35 ms on the iPhone and 70.0 ms on the
  moto, against 38.2 and 254 ms for JSON + MMKV + Zustand.
