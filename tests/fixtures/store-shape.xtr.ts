// A store with a field of every type `persist` saves, two tables and a field it does not save (tests/store-shape.test.ts).
import { Store, Table, type Transient } from 'xtrjs/store';

enum Dir { Up, Down = 5, Left, Back = 5 }
enum Color { Red = 'r', Green = 'g' }
type Mode = 'walk' | 'bus';
type Point = { x: f64; y: f64 };
type Leg = { kind: 'stop'; id: i32 } | { kind: 'walk'; m: f64; note?: string };
type Moved = { dir: Dir.Up; n: i32 } | { dir: Dir.Down };
type Coin = { id: i32; name: string; price: f64; mode?: Mode; dir: Dir };
type Tag = { name: string; hits: i32; on: boolean };

export class Everything extends Store {
  #i: i32 = 0;
  #f: f64 = 0;
  #b = false;
  #s = '';
  #d: Date = new Date(0);
  #mode: Mode = 'walk';
  #small: 3 | 1 | 2 = 1;
  #yes: true = true;
  #color: Color = Color.Red;
  #dir: Dir = Dir.Up;
  #maybe: string | undefined = undefined;
  #nul: Mode | null = null;
  #both: i32 | null | undefined = undefined;
  #at: Point = { x: 0, y: 0 };
  #pair: [i32, string] = [0, ''];
  #list: f64[] = [];
  #modes: ReadonlyArray<Mode> = [];
  #i8: Int8Array = new Int8Array(0);
  #u8: Uint8Array = new Uint8Array(0);
  #u8c: Uint8ClampedArray = new Uint8ClampedArray(0);
  #i16: Int16Array = new Int16Array(0);
  #u16: Uint16Array = new Uint16Array(0);
  #i32s: Int32Array = new Int32Array(0);
  #u32: Uint32Array = new Uint32Array(0);
  #f32: Float32Array = new Float32Array(0);
  #f64s: Float64Array = new Float64Array(0);
  #points: Map<string, Point> = new Map();
  #ids: Set<i32> = new Set();
  #leg: Leg = { kind: 'stop', id: 0 };
  #legs: Leg[] = [];
  #moved: Moved = { dir: Dir.Down };
  #byDir: Map<Dir, Mode[]> = new Map();
  #coins = new Table<Coin>('id');
  #tags = new Table<Tag>('name');
  #ticks: Transient<i32> = 0;

  /** Every field away from its initial value. */
  fill(): void {
    this.#i = -7;
    this.#f = -0;
    this.#b = true;
    this.#s = 'héllo, 世界 😀';
    this.#d = new Date(86400000);
    this.#mode = 'bus';
    this.#small = 3;
    this.#color = Color.Green;
    this.#dir = Dir.Left;
    this.#maybe = 'here';
    this.#nul = 'walk';
    this.#both = null;
    this.#at = { x: 1.5, y: -2 };
    this.#pair = [4, 'four'];
    this.#list = [1, NaN, -0, 1e300];
    this.#modes = ['bus', 'walk', 'bus'];
    this.#i8 = new Int8Array([-128, 127]);
    this.#u8 = new Uint8Array([0, 255]);
    this.#u8c = new Uint8ClampedArray([9]);
    this.#i16 = new Int16Array([-32768]);
    this.#u16 = new Uint16Array([65535]);
    this.#i32s = new Int32Array([-2147483648, 5]);
    this.#u32 = new Uint32Array([4294967295]);
    this.#f32 = new Float32Array([0.5, -1]);
    this.#f64s = new Float64Array([Infinity, -0]);
    this.#points.set('a', { x: 1, y: 2 });
    this.#points.set('', { x: -1, y: 0 });
    this.#ids.add(3);
    this.#ids.add(-1);
    this.#leg = { kind: 'walk', m: 2.5, note: 'n' };
    this.#legs = [{ kind: 'walk', m: 1, note: undefined }, { kind: 'stop', id: 9 }];
    this.#moved = { dir: Dir.Up, n: 2 };
    this.#byDir.set(Dir.Back, ['walk']);
    this.#byDir.set(Dir.Up, []);
    this.#coins.set({ id: 2, name: 'two', price: 2.5, mode: undefined, dir: Dir.Down });
    this.#coins.set({ id: 1, name: 'one', price: -1, mode: 'bus', dir: Dir.Up });
    this.#tags.set({ name: 'x', hits: 3, on: true });
    this.#ticks = 5;
  }

  addCoin(id: i32, price: f64): void { this.#coins.set({ id, name: `c${id}`, price, mode: undefined, dir: Dir.Up }); }
  coinCount(): i32 { return this.#coins.size; }
  firstCoinName(): string { const c = this.#coins.get(1); return c === undefined ? '' : c.name; }
  get ticks(): i32 { return this.#ticks; }
  tick(): void { this.#ticks++; }
  get count(): i32 { return this.#i; }
}
