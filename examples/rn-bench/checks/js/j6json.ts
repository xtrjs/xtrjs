// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/json.ts with exports prefixed j6.
// Typed JSON (tests/json.test.ts): JSON.stringify of everything the language represents and JSON.parse into a declared
// type. The generated Rust gives the same text as JavaScript (Node and Hermes).
type Point = { x: number; y: number };
type Stop = { id: string; name: string; pos: Point; lines: string[]; zone?: number; note: string | null };
type Leg = { kind: 'walk'; meters: number } | { kind: 'bus'; line: string; stops: i32[] };
type Mode = 'fast' | 'brief';
type Route = { legs: Leg[]; total: number; mode: Mode; pair: [number, string]; active: boolean };

export function j6Numbers(k: number): string {
  const xs: number[] = [0, -0, 1.5, -1e21, 1e21, 1e-7, 123456789012345680000, 0.1 + 0.2, 5e-324, NaN, Infinity, -Infinity, k / 3, -k];
  return JSON.stringify(xs);
}

export function j6Integers(k: i32): string {
  const xs: i32[] = [0, -1, 2147483647, -2147483648, k];
  return JSON.stringify(xs) + JSON.stringify(k) + JSON.stringify(true) + JSON.stringify(false);
}

export function j6Strings(k: i32): string {
  const lone = String.fromCharCode(0xd800) + 'x' + String.fromCharCode(0xdc00);
  const pair = String.fromCharCode(0xd83d, 0xde00);
  const control = String.fromCharCode(0, 1, 8, 9, 10, 12, 13, 31, 127, 0x2028, 0x2029);
  const xs: string[] = [lone, pair, control, '"\\/', 'ñandú €', '', String.fromCharCode(0xdbff), String.fromCharCode(0xd800, 0xd800, 0xdc00), 'k' + k];
  return JSON.stringify(xs) + JSON.stringify(lone);
}

export function j6TypedArrays(k: i32): string {
  const f = new Float64Array([1, -0, NaN, 2.5, f64(k)]);
  const u = new Uint8Array([1, 2, 255]);
  const i = new Int16Array([-3, 4]);
  const c = new Float32Array([0.1, 1e30]);
  const v = new Uint32Array([4294967295]);
  const empty = new Int32Array(0);
  return JSON.stringify(f) + JSON.stringify(u) + JSON.stringify(i) + JSON.stringify(c) + JSON.stringify(v) + JSON.stringify(empty) + JSON.stringify(f.subarray(1, 3));
}

function stop(k: number): Stop {
  const p: Stop = { id: 'p' + k, name: 'Plaça ' + k, pos: { x: k / 2, y: -k }, lines: ['1', '2b'], zone: k > 1 ? k : undefined, note: k > 2 ? 'ok' : null };
  return p;
}

export function j6Records(k: number): string {
  const ps: Stop[] = [];
  for (let i = 0; i < k; i++) ps.push(stop(i));
  const one = stop(k);
  return JSON.stringify(ps) + JSON.stringify(one) + JSON.stringify(one.pos) + JSON.stringify(one.zone === undefined ? 0 : one.zone);
}

export function j6Optionals(k: number): string {
  const xs: (number | undefined)[] = [1, undefined, k];
  const ys: (string | null)[] = ['a', null];
  const z: number | null = k > 1 ? null : k;
  const w: (boolean | null | undefined)[] = [true, null, undefined];
  return JSON.stringify(xs) + JSON.stringify(ys) + JSON.stringify(z) + JSON.stringify(w);
}

function path(k: number): Route {
  const legs: Leg[] = [{ kind: 'walk', meters: 120.5 }, { kind: 'bus', line: 'L' + k, stops: [1, 2, 3] }];
  return { legs: legs, total: k * 10, mode: k > 1 ? 'fast' : 'brief', pair: [k, 'x'], active: k > 0 };
}

export function j6Unions(k: number): string {
  const r = path(k);
  const t: Leg = { kind: 'walk', meters: k };
  const p: [number, string, boolean] = [k, 's', false];
  return JSON.stringify(r) + JSON.stringify(t) + JSON.stringify(p) + JSON.stringify(r.mode);
}

export function j6Collections(k: number): string {
  const m = new Map<string, number>();
  m.set('a', k);
  const s = new Set<number>();
  s.add(k);
  const empty: number[] = [];
  const nested: number[][] = [[], [1], [k, 2]];
  return JSON.stringify(m) + JSON.stringify(s) + JSON.stringify(empty) + JSON.stringify(nested);
}

export function j6Dates(t: number): string {
  const ds: Date[] = [new Date(0), new Date(NaN), new Date(-1e14), new Date(8.64e15), new Date(t)];
  return JSON.stringify(ds) + JSON.stringify(new Date(t));
}

class Base {
  isActive = true;
  name: string;
  #secret = 3;
  constructor(name: string) {
    this.name = name;
  }
  get twice(): number {
    return this.#secret * 2;
  }
}

class Line extends Base {
  color: string | undefined = undefined;
  stops: number[];
  start: Date;
  constructor(name: string, n: number) {
    super(name);
    this.stops = [n, n + 1];
    this.start = new Date(n * 1000);
  }
}

class Node {
  sig: Node | undefined = undefined;
  value: number;
  constructor(value: number) {
    this.value = value;
  }
}

export function j6Classes(k: number): string {
  const b = new Base('b' + k);
  const l = new Line('l', k);
  const asBase: Base = new Line('x', 1);
  const ls: Base[] = [b, l, asBase];
  const a = new Node(1);
  a.sig = new Node(2);
  return JSON.stringify(b) + JSON.stringify(l) + JSON.stringify(ls) + JSON.stringify(a);
}

export function j6Cycle(k: number): string {
  const a = new Node(k);
  const b = new Node(2);
  a.sig = b;
  b.sig = a;
  try {
    return JSON.stringify(a);
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

/** A list of n nodes: Hermes throws RangeError from 512 levels on. */
export function j6Deep(n: number): string {
  const head = new Node(0);
  let last = head;
  for (let i = 1; i < n; i++) {
    const x = new Node(i);
    last.sig = x;
    last = x;
  }
  try {
    return 'len ' + JSON.stringify(head).length;
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6Namespaces(k: number, s: string): string {
  const r = path(k);
  const empty: number[] = [];
  const m = new Map<string, number>();
  return (
    JSON.stringify(r, null, 2) +
    JSON.stringify(r, null, 'ab') +
    JSON.stringify(r, undefined, 20) +
    JSON.stringify(r, null, -1) +
    JSON.stringify(r, null, 2.7) +
    JSON.stringify(r, null, '') +
    JSON.stringify(r, null, 'abcdefghijklmn') +
    JSON.stringify(r, null, k) +
    JSON.stringify(r, null, s) +
    JSON.stringify(empty, null, 2) +
    JSON.stringify(m, null, 2) +
    JSON.stringify(stop(1), null, '\t') +
    JSON.stringify(new Float64Array([1, 2]), null, 1)
  );
}

// ---- Typed JSON.parse ----
// Custom types (from when a record read with JSON.parse could not be converted with JSON.stringify, TSN129).
type PointIn = { x: number; y: number };
type StopIn = { id: string; name: string; pos: PointIn; lines: string[]; zone?: number; note: string | null };
type LegIn = { kind: 'walk'; meters: number } | { kind: 'bus'; line: string; stops: i32[] };
type RouteIn = { legs: LegIn[]; total: number; mode: Mode; pair: [number, string]; active: boolean };

function describeRoute(r: RouteIn): string {
  let s = r.mode + ' ' + r.total + ' ' + r.active + ' ' + r.pair[0] + r.pair[1] + ' [';
  for (const t of r.legs) {
    if (t.kind === 'walk') s += 'walk ' + t.meters + ';';
    else s += 'bus ' + t.line + ' ' + t.stops.join('/') + ';';
  }
  return s + ']';
}

export function j6ReadRoute(text: string): string {
  try {
    const r = JSON.parse(text) as RouteIn;
    return describeRoute(r);
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6ReadStops(text: string): string {
  try {
    const ps: StopIn[] = JSON.parse(text);
    let s = '';
    for (const p of ps) s += p.id + '|' + p.name + '|' + p.pos.x + ',' + p.pos.y + '|' + p.lines.join('+') + '|' + (p.zone === undefined ? 'no zone' : String(p.zone)) + '|' + (p.note ?? 'null') + ';';
    return s;
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6WriteBackNumbers(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text) as number[]);
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6WriteBackStrings(text: string): string {
  try {
    const xs = JSON.parse(text) as string[];
    let s = '';
    for (const x of xs) s += x.length + ':';
    return s + JSON.stringify(xs);
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6ReadNumber(text: string): string {
  try {
    const x = JSON.parse(text) as number;
    return 'n ' + x + ' ' + (1 / x);
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6ReadOptional(text: string): string {
  try {
    const x = JSON.parse(text) as PointIn | null;
    return x === null ? 'null' : 'p ' + x.x + ' ' + x.y;
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6ReadTuple(text: string): string {
  try {
    const t = JSON.parse(text) as [string, i32, boolean];
    return t[0] + '/' + t[1] + '/' + t[2];
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6ReadModes(text: string): string {
  try {
    const ms = JSON.parse(text) as Mode[];
    return ms.join(',');
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6ReadText(text: string): string {
  try {
    const x = JSON.parse(text) as string;
    return x.length + ':' + x;
  } catch (e) {
    if (e instanceof Error) return e.name + ': ' + e.message;
    return '?';
  }
}

export function j6WriteNumbers(xs: Float64Array): string {
  const a: number[] = [];
  for (const x of xs) a.push(x);
  return JSON.stringify(a);
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
