import { Store, Table, type Rows } from 'xtrjs/store';

export enum Tier {
  Low,
  High = 10,
}

export enum Color {
  Red = 'red',
  Blue = 'blue',
}

/** A row with every kind of field a row can have that a plain record crosses with (tests/table-bridge.test.ts). */
export type Item = {
  id: i32;
  label: string;
  note?: string;
  weight?: f64;
  owner: string | null;
  done: boolean;
  kind: 'a' | 'b';
  tier: Tier;
  color: Color;
};

// Rows from a public member, a getter, an action and an exported function that takes the store.
export class Board extends Store {
  #items = new Table<Item>('id');

  load(json: string): void { this.#items.replaceAll(JSON.parse(json) as Item[]); }
  add(id: i32, note: string | undefined, weight: f64 | undefined, owner: string | null): void {
    this.#items.set({ id, label: 'item ' + id, note, weight, owner, done: false, kind: 'b', tier: Tier.High, color: Color.Blue });
  }
  rename(id: i32, label: string): boolean { return this.#items.patch(id, { label }); }
  all(): Rows<Item> { return this.#items.rows(); }
  get open(): Rows<Item> { return this.#items.rows().filter((i) => !i.done); }
  finish(id: i32): Rows<Item> {
    this.#items.patch(id, { done: true });
    return this.#items.rows().filter((i) => i.done);
  }
}

export function heavy(b: Board, w: f64): Rows<Item> {
  return b.all().filter((i) => i.weight !== undefined && i.weight > w);
}
