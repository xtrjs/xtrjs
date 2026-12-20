// Stores saved and loaded by native code (tests/store-persist-native.test.ts): `All` has the fields of the reference
// file all.xtrs (tests/store-format.test.ts) with every type the format has; `Small`, `Items` and `Hand` have exactly the
// shapes of small.xtrs, table.xtrs and hand.xtrs, so that native code writes those files byte for byte.
import { Store, Table } from 'xtrjs/store';

enum Dir { Up = 0, Down = 1, Left = 10, Right = 11 }
type Mode = 'bus' | 'train' | 'walk';
type Point = { x: f64; y: f64 };
type Frame = { min: Point; max: Point; label?: string };
type Leg = { kind: 'stop'; id: i32; name: string } | { meters: f64; kind: 'walk' } | { kind: 'none' };
type Move = { dir: Dir.Up; n: f64 } | { dir: Dir.Down };
type TypedIn = { xs: Float64Array; n: i32 };
type Cell = { a: i32 };
type Coin = { id: i32; name: string; price: f64; note?: string; owner: string | null; active: boolean; mode: Mode };
type Code = { code: string; n: i32 };
type Id = { id: i32 };

export class All extends Store {
  #count: i32 = 0;
  #total: f64 = 0;
  #on = false;
  #title = '';
  #when: Date = new Date(0);
  #never: Date = new Date(0);
  #mode: Mode = 'bus';
  #color: 'red' | 'green' = 'red';
  #step: 1 | -1 | 0.5 = 1;
  #dir: Dir = Dir.Up;
  #dirs: Dir[] = [];
  #yes: true = true;
  #maybe: f64 | undefined = undefined;
  #gone: f64 | undefined = undefined;
  #nul: string | null = null;
  #both: (i32[] | null | undefined)[] = [];
  #box: Frame = { min: { x: 0, y: 0 }, max: { x: 0, y: 0 }, label: undefined };
  #pair: [string, i32] = ['', 0];
  #pairs: [string, f64 | null][] = [];
  #grid: f64[][] = [];
  #flags: boolean[] = [];
  #i8: Int8Array = new Int8Array(0);
  #u8: Uint8Array = new Uint8Array(0);
  #c8: Uint8ClampedArray = new Uint8ClampedArray(0);
  #i16: Int16Array = new Int16Array(0);
  #u16: Uint16Array = new Uint16Array(0);
  #i32s: Int32Array = new Int32Array(0);
  #u32: Uint32Array = new Uint32Array(0);
  #f32: Float32Array = new Float32Array(0);
  #f64s: Float64Array = new Float64Array(0);
  #typedIn: TypedIn = { xs: new Float64Array(0), n: 0 };
  #byName: Map<string, Point[]> = new Map();
  #counts: Map<i32, i32 | null> = new Map();
  #modes: Map<Mode, boolean> = new Map();
  #byDir: Map<Dir, string> = new Map();
  #tags: Set<string> = new Set();
  #nums: Set<f64> = new Set();
  #legs: Leg[] = [];
  #leg: Leg = { kind: 'none' };
  #moves: Move[] = [];
  #dates: Date[] = [];
  #words: string[] = [];
  #empty: Cell[] = [];
  #coins = new Table<Coin>('id');
  #codes = new Table<Code>('code');
  #none = new Table<Id>('id');

  /** The values of allState() in tests/store-format.test.ts that a typed program can hold (not 42 or 2.5 as a Dir). */
  fill(): void {
    this.#count = -7;
    this.#total = 5e-324;
    this.#on = true;
    this.#title = 'a\uDFFFb\uDBFF\u0000ÿ';
    this.#when = new Date(1797413400000);
    this.#never = new Date(NaN);
    this.#mode = 'train';
    this.#color = 'green';
    this.#step = -1;
    this.#dir = Dir.Right;
    this.#dirs = [Dir.Up, Dir.Right, Dir.Down, Dir.Left];
    this.#maybe = 2.5;
    this.#gone = undefined;
    this.#nul = null;
    this.#both = [[1, 2], null, undefined, [], [-1]];
    this.#box = { min: { x: -Infinity, y: 0 }, max: { x: Infinity, y: 1.7976931348623157e308 }, label: undefined };
    this.#pair = ['p', 3];
    this.#pairs = [['a', 1], ['b', null]];
    this.#grid = [[1, 2, 3], [], [NaN, -0]];
    this.#flags = [true, false, false, true, true, true, false, true, true];
    this.#i8 = new Int8Array([-128, 0, 127]);
    this.#u8 = new Uint8Array([0, 255]);
    this.#c8 = new Uint8ClampedArray([0, 128, 255]);
    this.#i16 = new Int16Array([-32768, 32767]);
    this.#u16 = new Uint16Array([65535]);
    this.#i32s = new Int32Array([-2147483648, 2147483647]);
    this.#u32 = new Uint32Array([4294967295, 0]);
    this.#f32 = new Float32Array([1.5, NaN, -0, Infinity]);
    this.#f64s = new Float64Array([NaN, -0, 1e300]);
    this.#typedIn = { xs: new Float64Array([1, 2]), n: 2 };
    this.#byName.set('a', [{ x: 1, y: 2 }]);
    this.#byName.set('b', []);
    this.#byName.set('', [{ x: 3, y: 4 }, { x: 5, y: 6 }]);
    this.#counts.set(3, 1);
    this.#counts.set(-1, null);
    this.#counts.set(0, 0);
    this.#modes.set('walk', true);
    this.#modes.set('bus', false);
    this.#byDir.set(Dir.Left, 'left');
    this.#byDir.set(Dir.Up, 'up');
    this.#tags.add('x');
    this.#tags.add('y');
    this.#tags.add('');
    this.#nums.add(NaN);
    this.#nums.add(1);
    this.#nums.add(Infinity);
    this.#nums.add(-0);
    this.#legs = [{ meters: 3, kind: 'walk' }, { kind: 'stop', id: 9, name: 'Sé' }, { kind: 'none' }, { meters: -0, kind: 'walk' }];
    this.#leg = { kind: 'stop', id: -1, name: '\uD800' };
    this.#moves = [{ dir: Dir.Down }, { dir: Dir.Up, n: 2 }];
    this.#dates = [new Date(0), new Date(-8.64e15), new Date(8.64e15)];
    this.#words = ['latin', 'only'];
    this.#coins.set({ id: 1, name: 'one', price: 1.5, note: undefined, owner: null, active: true, mode: 'bus' });
    this.#coins.set({ id: -2147483648, name: '€ 😀', price: NaN, note: 'n', owner: 'o', active: false, mode: 'walk' });
    this.#coins.set({ id: 2147483647, name: '', price: -0, note: '\uD800', owner: null, active: true, mode: 'train' });
    this.#codes.set({ code: 'b', n: 1 });
    this.#codes.set({ code: 'a', n: 2 });
  }

  /** Changes some of everything (an action between a save and the end of its write). */
  shake(): void {
    this.#count++;
    this.#title = `${this.#title}!`;
    this.#dirs.push(Dir.Left);
    this.#byName.set('z', []);
    this.#coins.set({ id: 7, name: 'seven', price: 7, note: undefined, owner: null, active: false, mode: 'walk' });
    this.#coins.remove(1);
    this.#when.setTime(5);
  }

  get count(): i32 { return this.#count; }
  get coinCount(): i32 { return this.#coins.size; }
}

type Flag = { id: i32; ok: boolean };

export class Small extends Store {
  #n: i32 = 0;
  #tags: (string | undefined)[] = [];
  #t = new Table<Flag>('id');

  fill(): void {
    this.#n = 7;
    this.#tags = ['é', undefined];
    this.#t.set({ id: 3, ok: true });
  }

  get n(): i32 { return this.#n; }
  bump(): void { this.#n++; }
}

type Item = { id: i32; name: string; price: f64; category: i32 };

export class Items extends Store {
  #items = new Table<Item>('id');

  /** The 50 rows of table.xtrs. */
  fill(): void {
    for (let i: i32 = 0; i < 50; i++) {
      this.#items.set({ id: (i * 7 - 100) | 0, name: i % 5 !== 0 ? `item ${i}` : `ítem ${i} ☃`, price: i / 3, category: (i % 4) | 0 });
    }
  }

  /** `n` rows, for the timings. */
  many(n: i32): void {
    for (let i: i32 = 0; i < n; i++) this.#items.set({ id: i, name: `item ${i}`, price: i / 3, category: (i % 4) | 0 });
  }

  get size(): i32 { return this.#items.size; }
  nameOf(id: i32): string { const r = this.#items.get(id); return r === undefined ? '' : r.name; }
}

enum E { A = 0, B = 5 }
type P = { k: 'p'; x: f64 };
type Q = { k: 'q' };

export class Hand extends Store {
  #e: E[] = [];
  #o: (i32 | null | undefined)[] = [];
  #w: Set<string> = new Set();
  #u: (P | Q)[] = [];

  fill(): void {
    this.#e = [E.B, E.A];
    this.#o = [1, null, undefined];
    this.#w.add('Ā');
    this.#w.add('b');
    this.#u = [{ k: 'q' }, { k: 'p', x: 1.5 }];
  }
}
