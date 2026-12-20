// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/unions.ts with exports prefixed u6.
// Literal types and unions of literals (tests/unions.test.ts): `'bus' | 'train'`, `1 | -1`, comparisons, a switch
// that is exhaustive the way TypeScript checks it, and the same values as in Node.
export type Mode = 'bus' | 'train' | 'walk';
export type Direction = 1 | -1;
type Fast = 'train';

function speed(m: Mode): f64 {
  switch (m) {
    case 'bus':
      return 30;
    case 'train':
      return 80;
    case 'walk':
      return 5;
  }
}

function label(m: Mode): string {
  if (m === 'bus') return 'Bus';
  if (m === 'train') return 'Train';
  // TypeScript narrows m to 'walk'.
  return 'Walk ' + m;
}

function next(m: Mode): Mode {
  switch (m) {
    case 'bus':
      return 'train';
    case 'train':
      return 'walk';
    default:
      return 'bus';
  }
}

function codeOf(m: Mode): i32 {
  let r: i32 = 0;
  switch (m) {
    case 'bus':
      r = 1;
      break;
    case 'train':
      r = 2;
      break;
    case 'walk':
      r = 3;
      break;
  }
  return r;
}

function isFast(m: Mode): boolean {
  const r: Fast = 'train';
  return m === r;
}

function modeOf(k: i32): Mode {
  if (k === 0) return 'bus';
  if (k === 1) return 'train';
  return 'walk';
}

export function u6Modes(k: i32): string {
  const m = modeOf(k);
  const all: Mode[] = ['bus', 'train', 'walk', m];
  let out = `${speed(m)} ${label(m)} ${next(m)} ${codeOf(m)} ${isFast(m)}`;
  const count = new Map<Mode, i32>();
  for (const x of all) count.set(x, ((count.get(x) ?? 0) + 1) | 0);
  for (const [x, n] of count) out += ` ${x}=${n}`;
  const s: Direction = (k & 1) === 0 ? 1 : -1;
  out += ` ${s * 2.5}`;
  let p: Mode | undefined = undefined;
  if (k > 0) p = next(m);
  out += ` ${p ?? 'none'} ${all.indexOf('walk')} ${all.join('/')}`;
  let total = 0;
  for (const x of all) total += speed(x);
  return out + ` ${total}`;
}

export function u6Direction(s: Direction, x: f64): f64 {
  return s === 1 ? x : -x;
}

export function u6Change(m: Mode): Mode {
  return next(m);
}

// ---- discriminated unions of records ----
export type Leg = { kind: 'stop'; id: i32; name: string } | { kind: 'walk'; meters: f64 } | { kind: 'wait'; min: f64; reason: string };
type Trip = { name: string; legs: Leg[] };
export type Point = { typ: 'p'; x: f64; y: f64 };
export type Circle = { typ: 'c'; r: f64; center: Point };
export type Figure = Point | Circle;

function duration(t: Leg): f64 {
  switch (t.kind) {
    case 'stop':
      return 0.5;
    case 'walk':
      return t.meters / 80;
    case 'wait':
      return t.min;
  }
}

function describe(t: Leg): string {
  if (t.kind === 'stop') return `stop ${t.id} ${t.name}`;
  if (t.kind !== 'walk') return `wait ${t.min} (${t.reason})`;
  return `walk ${t.meters}`;
}

function area(f: Figure): f64 {
  if (f.typ === 'p') return 0;
  return Math.PI * f.r * f.r;
}

function shift(f: Figure, dx: f64): Figure {
  if (f.typ === 'p') return { typ: 'p', x: f.x + dx, y: f.y };
  return { typ: 'c', r: f.r, center: { typ: 'p', x: f.center.x + dx, y: f.center.y } };
}

function distance(p: Point): f64 {
  return Math.hypot(p.x, p.y);
}

function legOf(k: i32): Leg {
  if (k === 0) return { kind: 'stop', id: 7, name: 'Plaça' };
  if (k === 1) return { kind: 'walk', meters: 240 };
  return { kind: 'wait', min: 3, reason: 'bus' };
}

function lengthen(t: Leg, m: f64): void {
  if (t.kind === 'walk') t.meters += m;
}

export function u6Legs(n: i32): string {
  const v: Trip = { name: 'trip', legs: [] };
  for (let i: i32 = 0; i < n; i++) v.legs.push(legOf((i % 3) | 0));
  let out = v.name;
  let total = 0;
  for (const t of v.legs) {
    out += ` [${t.kind}] ${describe(t)}`;
    total += duration(t);
  }
  for (let i: i32 = 0; i < v.legs.length; i++) lengthen(v.legs[i], 1.5);
  for (const t of v.legs) {
    if (t.kind === 'walk') out += ` +${t.meters}`;
  }
  const i = v.legs.findIndex((t) => t.kind === 'wait');
  if (i >= 0) {
    const first = v.legs[i];
    if (first.kind === 'wait') out += ` first=${first.reason}`;
  }
  const byId = new Map<i32, Leg>();
  byId.set(1, { kind: 'walk', meters: 5 });
  byId.set(2, legOf(0));
  for (const [k, t] of byId) out += ` ${k}:${t.kind}`;
  let t: Leg = legOf(1);
  if (t.kind === 'walk') {
    const copy = t;
    out += ` copy=${copy.meters}`;
  }
  t = legOf(2);
  out += ` ${t.kind}`;
  return `${out} total=${total}`;
}

export function u6Figures(dx: f64): string {
  const fs: Figure[] = [{ typ: 'p', x: 3, y: 4 }, { typ: 'c', r: 2, center: { typ: 'p', x: 1, y: 1 } }];
  let out = '';
  for (const f of fs) {
    const g = shift(f, dx);
    out += ` ${g.typ}:${area(g)}`;
    if (g.typ === 'p') out += ` d=${distance(g)}`;
    else out += ` c=${distance(g.center)}`;
  }
  const p: Point = { typ: 'p', x: dx, y: 0 };
  const f: Figure = p;
  return out + ` ${area(f)} ${f.typ}`;
}

// A union that includes another, `?:` on the tag and an optional union.
type Base = { typ: 'a'; x: f64 } | { typ: 'b'; s: string };
type More = Base | { typ: 'c'; n: i32 };

function moreText(m: More | undefined): string {
  if (m === undefined) return '-';
  return m.typ === 'a' ? `a${m.x}` : m.typ === 'b' ? `b${m.s}` : `c${m.n}`;
}

export function u6Combined(k: i32): string {
  const xs: (More | undefined)[] = [{ typ: 'a', x: 1.5 }, undefined, { typ: 'c', n: k }];
  const b: Base = k > 0 ? { typ: 'b', s: 'k' } : { typ: 'a', x: -1 };
  xs.push(b);
  let out = '';
  for (const m of xs) out += `[${moreText(m)}]`;
  return out;
}

// Class fields: a union, a tuple and a union of literals (references, like fields that are records).
class Journey {
  leg: Base;
  pos: [f64, f64];
  mode: Mode;
  pair: [string, i32];
  constructor() {
    this.leg = { typ: 'a', x: 1 };
    this.pos = [1, 2];
    this.mode = 'bus';
    this.pair = ['z', 3];
  }
  text(): string {
    const k = this.leg.typ === 'a' ? `a${this.leg.x}` : `b${this.leg.s}`;
    return `${k} ${this.leg.typ} ${this.pos[0]},${this.pos[1]} ${this.mode} ${this.pair[0]}${this.pair[1]}`;
  }
  moves(dx: f64): void {
    this.pos = [this.pos[0] + dx, this.pos[1]];
    if (this.leg.typ === 'a') this.leg = { typ: 'a', x: this.leg.x + dx };
  }
}

export function u6InClasses(k: i32): string {
  const c = new Journey();
  let out = c.text();
  c.moves(2.5);
  out += ' | ' + c.text();
  if (k > 0) c.leg = { typ: 'b', s: 'q' + k };
  c.mode = k > 1 ? 'train' : 'bus';
  const [a, b] = c.pos;
  out += ' | ' + c.text() + ` ${a + b}`;
  if (c.leg.typ === 'b') out += ' ' + c.leg.s.length;
  return out;
}
