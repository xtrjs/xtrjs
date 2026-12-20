// Typed JSON.parse, the same in JS and in native (tests/json-js.test.ts): each function reads a text into a type and returns the
// value. In native the text is read into the record (a TypeError with the path if it does not match the type); in JS, the Babel plugin
// wraps JSON.parse with the same check and builds the same value (the declared keys, in their order).
enum Color {
  Red,
  Green,
  Blue,
}
// A const enum and an enum with computed members: both with their values known at compile time.
const enum Level {
  Low = 1,
  Medium = 5,
  High = 10,
}
enum Bits {
  A = 1 << 0,
  B = 1 << 1,
  AB = A | B,
  Half = 1 / 2,
  Neg = -A,
  Inf = 1 / 0,
}
enum Dir {
  Up = 'up',
  Down = 'down',
}
type Point = { x: f64; y: f64 };
type Leg = { kind: 'walk'; meters: f64 } | { kind: 'bus'; line: string; stops: i32[] };
type Route = {
  legs: Leg[];
  total: f64;
  note?: string;
  extra: string | null;
  mode: 'fast' | 'brief';
  pair: [f64, string];
  active: boolean;
  point: Point | null;
  maybe?: i32 | null;
};
type Leaf = { v: i32; label?: 'x' | 'y' };
type Tree = { v: i32; children: Leaf[]; legs: Leg[][] };
type Boxed = { name: string; p: Point };
type Odd = { constructor: f64; toString?: string };
type One = 1 | 2.5;
type Order = { id: string; color: Color; level?: Level; bits: Bits[]; previous: Color | null };
type Event = { kind: 'paint'; color: Color } | { kind: 'nothing' };

export function path(s: string): Route {
  return JSON.parse(s) as Route;
}
export function integers(s: string): i32[] {
  return JSON.parse(s) as i32[];
}
export function numbers(s: string): f64[] {
  return JSON.parse(s) as f64[];
}
export function matrix(s: string): f64[][] {
  return JSON.parse(s) as f64[][];
}
export function tuple(s: string): [string, i32, boolean] {
  return JSON.parse(s) as [string, i32, boolean];
}
export function point(s: string): Point | null {
  return JSON.parse(s) as Point | null;
}
export function points(s: string): (Point | null)[] {
  return JSON.parse(s) as (Point | null)[];
}
export function text(s: string): string {
  return JSON.parse(s) as string;
}
export function boolean(s: string): boolean {
  return JSON.parse(s) as boolean;
}
export function number(s: string): f64 {
  return JSON.parse(s) as f64;
}
export function modes(s: string): ('a' | 'b')[] {
  return JSON.parse(s) as ('a' | 'b')[];
}
export function ones(s: string): One[] {
  return JSON.parse(s) as One[];
}
export function colors(s: string): Color[] {
  return JSON.parse(s) as Color[];
}
export function dirs(s: string): Dir[] {
  return JSON.parse(s) as Dir[];
}
export function levels(s: string): Level[] {
  return JSON.parse(s) as Level[];
}
export function bits(s: string): Bits[] {
  return JSON.parse(s) as Bits[];
}
export function order(s: string): Order {
  return JSON.parse(s) as Order;
}
export function event(s: string): Event {
  return JSON.parse(s) as Event;
}
export function pairColor(s: string): [Color, string] {
  return JSON.parse(s) as [Color, string];
}
export function oneColor(s: string): Color {
  return JSON.parse(s);
}
export function tree(s: string): Tree {
  return JSON.parse(s) as Tree;
}
export function leg(s: string): Leg {
  return JSON.parse(s) as Leg;
}
export function odd(s: string): Odd {
  return JSON.parse(s) as Odd;
}

// Type from context: an annotated variable, an argument, a record field and a return.
function sum(p: Point): f64 {
  return p.x + p.y;
}
export function annotated(s: string): f64 {
  const p: Point = JSON.parse(s);
  return p.x * 10 + p.y;
}
export function argument(s: string): f64 {
  return sum(JSON.parse(s));
}
export function field(s: string): Boxed {
  const c: Boxed = { name: 'n', p: JSON.parse(s) };
  return c;
}
function readRoute(s: string): Route {
  return JSON.parse(s);
}
export function returned(s: string): string {
  const r = readRoute(s);
  return `${r.legs.length} ${r.total} ${r.note === undefined ? '-' : r.note}`;
}

// A generic function with a single type: the copy for Point (the same location in the original file).
function readAs<T>(s: string): T {
  return JSON.parse(s) as T;
}
export function generic(s: string): f64 {
  const p = readAs<Point>(s);
  return p.x - p.y;
}

// The error is caught inside: the class and the message, as the file's code sees them.
export function caught(s: string): string {
  try {
    const p = JSON.parse(s) as Point;
    return `ok ${p.x}`;
  } catch (e) {
    if (e instanceof SyntaxError) return 'SyntaxError ' + e.message;
    if (e instanceof TypeError) return 'TypeError ' + e.message;
    throw e;
  }
}

// Round trip: reading, changing and writing back gives the same text in JS and in native (keys in declaration
// order, extra ones dropped, missing optionals left out, -0 as 0).
export function writeback(s: string): string {
  const r = JSON.parse(s) as Route;
  r.total = -r.total;
  r.legs.push({ kind: 'walk', meters: -0 });
  if (r.note === undefined) r.note = 'fresh';
  else r.note = undefined;
  return JSON.stringify(r);
}
export function roundTripIndent(s: string): string {
  const r = JSON.parse(s) as Route;
  return JSON.stringify(r, null, 2);
}
export function roundTripTree(s: string): string {
  const a = JSON.parse(s) as Tree;
  a.children.push({ v: 9, label: undefined });
  a.legs.push([]);
  a.legs[0].push({ kind: 'bus', line: 'L', stops: [a.v] });
  return JSON.stringify(a);
}
export function roundTripOrder(s: string): string {
  const p = JSON.parse(s) as Order;
  p.bits.push(Bits.AB);
  p.previous = p.color;
  p.color = Color.Blue;
  return JSON.stringify(p);
}
export function roundTripPoints(s: string): string {
  const ps = JSON.parse(s) as (Point | null)[];
  ps.push(null);
  return JSON.stringify(ps) + JSON.stringify(JSON.parse(s) as (Point | null)[], null, '\t');
}
export function roundTripEvent(s: string): string {
  const e = JSON.parse(s) as Event;
  return JSON.stringify(e) + ' ' + JSON.stringify([JSON.parse(s) as Event]);
}

// A numeric enum as a boundary argument is not checked (as in JS): only JSON.parse checks the members.
export function fromColor(c: Color): string {
  return 'c' + c;
}
