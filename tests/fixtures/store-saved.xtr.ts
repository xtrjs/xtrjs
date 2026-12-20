// Stores for persist() and flush() (tests/store-persist.test.ts): `Todos` has a table, plain fields and a Transient one;
// `Prefs` is a second store, to check names and the background save of several stores.
import { Store, Table, type Transient } from 'xtrjs/store';

type Todo = { id: i32; text: string; done: boolean };

export class Todos extends Store {
  #todos = new Table<Todo>('id');
  #title: string = '';
  #count: i32 = 0;
  #hover: Transient<i32> = -1;

  add(text: string): void {
    this.#count++;
    this.#todos.set({ id: this.#count, text, done: false });
  }

  rename(title: string): void { this.#title = title; }
  hover(id: i32): void { this.#hover = id; }

  get title(): string { return this.#title; }
  get count(): i32 { return this.#count; }
  get hovered(): i32 { return this.#hover; }
  get size(): i32 { return this.#todos.size; }
  textOf(id: i32): string { const r = this.#todos.get(id); return r === undefined ? '' : r.text; }
}

export class Prefs extends Store {
  #theme: string = 'light';

  setTheme(theme: string): void { this.#theme = theme; }
  get theme(): string { return this.#theme; }
}
