# Stores

A store holds state that your screen shows. When the state changes, the components that use it render again.

**You will learn**

- How to create a store
- How to read it from React with `useStore`
- How to show a list
- How to save it

## Create a store

A store is a class that extends `Store`. Keep its data in fields that start with `#`, and change it with methods.

```ts
// src/cart.xtr.ts
import { Store } from 'xtrjs/store';

export class Cart extends Store {
  #prices: number[] = [];

  add(price: number): void {
    this.#prices.push(price);
  }

  total(): number {
    let sum = 0;
    for (const p of this.#prices) sum += p;
    return sum;
  }
}
```

Create it once, outside your components:

```ts
// src/stores.ts
import { Cart } from './cart.xtr';

export const cart = new Cart();
```

## Use it from React

Read the store with `useStore`. You pass the store and a function that picks what you need. That function is called a selector.

```tsx
// src/CartTotal.tsx
import { Button, Text, View } from 'react-native';
import { useStore } from 'xtrjs/react';
import type { Cart } from './cart.xtr';
import { cart } from './stores';

const total = (c: Cart) => c.total();

export function CartTotal() {
  const value = useStore(cart, total);
  return (
    <View>
      <Text>{value.toFixed(2)}</Text>
      <Button title="Add" onPress={() => cart.add(9.5)} />
    </View>
  );
}
```

Press the button. `add` changes the store, and `CartTotal` shows the new total. A component renders again only when the result of its selector changes.

One rule: while rendering, read the store only through `useStore`. Writing `{cart.total()}` directly in the JSX leaves an old value on the screen. In event handlers, call the store directly.

`useStore` needs React 19.

## Show a list

For a list of items that you find by id, use a `Table`.

```ts
// src/todos.xtr.ts
import { Store, Table, type Rows } from 'xtrjs/store';

export type Todo = { id: i32; text: string; done: boolean };

export class Todos extends Store {
  #todos = new Table<Todo>('id');
  #nextId: i32 = 1;

  add(text: string): void {
    this.#todos.set({ id: this.#nextId, text, done: false });
    this.#nextId++;
  }

  toggle(id: i32): void {
    const todo = this.#todos.get(id);
    if (todo !== undefined) this.#todos.patch(id, { done: !todo.done });
  }

  all(): Rows<Todo> {
    return this.#todos.rows();
  }
}
```

The key of a table must be an `i32` (a whole number) or a `string`. That is why `id` is an `i32` here.

Add it to the same `stores.ts`:

```ts
// src/stores.ts
import { Todos } from './todos.xtr';

export const todos = new Todos();
```

Then show it:

```tsx
// src/TodoList.tsx
import { memo } from 'react';
import { FlatList, Text } from 'react-native';
import { useStore } from 'xtrjs/react';
import type { Row } from 'xtrjs/store';
import type { Todo, Todos } from './todos.xtr';
import { todos } from './stores';

const all = (t: Todos) => t.all();

export function TodoList() {
  const rows = useStore(todos, all);
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => String(row.id)}
      renderItem={({ item }) => <TodoRow todo={item} />}
    />
  );
}

const TodoRow = memo(function TodoRow({ todo }: { todo: Row<Todo> }) {
  return (
    <Text onPress={() => todos.toggle(todo.id)}>
      {todo.done ? '✓ ' : ''}
      {todo.text}
    </Text>
  );
});
```

A row is a snapshot: you cannot change it. Call a method of the store instead.

With `memo`, a Release build renders only the rows that changed.

## Save it

One call keeps the store in a file and loads it the next time your app starts. Change `stores.ts` to call `persist`
right after you create the store:

```ts
// src/stores.ts
import { persist } from 'xtrjs/store/persist';
import { Todos } from './todos.xtr';

export const todos = new Todos();
persist(todos, { name: 'todos' });
```

Call it once, at the top level of a file, never inside a component.

Saving also needs one change in your Metro config. Without it, Metro's cache can keep the old types of a store after
you change them:

```js
// metro.config.js
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const { withXtr } = require('xtrjs/metro');

module.exports = withXtr(mergeConfig(getDefaultConfig(__dirname), {}));
```

If your config already has settings, keep them and wrap the result with `withXtr`. In an Expo app, `getDefaultConfig`
comes from `expo/metro-config`.

The file is not encrypted: do not keep passwords or tokens in a store. If the app is killed, up to the last 5 seconds of changes can be lost.

## Do you need a store?

Not always. For a form, a setting or a counter, use React state. A store pays off when the state is large or changes often: see [When not to use a store](store-when-not.md).

## Next steps

- [Store reference](store.md): every method and rule, `subscribe`, clearing on sign-out, changes between app versions
- [When not to use a store](store-when-not.md): measured cases
- [How XTR works](how-it-works.md)
