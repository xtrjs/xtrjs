// Types of `xtrjs/store` (store/index.cjs). The members marked @internal are called by generated code, not by hand.
// A .d.cts: TypeScript reads it as the CommonJS file it describes (the package is "type": "module"), so a CommonJS
// consumer under node16 or nodenext can import it, and an ES module too.

/** Base class of a store: `export class Market extends Store` in a *.xtr.ts notifies its subscribers when it changes. */
export declare abstract class Store {
  // Public: a subclass without a constructor of its own inherits it, and `abstract` already forbids `new Store()`.
  constructor();
  private readonly __xtrStore: true;
}

/** Calls `listener(value, previous)` when the result of `selector` changes. Returns the function that stops it. */
export declare function subscribe<S extends Store, T>(store: S, selector: (store: S) => T, listener: (value: T, previous: T) => void): () => void;

/**
 * @deprecated `persist` is exported by `xtrjs/store/persist`: `import { persist, flush, erase } from 'xtrjs/store/persist'`.
 * (Declared here only so that the error says where it is; `xtrjs/store` does not export it.)
 */
export declare function persist(...moved: 'import { persist } from "xtrjs/store/persist"'[]): never;
/** @deprecated `flush` is exported by `xtrjs/store/persist`: `import { flush } from 'xtrjs/store/persist'`. */
export declare function flush(...moved: 'import { flush } from "xtrjs/store/persist"'[]): never;
/** @deprecated `erase` is exported by `xtrjs/store/persist`: `import { erase } from 'xtrjs/store/persist'`. */
export declare function erase(...moved: 'import { erase } from "xtrjs/store/persist"'[]): never;

/**
 * @internal
 * Key: 'm:name' | 'get:name' | 'set:name'. Value: [fields read, fields written, 1 if it certainly writes], and a fourth
 * element 1 when the member returns a row of a table as the plain record (its result is a copy). Fields are bit masks.
 */
export type StoreMeta = Record<string, [reads: number, writes: number, sure: 0 | 1] | [reads: number, writes: number, sure: 0 | 1, copy: 1]>;

/**
 * @internal Wraps the prototype's members in place. `persist`, for a class the compiler made: its saved fields
 * (`[source name, shape]` in declaration order, a shape used more than once given once in `defs` and elsewhere as
 * `{ $: index }`) and the bit mask of those fields in the effect masks.
 */
export declare function __storeClass<C>(cls: C, meta: StoreMeta, persist?: StorePersistMeta): C;

/** @internal What `__storeClass` receives for `persist`: fields, mask and the shapes used more than once. */
export type StorePersistMeta = [fields: [source: string, shape: unknown][], mask: number, defs?: unknown[]];

/** @internal The record of a Shape: its fields in declaration order, at least one. */
export type RecordShape = { readonly record: readonly (readonly [name: string, type: Shape])[] };

/** @internal The type of a saved value, as the compiler describes it (docs/store-format.md, "The shape of a store"). */
export type Shape =
  | 'i32' | 'f64' | 'bool' | 'string' | 'date'
  | { readonly oneOf: readonly string[] } | { readonly oneOf: readonly number[] } | { readonly oneOf: readonly boolean[] }
  | { readonly enum: readonly (readonly [name: string, value: number])[] }
  | { readonly optional: Shape; readonly absent: 'undefined' | 'null' | 'both' }
  | RecordShape
  | { readonly tuple: readonly Shape[] }
  | { readonly array: Shape }
  | { readonly typed: 'Int8Array' | 'Uint8Array' | 'Uint8ClampedArray' | 'Int16Array' | 'Uint16Array' | 'Int32Array' | 'Uint32Array' | 'Float32Array' | 'Float64Array' }
  | { readonly map: Shape; readonly to: Shape }
  | { readonly set: Shape }
  | { readonly union: string; readonly variants: readonly RecordShape[] }
  | { readonly table: string; readonly row: RecordShape }
  | { readonly no: string };

/**
 * @internal How the class of `store` is saved, or undefined if it is not a store class the compiler made. `shape`: its
 * saved fields by name in the file (the source name without `#`), in declaration order, frozen; `sources`: the source
 * name of each (`#coins`), for messages; `mask`: their bits in the effect masks. `read` and `write` exist only on the
 * JavaScript class (Debug, or Release running the twin): `read` gives every saved field (a table as its own Map from key
 * to row, not a copy); `write` sets the given fields at once (a table rebuilt from a Map or an array of rows, its rows
 * frozen) and leaves the others alone, without notifying anyone.
 */
export declare function __storePersist(store: object): StorePersist | undefined;

/** @internal What `__storePersist` gives (one object per class). */
export type StorePersist = {
  readonly name: string;
  readonly shape: { readonly [field: string]: Shape };
  readonly sources: { readonly [field: string]: string };
  readonly mask: number;
  readonly read?: (store: object) => Record<string, unknown>;
  readonly write?: (store: object, values: Record<string, unknown>) => void;
  /** Only on the native class of Release: its registry functions `<Class>__persist__save` and `__load` (`this` is the store). */
  readonly save?: (name: string) => number;
  readonly load?: (bytes: Uint8Array) => number;
};

/**
 * @internal `stores`: positions of the Store parameters. The call is one action that reads and writes every field.
 * `sure[i]`: 1 if the function surely changes the store at `stores[i]` (a selector that calls it throws before it runs).
 * `copy`: 1 if it returns a row of a table as the plain record (its result is a copy).
 */
export declare function __storeFunction<F>(fn: F, stores: number[], sure?: (0 | 1)[], copy?: 0 | 1): F;

/**
 * @internal The current result of `selector`, the same object while it is equal, and its notices (for `useStore`).
 * `listen`'s callback also runs when the selector throws during a notice, and the action does not throw: get() then
 * runs the selector again and throws, so the error reaches React (or the component is unmounted first).
 */
export declare function __observe<S extends Store, T>(
  store: S,
  selector: (s: S) => T,
  previous?: { value: T },
  reader?: RowReader,
): { get(): T; listen(cb: () => void): () => void };

/** @internal A reader of rows: within it, a row that did not change keeps its object (the bridge's cache, in Release). */
export type RowReader = { readonly id: number; readonly closed: boolean };
/** @internal A new reader (for useStore); it gets its id from the bridge once there is one. */
export declare function __rowReader(): RowReader;
/** @internal The bridge forgets the reader's rows for good; until __openReader, it reads as outside any reader. */
export declare function __closeReader(reader: RowReader): void;
/** @internal A closed reader keeps rows again, under a new id. */
export declare function __openReader(reader: RowReader): void;

type i32 = number;

/**
 * A field of a store that `persist` does not save: a cache, a callback, a value derived from others. It is `T` for
 * TypeScript and for the compiled code; after a load it keeps the value the constructor gave it. Only as the whole type
 * of an instance field of a store (`#onTick: Transient<(p: f64) => void> = …`).
 */
export type Transient<T> = T;

/** The fields of T that can be a table's key: required, and a number (i32) or a string. */
type KeyField<T> = { [K in keyof T]-?: undefined extends T[K] ? never : T[K] extends number | string ? K : never }[keyof T] & string;

/** A row read from a table: a snapshot that a later change to the table does not modify. Frozen in JavaScript. */
export type Row<T> = { readonly [K in keyof T]: T[K] };

/**
 * The methods of Rows that give another Rows (or a plain array) and never change their receiver. Exported so that the
 * app's helpers and editor hovers can name it; a `*.xtr.ts` file writes `Rows<T>`.
 */
export interface RowsMethods<T> {
  filter(p: (row: Row<T>, i: i32) => boolean): Rows<T>;
  /** A new Rows in a stable order (ties keep their order); the receiver does not change. */
  sort(cmp: (a: Row<T>, b: Row<T>) => number): Rows<T>;
  slice(start?: i32, end?: i32): Rows<T>;
  map<U>(f: (row: Row<T>, i: i32) => U): U[];
  reduce<A>(f: (acc: A, row: Row<T>, i: i32) => A, init: A): A;
}

/**
 * Rows read from a table, in a list: a frozen array, inside the store and out of it, in Debug and in Release. Its own
 * methods come first, so `filter`, `sort` and `slice` give a new Rows (frozen too) anywhere, also on a store's result; it
 * is also a ReadonlyArray of rows, so it can be the `data` of a list (`map` gives a plain array). A method that changes
 * an array in place (push, reverse, splice, Array.prototype.sort) throws a TypeError on it.
 */
export type Rows<T> = RowsMethods<T> & ReadonlyArray<Row<T>>;

/** The fields a `patch` may change: any of T except the key. */
type Patch<T, K extends keyof T> = Partial<Omit<T, K>> & { [P in K]?: never };

/** The type of the key: the field named by K or, without K (`new Table<Coin>('id')`), any key field's. */
type KeyOf<T, K extends keyof T> = [K] extends [never] ? T[KeyField<T>] : T[K];

/**
 * A keyed collection of rows in insertion order, as a `#private` field of a store: `new Table<Coin, 'id'>('id')`. With
 * the key in the type (or a field annotated `Table<Coin, 'id'>`), TypeScript also checks that `patch` leaves it alone.
 */
export declare class Table<T extends object, K extends KeyField<T> = never> {
  constructor(key: [K] extends [never] ? KeyField<T> : K);
  /** Inserts the row, or replaces the one with its key in the same place. */
  set(row: T): void;
  /** Changes some fields (an object literal, without the key); false if the key is not present. */
  patch(id: KeyOf<T, K>, fields: [K] extends [never] ? Partial<T> : Patch<T, K>): boolean;
  remove(id: KeyOf<T, K>): boolean;
  clear(): void;
  /** Replaces every row: a repeated key keeps its first place and its last value. */
  replaceAll(rows: ReadonlyArray<T>): void;
  get(id: KeyOf<T, K>): Row<T> | undefined;
  has(id: KeyOf<T, K>): boolean;
  readonly size: i32;
  /** Every row, in insertion order. */
  rows(): Rows<T>;
  /**
   * The rows of the ids that are present, in the order of `ids` (a repeated id gives its row again): an array of keys,
   * or an Int32Array when the key is an i32.
   */
  pick(ids: ReadonlyArray<KeyOf<T, K>> | (number extends KeyOf<T, K> ? Int32Array : never)): Rows<T>;
  private readonly __xtrTable: true;
}

/**
 * @internal The class of a table site, with its row shape: the fields in declaration order, the key's name, and the
 * names of the fields that are i32.
 */
export declare function __storeTable(fields: string[], key: string, ints: string[]): new () => unknown;

/** @internal Finishes a new array of rows in place (the Rows prototype, then frozen) and returns it: the bridge calls it in Release. */
export declare function __storeRows<T>(rows: Row<T>[]): Rows<T>;
