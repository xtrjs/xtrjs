// Components of tests/store-react-compiler.test.ts, written as an app would write them (no useMemo, no useCallback,
// inline selectors), so that React Compiler has something to memoise. `shop` is the app's store, from a module.
// Host elements are lowercase names: react-test-renderer renders any of them.
import { useState } from 'react';
import { useStore } from 'xtrjs/react';
import { shop } from './stores';
import type { Shop } from '../store-compiler.xtr';

/** A scalar field. */
export function Count() {
  const n = useStore(shop, (s: Shop) => s.count);
  return <text>{n} items</text>;
}

/** A value derived in the render from what the selectors return. */
export function Summary() {
  const n = useStore(shop, (s: Shop) => s.count);
  const total = useStore(shop, (s: Shop) => s.total());
  const average = n === 0 ? 0 : total / n;
  return (
    <text>
      {n} items, {total.toFixed(2)}, average {average.toFixed(2)}
    </text>
  );
}

/** A row of the table by its key, a prop. */
export function Item({ id }: { id: number }) {
  const item = useStore(shop, (s: Shop) => s.item(id));
  if (item === undefined) return <text>no item {id}</text>;
  return (
    <text>
      {item.name} at {item.price}
    </text>
  );
}

/** The n most expensive items. */
export function Top({ n }: { n: number }) {
  const rows = useStore(shop, (s: Shop) => s.top(n));
  return (
    <list>
      {rows.map((r) => (
        <text key={r.id}>{r.name}</text>
      ))}
    </list>
  );
}

/** Selectors that depend on props the parent's state changes. */
export function Picker() {
  const [id, setId] = useState(1);
  const [n, setN] = useState(1);
  return (
    <view>
      <button title="next" onPress={() => setId(id + 1)} />
      <button title="more" onPress={() => setN(n + 1)} />
      <Item id={id} />
      <Top n={n} />
    </view>
  );
}

/** The title, with the store passed as a prop. */
export function Title({ store }: { store: Shop }) {
  const title = useStore(store, (s: Shop) => s.title);
  return <text>{title}</text>;
}

/** Two components on the same store. */
export function Header() {
  return (
    <view>
      <Title store={shop} />
      <Count />
    </view>
  );
}

/** An action called from an event handler. */
export function AddButton() {
  const n = useStore(shop, (s: Shop) => s.count);
  return (
    <view>
      <button title="add" onPress={() => shop.add(`item ${n + 1}`, n + 1)} />
      <text>{n} items</text>
    </view>
  );
}

/** A child that the parent unmounts and mounts again. */
export function Panel() {
  const [open, setOpen] = useState(true);
  return (
    <view>
      <button title="toggle" onPress={() => setOpen(!open)} />
      {open ? <Summary /> : <text>closed</text>}
    </view>
  );
}

/** What docs/store.md shows as wrong: the store read directly in the render, outside a selector. */
export function StaleSummary() {
  const n = useStore(shop, (s: Shop) => s.count);
  return (
    <text>
      {n} items, {shop.total().toFixed(2)}
    </text>
  );
}
