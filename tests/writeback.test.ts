// Array, Map, Set and record parameters the function changes (write-back): inside native code they are passed
// by reference (`&mut`), so the caller sees the changes as in JS. Here: inference, identity and alias rules,
// and the JS ↔ Rust equivalence, calling the functions from Rust with local values.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as N from './fixtures/writeback.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/writeback.ts', import.meta.url));
const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;
const vi = (xs: number[]) => `vec![${xs.map((x) => `${x}_i32`).join(', ')}]`;
const pt = (p: N.Point) => `Point { x: ${rsF64(p.x)}, y: ${rsF64(p.y)} }`;
const pts = (ps: N.Point[]) => `vec![${ps.map(pt).join(', ')}]`;
const flatPts = (ps: N.Point[]) => ps.flatMap((p) => [p.x, p.y]);
const RS_PTS = (v: string) => `${v}.iter().flat_map(|p| [p.x, p.y]).collect::<Vec<f64>>()`;

test('parameters the function changes: the Rust signature is &mut and read-only ones stay &', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /pub fn push\(mut xs: &mut Vec<f64>, mut v: f64\)/);
  assert.match(code, /pub fn doubleUp2\(mut xs: &mut Vec<f64>\)/);
  assert.match(code, /pub fn sum\(mut xs: &\[f64\]\)/);
  assert.match(code, /pub fn copyInto\(mut dst: &mut Vec<f64>, mut src: &\[f64\]\)/);
  assert.match(code, /pub fn moves\(mut p: &mut Point, mut dx: f64\)/);
  assert.match(code, /pub fn grows\(mut r: &mut Route, mut x: f64\)/);
  assert.match(code, /pub fn rotate\(mut s: &mut TsnSet<i32>, mut k: i32\)/);
  assert.match(code, /pub fn raiseFirst\(mut ps: &mut Vec<Point>\)/);
  assert.match(code, /fn raiseY\(mut p: &mut Point\)/);
});

test('Array of scalars and of strings: the caller sees the changes, in JS and in Rust', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  const list = (xs: number[], rs: (v: string) => string, js: (xs: number[]) => number | void) => {
    const c = xs.slice();
    const r = js(c);
    cases.push({ rs: `{ let mut xs: Vec<f64> = ${vf(xs)}; let r = ${rs('&mut xs')}; let _ = &r; xs.push(tsn_num(r)); xs }`, js: [...c, typeof r === 'number' ? r : NaN], ty: 'arr' });
  };
  for (const xs of [[], [3, -0, 1.5], [NaN, 2, -Infinity, 2]]) {
    list(xs, (v) => `tsn_val(push(${v}, 4.5))`, (c) => N.push(c, 4.5));
    list(xs, (v) => `tsn_val(sorts(${v}))`, (c) => N.sorts(c));
    list(xs, (v) => `tsn_val(remove(${v}))`, (c) => N.remove(c));
    list(xs, (v) => `tsn_val(doubleUp2(${v}))`, (c) => N.doubleUp2(c));
    list(xs, (v) => `tsn_val(trims(${v}, ${Math.min(1, xs.length)}))`, (c) => N.trims(c, Math.min(1, xs.length)));
    list(xs, (v) => `tsn_val(writes(${v}, ${xs.length}, 9.0))`, (c) => N.writes(c, xs.length, 9));
    list(xs, (v) => `tsn_val(caught(${v}))`, (c) => N.caught(c));
    // Throws: changes made before the error remain (the Result is Err, and xs already has the push).
    list(xs, (v) => `pushAndThrow(${v}, -2.0).is_err()`, (c) => {
      try {
        N.pushAndThrow(c, -2);
      } catch {
        return 1;
      }
      return 0;
    });
  }
  for (const xs of [[1, 2, 3], [5]]) {
    const c = xs.slice();
    N.reverse(c);
    cases.push({ rs: `{ let mut xs: Vec<i32> = ${vi(xs)}; reverse(&mut xs); xs }`, js: c, ty: 'arr' });
    const d = xs.slice();
    const removed = N.splice(d, 0);
    cases.push({ rs: `{ let mut xs: Vec<i32> = ${vi(xs)}; let q = splice(&mut xs, 0); xs.extend(q); xs }`, js: [...d, ...removed], ty: 'arr' });
  }
  {
    const a = [1, 2, 3];
    const b = [9];
    N.pass(a, b);
    cases.push({ rs: `{ let mut a = ${vf([1, 2, 3])}; let mut b = ${vf([9])}; pass(&mut a, &mut b); a.push(-1.0); a.extend(b); a }`, js: [...a, -1, ...b], ty: 'arr' });
    const d: number[] = [7];
    N.copyInto(d, [1, 2]);
    cases.push({ rs: `{ let mut d = ${vf([7])}; copyInto(&mut d, &${vf([1, 2])}); d }`, js: d, ty: 'arr' });
  }
  {
    const bs = [true, false];
    N.negates(bs);
    cases.push({ rs: '{ let mut bs = vec![true, false]; negates(&mut bs); bs.iter().map(|b| if *b { 1.0 } else { 0.0 }).collect::<Vec<f64>>() }', js: bs.map(Number), ty: 'arr' });
    const ns = ['a', 'b'];
    N.greet(ns);
    cases.push({ rs: '{ let mut ns: Vec<TsnStr> = vec![TsnStr::from_slice(&[97]), TsnStr::from_slice(&[98])]; greet(&mut ns); ns.iter().flat_map(|s| { let mut v: Vec<f64> = s[..].iter().map(|u| *u as f64).collect(); v.push(-1.0); v }).collect::<Vec<f64>>() }', js: ns.flatMap((s) => [...Array.from(s, (c) => c.charCodeAt(0)), -1]), ty: 'arr' });
  }
  cases.push({ rs: 'local(5)', js: N.local(5), ty: 'f64' });
  {
    const m = [[3, 1], [], [0]];
    N.rows(m);
    cases.push({ rs: `{ let mut m: Vec<Vec<f64>> = vec![${vf([3, 1])}, vec![], ${vf([0])}]; rows(&mut m); m.iter().flat_map(|f| { let mut v = f.clone(); v.push(-99.0); v }).collect::<Vec<f64>>() }`, js: m.flatMap((f) => [...f, -99]), ty: 'arr' });
  }
  assert.deepEqual(compareWithRust(code + RS_NUM, cases), []);
});

/** `tsn_num(r)`: the function result as f64 (NaN if it returns nothing). */
const RS_NUM = `
trait TsnNum { fn tsn_num(self) -> f64; }
impl TsnNum for f64 { fn tsn_num(self) -> f64 { self } }
impl TsnNum for i32 { fn tsn_num(self) -> f64 { self as f64 } }
impl TsnNum for bool { fn tsn_num(self) -> f64 { if self { 1.0 } else { 0.0 } } }
impl TsnNum for () { fn tsn_num(self) -> f64 { f64::NAN } }
fn tsn_num<T: TsnNum>(x: T) -> f64 { x.tsn_num() }
`;

test('records, Map and Set: the caller sees the changes, in JS and in Rust', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  {
    const p = { x: 1, y: 2 };
    N.moves(p, 0.5);
    cases.push({ rs: `{ let mut p = ${pt({ x: 1, y: 2 })}; moves(&mut p, 0.5); vec![p.x, p.y] }`, js: [p.x, p.y], ty: 'arr' });
  }
  for (const ps of [[], [{ x: 1, y: 2 }, { x: -0, y: 3 }]]) {
    const c = ps.map((p) => ({ ...p }));
    const n = N.moveAll(c, 2);
    cases.push({ rs: `{ let mut ps = ${pts(ps)}; let n = moveAll(&mut ps, 2.0); let mut v = ${RS_PTS('ps')}; v.push(n as f64); v }`, js: [...flatPts(c), n], ty: 'arr' });
    const d = ps.map((p) => ({ ...p }));
    N.raiseFirst(d);
    cases.push({ rs: `{ let mut ps = ${pts(ps)}; raiseFirst(&mut ps); ${RS_PTS('ps')} }`, js: flatPts(d), ty: 'arr' });
  }
  {
    const r: N.Route = { id: 7, pts: [{ x: 1, y: 1 }], marks: new Set([3]) };
    N.grows(r, 2.5);
    cases.push({
      rs: `{ let mut r = Route { id: 7, pts: ${pts([{ x: 1, y: 1 }])}, marks: { let mut s = TsnSet::<i32>::new(); s.add(3); s } }; grows(&mut r, 2.5); let mut v = ${RS_PTS('r.pts')}; v.push(r.id as f64); v.extend(r.marks.alive().map(|k| k as f64)); v }`,
      js: [...flatPts(r.pts), r.id, ...[...r.marks]],
      ty: 'arr',
    });
    const c: N.Boxed = { min: { x: 0, y: 0 }, max: { x: 1, y: 1 }, n: 0 };
    N.widen(c, 0.25);
    N.raiseBox(c);
    cases.push({ rs: `{ let mut c = Boxed { min: ${pt({ x: 0, y: 0 })}, max: ${pt({ x: 1, y: 1 })}, n: 0 }; widen(&mut c, 0.25); raiseBox(&mut c); vec![c.min.x, c.min.y, c.max.x, c.max.y, c.n as f64] }`, js: [c.min.x, c.min.y, c.max.x, c.max.y, c.n], ty: 'arr' });
  }
  {
    const mapRs = (es: [number, number][], typ: string, callCode: string) =>
      `{ let mut m = TsnMap::<${typ}>::new(); ${es.map(([k, v]) => `m.set(${typ.startsWith('i32') ? `${k}_i32` : rsF64(k)}, ${typ.endsWith('i32') ? `${v}_i32` : rsF64(v)});`).join(' ')} ${callCode}; m.alive().flat_map(|e| [e.0 as f64, e.1 as f64]).collect::<Vec<f64>>() }`;
    const flat = (m: Map<number, number>) => [...m].flat();
    for (const x of [1, 2, NaN]) {
      const es: [number, number][] = [[1, 5], [NaN, 1]];
      const m = new Map(es);
      N.count(m, x);
      cases.push({ rs: mapRs(es, 'f64, i32', `count(&mut m, ${rsF64(x)})`), js: flat(m), ty: 'arr' });
    }
    for (const k of [1, 3, 9]) {
      const es: [number, number][] = [[1, 0.5], [3, -1], [4, 2]];
      const m = new Map(es);
      N.atEnd(m, k);
      cases.push({ rs: mapRs(es, 'i32, f64', `atEnd(&mut m, ${k})`), js: flat(m), ty: 'arr' });
      const v = new Map(es);
      N.empty(v);
      cases.push({ rs: mapRs(es, 'i32, f64', 'empty(&mut m)'), js: flat(v), ty: 'arr' });
      const s = new Set([1, 3, 4]);
      N.rotate(s, k);
      cases.push({ rs: `{ let mut s = TsnSet::<i32>::new(); s.add(1); s.add(3); s.add(4); rotate(&mut s, ${k}); s.alive().map(|k| k as f64).collect::<Vec<f64>>() }`, js: [...s], ty: 'arr' });
    }
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const P = 'type P = { x: f64; y: f64 };\ntype R = { ps: P[]; q: P };\n';
const O = 'type O = { n?: f64; q?: P; xs: (f64 | undefined)[] };\n';
const rejections: [string, string, string][] = [
  // A parameter's objects are not replaced, removed or reordered: the bridge writes back position by position.
  ['TSN046', `${P}export function f(ps: P[]): void { ps[0] = { x: 0, y: 0 }; }`, 'ps[0] ='],
  ['TSN046', `${P}export function f(ps: P[]): void { ps.pop(); }`, 'ps.pop'],
  ['TSN046', `${P}export function f(ps: P[]): void { ps.shift(); }`, 'ps.shift'],
  ['TSN046', `${P}export function f(ps: P[]): void { ps.reverse(); }`, 'ps.reverse'],
  ['TSN046', `${P}export function f(ps: P[]): void { ps.sort((a, b) => a.x - b.x); }`, 'ps.sort'],
  ['TSN046', `${P}export function f(ps: P[]): void { ps.unshift({ x: 0, y: 0 }); }`, 'ps.unshift'],
  ['TSN046', `${P}export function f(ps: P[]): void { ps.splice(0, 1); }`, 'ps.splice'],
  ['TSN046', `${P}export function f(ps: P[]): void { ps.length = 0; }`, 'ps.length ='],
  ['TSN046', `${P}export function f(r: R): void { r.q = { x: 0, y: 0 }; }`, 'r.q ='],
  ['TSN046', `${P}export function f(r: R): void { r.ps = []; }`, 'r.ps ='],
  ['TSN046', `${P}export function f(m: f64[][]): void { m[0] = [1]; }`, 'm[0] ='],
  ['TSN046', `${P}export function f(m: Map<i32, P>): void { m.set(1, { x: 0, y: 0 }); }`, 'm.set'],
  ['TSN046', `${P}function g(r: R): void { r.ps.pop(); }\nexport function f(r: R): void { g(r); }`, 'r.ps.pop'],
  // An element being iterated stays read-only, also when passed to a function that changes it.
  ['TSN046', `${P}function g(p: P): void { p.x = 1; }\nexport function f(ps: P[]): void { for (const p of ps) g(p); }`, 'p); }'],
  ['TSN046', `${P}function g(p: P): void { p.x = 1; }\nexport function f(ps: P[]): void { ps.forEach(g); }`, 'g); }'],
  // The same object passed to a parameter that is changed and to another one.
  ['TSN016', `${P}function g(a: f64[], b: f64[]): void { a.push(b[0] ?? 0); }\nexport function f(a: f64[]): void { g(a, a); }`, 'a); }'],
  ['TSN016', `${P}function g(r: R, ps: P[]): void { r.ps.push({ x: ps[0].x, y: 0 }); }\nexport function f(r: R): void { g(r, r.ps); }`, 'r.ps); }'],
  ['TSN016', `${P}function g(a: P, b: P): void { a.x = b.x; }\nexport function f(ps: P[]): void { g(ps[0], ps[1]); }`, 'ps[1]); }'],
  // A parameter that is changed is not reassigned (in JS the name would move to another object).
  ['TSN015', `${P}export function f(p: P): void { p.x = 1; p = { x: 0, y: 0 }; }`, 'p = {'],
  // async: JS keeps running while the function runs on another thread.
  ['TSN010', 'export async function f(xs: f64[]): Promise<void> { xs.push(1); }', 'xs: f64[]'],
  ['TSN010', 'async function g(xs: f64[]): Promise<void> { xs.push(1); }\nexport async function f(): Promise<void> { const a: f64[] = []; const b: f64[] = []; await Promise.all([g(a), g(b)]); }', 'a), g(b)'],
  // undefined/null: an optional parameter (`x?: T`, `T | null`) or one with a default value is not written back, so
  // it cannot be changed (not through `!`, nor narrowed, nor passed to a function that changes it).
  ['TSN099', `${P}export function f(xs?: f64[]): void { xs!.push(1); }`, 'xs!.push'],
  ['TSN099', `${P}export function f(xs?: f64[]): void { if (xs !== undefined) xs.push(1); }`, 'xs.push'],
  ['TSN099', `${P}export function f(xs: f64[] | null): void { if (xs !== null) xs.length = 0; }`, 'xs.length'],
  ['TSN099', `${P}export function f(xs: f64[] = []): void { xs.push(1); }`, 'xs.push'],
  ['TSN099', `${P}export function f(r: R = { ps: [], q: { x: 0, y: 0 } }): void { r.q.x = 1; }`, 'r.q.x = 1'],
  ['TSN099', `${P}function g(xs: f64[]): void { xs.push(1); }\nexport function f(xs: f64[] = []): void { g(xs); }`, 'xs); }'],
  // An object inside an optional cannot be changed either; removing it (= undefined) is replacing it (TSN046).
  ['TSN099', `${P}${O}export function f(o: O): void { o.q!.x = 1; }`, 'o.q!.x'],
  ['TSN046', `${P}${O}export function f(o: O): void { o.q = undefined; }`, 'o.q = undefined'],
  // pop/shift give T | undefined, but on a parameter with objects inside they are still TSN046.
  ['TSN046', `${P}export function f(ps: (P | undefined)[]): void { ps.pop(); }`, 'ps.pop'],
  ['TSN046', `${P}export function f(ps: (P | undefined)[]): void { ps[0] = undefined; }`, 'ps[0] ='],
  // A read-only optional counts for aliasing.
  ['TSN016', `${P}function g(a: f64[], b?: f64[]): void { a.push(1); }\nexport function f(a: f64[]): void { g(a, a); }`, 'a); }'],
  ['TSN016', `${P}function g(a: P, b: P | null): void { a.x = 1; }\nexport function f(ps: P[]): void { g(ps[0], ps[0]); }`, 'ps[0]); }'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.slice(body.startsWith(P) ? P.length : 0).replace(/\n/g, ' ').slice(0, 90)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}

test('what is allowed with objects: changing them in place, adding new ones, deleting Map entries', () => {
  const ok = [
    `${P}export function f(ps: P[]): void { ps[0].x = 1; ps.push({ x: 0, y: 0 }); }`,
    `${P}export function f(r: R): void { r.q.x += 1; r.ps.push({ x: r.q.x, y: 0 }); }`,
    `${P}export function f(m: Map<i32, P>): void { m.delete(1); m.clear(); }`,
    `${P}export function f(m: f64[][]): void { m[0].push(1); m[0].length = 0; m.push([]); }`,
    // Optionals inside a parameter that changes: scalars that appear or disappear, a new object if it was missing.
    `${P}${O}export function f(o: O): void { o.n = 3; o.n = undefined; o.q ??= { x: 1, y: 2 }; o.xs.push(undefined); o.xs[0] = 2; }`,
    `${P}export function f(xs: f64[]): f64 { return xs.pop() ?? -1; }`,
    `${P}export function f(m: Map<i32, f64 | null>): void { m.set(1, null); m.delete(2); }`,
    `${P}export function f(ps: (P | undefined)[]): void { ps.push(undefined); ps.push({ x: 1, y: 1 }); }`,
  ];
  for (const s of ok) assert.deepEqual(emit(s).diagnostics, [], s);
});
