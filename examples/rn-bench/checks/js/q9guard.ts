// Ninth batch: x[i]! on collection fields (the RefCell fix, tests/fixtures/guard.ts) and single-return helpers
// with #[inline(always)] (tests/fixtures/inline.ts). checks/js/q9guard.ts: same text.
function join(xs: i32[][]): string {
  return xs.map((r) => r.join(',')).join(';');
}

type Q9GR = { x: f64; tags: i32[] };

class Q9Inside {
  lists: i32[][] = [[0], [1]];
}

export class Q9Buckets {
  #lists: i32[][] = [];
  #nums: f64[] = [];
  #reals: f64[][] = [[0.5], [1.5]];
  #cube: i32[][][] = [];
  #m: Map<i32, i32[]> = new Map<i32, i32[]>();
  #mm: Map<i32, i32[][]> = new Map<i32, i32[][]>();
  #recs: Q9GR[] = [{ x: 0, tags: [] }, { x: 1, tags: [1] }];
  #inside: Q9Inside = new Q9Inside();
  constructor(n: i32) {
    for (let i: i32 = 0; i < n; i++) {
      this.#lists.push([i]);
      this.#nums.push(i);
      this.#cube.push([[i], [(i + 10) | 0]]);
      this.#m.set(i, [i]);
      this.#mm.set(i, [[i], [(i + 20) | 0]]);
    }
  }
  add(i: i32, v: i32): i32 {
    this.#lists[i]!.push(v);
    return this.#lists[i]!.length;
  }
  remove(i: i32): i32 {
    const v: i32 | undefined = this.#lists[i]!.pop();
    return v ?? -1;
  }
  brief(i: i32): i32 {
    return this.#lists[i]!.splice(0, 1).length;
  }
  put(i: i32, v: i32): void {
    this.#lists[i]![0] = v;
  }
  sumInside(i: i32): void {
    this.#lists[i]![0] = (this.#lists[i]![0] + 1) | 0;
  }
  raiseInside(i: i32): void {
    this.#lists[i]![0]++;
  }
  sumF(i: i32): void {
    this.#reals[i]![0] += 1.5;
  }
  nested(i: i32, j: i32, v: i32): void {
    this.#cube[i]![j]!.push(v);
  }
  map(k: i32, v: i32): void {
    this.#m.get(k)!.push(v);
  }
  empty(i: i32): void {
    this.#lists[i]!.length = 0;
  }
  label(i: i32, v: i32): void {
    this.#recs[i]!.tags.push(v);
  }
  inOther(i: i32, v: i32): void {
    this.#inside.lists[i]!.push(v);
  }
  nestedMap(k: i32, i: i32, v: i32): void {
    this.#mm.get(k)![i]!.push(v);
  }
  mapPut(k: i32, i: i32, v: i32): void {
    this.#mm.get(k)![i]![0] = v;
  }
  alias(i: i32, v: i32): void {
    const that = this;
    that.#lists[i]!.push(v);
  }
  text(): string {
    const cube: string[] = this.#cube.map((c) => join(c));
    const m: string[] = [];
    this.#m.forEach((v, k) => m.push(`${k}:${v.join(',')}`));
    this.#mm.forEach((v, k) => m.push(`${k}:${join(v)}`));
    const rs: string[] = this.#recs.map((r) => r.tags.join(','));
    return `${join(this.#lists)} | ${this.#nums.join(',')} | ${this.#reals.map((r) => r.join(',')).join(';')} | ${cube.join('/')} | ${m.join(';')} | ${rs.join(';')} | ${join(this.#inside.lists)}`;
  }
}

class Q9Base {
  lists: i32[][] = [[0], [1]];
}
class Q9Child extends Q9Base {
  put(i: i32, v: i32): void {
    this.lists[i]!.push(v);
  }
}

export function guCase(what: i32, i: i32, j: i32): string {
  const b = new Q9Buckets(2);
  try {
    if (what === 0) b.add(i, 7);
    else if (what === 1) b.remove(i);
    else if (what === 2) b.brief(i);
    else if (what === 3) b.put(i, 7);
    else if (what === 4) b.sumInside(i);
    else if (what === 5) b.raiseInside(i);
    else if (what === 8) b.sumF(i);
    else if (what === 6) b.nested(i, j, 7);
    else if (what === 7) b.map(i, 7);
    else if (what === 9) b.alias(i, 7);
    else if (what === 10) b.empty(i);
    else if (what === 11) b.label(i, 7);
    else if (what === 12) b.inOther(i, 7);
    else if (what === 13) b.nestedMap(j, i, 7);
    else if (what === 14) b.mapPut(j, i, 7);
    return b.text();
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function guInherited(i: i32): string {
  const h = new Q9Child();
  try {
    h.put(i, 7);
    return join(h.lists);
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

// Outside the class, through a variable: the public field of another instance.
export function guOutside(i: i32): string {
  const h = new Q9Child();
  const another = h;
  try {
    another.lists[i]!.push(9);
    return join(h.lists);
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
  }
}

export function guRepro(i: i32): i32 {
  const b = new Q9Buckets(2);
  return b.add(i, 5);
}

function at(v: Float64Array, i: i32): f64 {
  return v[i]! + 1;
}

function sumE(v: Float64Array, i: i32): f64 {
  const x = v[i]!;
  return x + 1;
}

function twice(x: f64): f64 {
  return x * 2;
}

export class Q9Table {
  #v: Float64Array;
  #at: i32[];
  constructor(n: i32) {
    this.#v = new Float64Array(n);
    for (let i: i32 = 0; i < n; i++) this.#v[i] = f64(i) * 10;
    this.#at = [0, 1, 2];
  }
  #pos(k: i32, d: i32): f64 {
    return this.#v[(this.#at[k]! + d) | 0]!;
  }
  read(k: i32, d: i32): f64 {
    return this.#pos(k, d) + at(this.#v, d) + sumE(this.#v, d) + twice(1);
  }
}

export function guTest(k: i32, d: i32): string {
  try {
    const t = new Q9Table(4);
    return String(t.read(k, d));
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
