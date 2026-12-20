// Ninth batch on the device (MODE=ninth, and inside MODE=checks): imports between *.xtr.ts files, spread, rest, enums,
// the RangeError of the spread limit, ES2024–ES2025, the guards of the index prover, x[i]! on collection fields
// (the RefCell fix) and the #[inline(always)] helpers. Each case runs the native code (checks/q9*.xtr.ts) and the JS copy
// (checks/js/q9*.ts) in the same app; the comparison tools are those of run.ts (passed in `h`).
import * as spN from './q9spread.xtr';
import * as spJ from './js/q9spread';
import * as enN from './q9enums.xtr';
import * as enJ from './js/q9enums';
import * as euN from './q9enumsuses.xtr';
import * as euJ from './js/q9enumsuses';
import * as fmN from './q9shapes.xtr';
import * as fmJ from './js/q9shapes';
import * as brN from './q9barrel.xtr';
import * as brJ from './js/q9barrel';
import * as usN from './q9uses.xtr';
import * as usJ from './js/q9uses';
import * as esN from './q9es2025.xtr';
import * as esJ from './js/q9es2025';
import * as daN from './q9data.xtr';
import * as daJ from './js/q9data';
import * as igN from './q9indices.xtr';
import * as igJ from './js/q9indices';
import * as guN from './q9guard.xtr';
import * as guJ from './js/q9guard';

type Any = any;
export type Tools = {
  desc: (v: Any) => string;
  testCase: (a: string, name: string, fN: () => Any, fJ: () => Any) => void;
  equal: (a: string, testCase: string, native: string, js: string) => void;
  nativeOnly: (a: string, testCase: string, native: string, js: string, wait: (n: string) => boolean) => void;
  cost: (a: string, name: string, n: number, fN: () => unknown, fJ: () => unknown) => void;
  log: (...xs: unknown[]) => void;
  /** A known difference pending a fix: PENDING while it remains, equal once it is gone. */
  pending: (a: string, name: string, fN: () => Any, fJ: () => Any) => void;
};

export const MODULES9: [string, Any][] = [['q9spread', spN], ['q9enums', enN], ['q9enumsuses', euN], ['q9shapes', fmN], ['q9barrel', brN], ['q9uses', usN], ['q9es2025', esN], ['q9data', daN], ['q9indices', igN], ['q9guard', guN]];

const R = (f: () => Any): Any => {
  try {
    return { ok: f() };
  } catch (e) {
    return { err: e };
  }
};
const RA = async (f: () => Promise<Any>): Promise<Any> => {
  try {
    return { ok: await f() };
  } catch (e) {
    return { err: e };
  }
};

/** A Q9OutOfRange error: which module class (native or JS) its prototype belongs to, and its fields. */
function describeOutside(h: Tools, r: Any, mod: Any): string {
  if (!('err' in r)) return 'ok ' + h.desc(r.ok);
  const e = r.err;
  if (!(e instanceof Error)) return 'not an Error ' + h.desc(e);
  const ownField = Object.getPrototypeOf(e) === mod.Q9OutOfRange.prototype ? 'own' : `other(${Object.getPrototypeOf(e)?.constructor?.name})`;
  const own = Object.keys(e).sort().map((k) => `${k}=${h.desc((e as Any)[k])}`).join(',');
  return `throws proto=${ownField} instanceof=${e instanceof mod.Q9OutOfRange} name=${h.desc(e.name)} message=${h.desc(e.message)} own={${own}} stack=${typeof e.stack}`;
}
const dR = (h: Tools, r: Any) => ('err' in r ? 'throws ' + h.desc(r.err) : h.desc(r.ok));

// ---- Imports between files ----
function imports(h: Tools) {
  const A = 'imports9';
  const rs = Float64Array.of(0.5, 1, 2.25, -0);
  const cases: [string, (u: Any, f: Any, b: Any) => Any][] = [
    ['imTotal (import * as, and a barrel)', (u) => u.imTotal(rs)],
    ['imPerimeters (renamed, type-only, export *)', (u) => [u.imPerimeters(3, 4), u.imPerimeters(-0, 0.5)]],
    ['imScale (union from another file, there and back)', (u) => [u.imScale({ kind: 'circle', r: 2 }, 3), u.imScale({ kind: 'rect', w: 2, h: 5 }, -1)]],
    ['imCount (class from another file inside)', (u) => u.imCount(Float64Array.of(1, 2, 3.5))],
    ['imSafe (error from another file, caught)', (u) => [u.imSafe(4), u.imSafe(-2.5), u.imSafe(-0)]],
    ['barrel: imLocal, Q9_SCALE, imArea', (_u, _f, b) => [b.imLocal(1.5), b.Q9_SCALE, b.imArea({ kind: 'rect', w: 2, h: 3 }), b.imMeasure({ kind: 'circle', r: 1 }, 'perimeter'), b.imSumPair({ a: 1, b: 2 })]],
    ['shapes: imMeasurement, imCheck', (_u, f) => [f.imMeasurement({ kind: 'circle', r: 1 }, 'area'), f.imCheck(3), f.Q9_SCALE]],
    ['barrel re-exports the same function as shapes', (_u, f, b) => [b.imArea === f.imArea, b.imMeasure === f.imMeasurement, typeof b.imSumPair]],
    ['imHashOther = imHashLocal', (u) => [u.imHashOther(Int32Array.of(1, -7, 2147483647), 3), u.imHashLocal(Int32Array.of(1, -7, 2147483647), 3)]],
    ['imAreasOther = imAreasLocal', (u) => [u.imAreasOther(Float64Array.of(1, 2.5), 2), u.imAreasLocal(Float64Array.of(1, 2.5), 2)]],
  ];
  for (const [n, f] of cases) h.testCase(A, n, () => f(usN, fmN, brN), () => f(usJ, fmJ, brJ));
  // An instance of another file's class as a parameter: each side with its own class.
  h.testCase(A, 'imUsesCounter (instance from q9shapes)', () => { const c = new fmN.Q9Counter(); c.sum(2); return [usN.imUsesCounter(c, 3), c.total, c.steps]; }, () => { const c = new fmJ.Q9Counter(); c.sum(2); return [usJ.imUsesCounter(c, 3), c.total, c.steps]; });
  // Errors from another file that cross into JavaScript.
  for (const x of [0.5, 7, -0]) {
    h.equal(A, `imThrowsFromOther(${x})`, describeOutside(h, R(() => usN.imThrowsFromOther(x)), fmN), describeOutside(h, R(() => usJ.imThrowsFromOther(x)), fmJ));
    h.equal(A, `imCheck(${-x - 1})`, describeOutside(h, R(() => fmN.imCheck(-x - 1)), fmN), describeOutside(h, R(() => fmJ.imCheck(-x - 1)), fmJ));
  }
}

async function importsAsync(h: Tools) {
  const A = 'imports9';
  for (const x of [0.5, 3]) h.equal(A, `imThrowsFromOtherAsync(${x})`, describeOutside(h, await RA(() => usN.imThrowsFromOtherAsync(x)), fmN), describeOutside(h, await RA(() => usJ.imThrowsFromOtherAsync(x)), fmJ));
}

// ---- Spread and rest ----
function spread(h: Tools) {
  const A = 'spread9';
  const p = { x: 1.5, y: -0, n: 'ñ😀' };
  const cases: [string, (m: Any) => Any][] = [
    ['spMove', (m) => { const q = { ...p }; const r = m.spMove(q, 2); return [r, q, r === q]; }],
    ['spMix', (m) => m.spMix({ x: 1, y: 2 }, { x: 3, y: 4 })],
    ['spWithId', (m) => m.spWithId(p, 7)],
    ['spOrder', (m) => { const v = { x: 1, y: 2 }; return [m.spOrder(v), v]; }],
    ['spAdd', (m) => { const r = { id: 1, pts: [3, 4] }; return [m.spAdd(r, 9), r]; }],
    ['spAdd (note)', (m) => m.spAdd({ id: 1, pts: [3], note: 2 }, 9)],
    ['spAgain', (m) => m.spAgain(2.5)],
    ['spPart', (m) => m.spPart({ min: { x: 1, y: 2 }, max: { x: 3, y: 4 } })],
    ['spNewBox', (m) => { const c = { min: { x: 1, y: 2 }, max: { x: 3, y: 4 } }; const r = m.spNewBox(c, 0.5); return [r, c, r.max === c.max]; }],
    ['spConstant', (m) => m.spConstant({ kind: 'k', v: 4 })],
    ['spWide', (m) => m.spWide({ a: -3, b: 0.25 })],
    ['spText', (m) => m.spText(p)],
    ['spVariant', (m) => [m.spVariant({ kind: 'a', v: 1 }), m.spVariant({ kind: 'b', w: 5 })]],
    ['spArrays', (m) => m.spArrays([1, -0, NaN], Float64Array.of(2, -0), new Map([[5, 6], [-0, 7]]), new Set([8, -0, 9]))],
    ['spArrays (empty)', (m) => m.spArrays([], new Float64Array(0), new Map(), new Set())],
    ['spStrings', (m) => [m.spStrings('añ😀\uD800b'), m.spStrings('')]],
    ['spRest', (m) => m.spRest([7, 8], Float64Array.of(9, 0.5))],
    ['spRest (empty)', (m) => m.spRest([-0], new Float64Array(0))],
    ['spArgOrder', (m) => m.spArgOrder()],
    ['spTexts', (m) => [m.spTexts('añ😀'), m.spTexts('')]],
    ['spExported (looseArgs)', (m) => [m.spExported(1), m.spExported(1, 2), m.spExported(1, 2, 3, -0)]],
    ['spExported (spread from JS)', (m) => { const xs = Array.from({ length: 1000 }, (_, i) => i * 0.5); return [m.spExported(2, ...xs), m.spExported(...[3, 4, 5])]; }],
    ['spExported (name, length)', (m) => [m.spExported.name, m.spExported.length, m.spRestStrings.length, m.spRestAsync.length]],
    ['spRestStrings', (m) => [m.spRestStrings(), m.spRestStrings('a'), m.spRestStrings('x', 'ñ', '😀', '\uDC00')]],
    ['spMaxima', (m) => m.spMaxima([1, 5, -2], Int32Array.of(3, -1), new Set([0.5]))],
    ['spMaxima (NaN, -0)', (m) => m.spMaxima([NaN, -0, 0], new Int32Array(0), new Set([-0]))],
    ['spSigns', (m) => [m.spSigns([-0, 0]), m.spSigns([0, -0]), m.spSigns([-0])]],
    ['spPoints', (m) => [m.spPoints('añ😀'), m.spPoints('\uD800')]],
    ['spPush', (m) => m.spPush([1, 2], Float64Array.of(-0, 3))],
  ];
  for (const [n, f] of cases) h.testCase(A, n, () => f(spN), () => f(spJ));
  h.testCase(A, 'spVariantOutside (keys in the order of the type)', () => [spN.spVariantOutside({ kind: 'a', v: 1 }), spN.spVariantOutside({ kind: 'b', w: 5 })], () => [spJ.spVariantOutside({ kind: 'a', v: 1 }), spJ.spVariantOutside({ kind: 'b', w: 5 })]);
  // A record that comes from JavaScript with extra keys or in another order (found in this batch): the compiler no longer
  // accepts spreading a value that may come from JS (TSN047); the functions build it field by field and give the same.
  h.testCase(A, 'spMove (extra key in the input)', () => spN.spMove({ n: 'a', y: 2, x: 1, z: 9 } as Any, -0), () => spJ.spMove({ n: 'a', y: 2, x: 1, z: 9 } as Any, -0));
  h.testCase(A, 'spVariantOutside (entry {w, kind})', () => spN.spVariantOutside({ w: 5, kind: 'b' }), () => spJ.spVariantOutside({ w: 5, kind: 'b' }));
  // A wrong type in an exported rest argument: the native code throws an Error with the path; the JS carries on.
  h.nativeOnly(A, 'spExported(1, "x") (wrong type in the rest)', dR(h, R(() => (spN.spExported as Any)(1, 'x'))), dR(h, R(() => (spJ.spExported as Any)(1, 'x'))), (s) => s.startsWith('throws Error(') && s.includes('xs[0]'));
}

async function spreadAsync(h: Tools) {
  const A = 'spread9';
  h.equal(A, 'spRestAsync', h.desc(await Promise.all([spN.spRestAsync(1), spN.spRestAsync(1, 2, 3.5), spN.spRestAsync(-0, -0)])), h.desc(await Promise.all([spJ.spRestAsync(1), spJ.spRestAsync(1, 2, 3.5), spJ.spRestAsync(-0, -0)])));
}

// ---- The spread limit (option B: the native RangeError where Hermes always throws) ----
const MAXIMUM = (i: number) => (i <= 2 ? 130991 : i === 8 ? 130994 : 131003);
function limit(h: Tools) {
  const A = 'limit9';
  const fixedOnes = (i: number) => (i === 1 ? 3 : i === 2 ? 2 : 0);
  for (let i = 0; i <= 8; i++) {
    const max = MAXIMUM(i) - fixedOnes(i);
    // Far from the limit: both sides the same (0 below; RangeError above).
    for (const n of [0, 1000, 100_000, 200_000, 1_000_000]) h.testCase(A, `spLimit(${i}, ${n})`, () => spN.spLimit(i, n), () => spJ.spLimit(i, n));
    // Just above Hermes's maximum: the native code throws (1 or 2); the JS throws too, maybe with the other message.
    for (const n of [max + 1, max + 14]) {
      const nat = h.desc(spN.spLimit(i, n));
      const js = h.desc(spJ.spLimit(i, n));
      if (nat === js) h.equal(A, `spLimit(${i}, ${n})`, nat, js);
      else h.nativeOnly(A, `spLimit(${i}, ${n}) (message)`, nat, js, (s) => s === '1' || s === '2');
    }
    // Right at the maximum: the native code works; Hermes with the app's stack may already throw (the documented band).
    const nat = h.desc(spN.spLimit(i, max));
    const js = h.desc(spJ.spLimit(i, max));
    if (nat === js) h.equal(A, `spLimit(${i}, ${max}) (at the limit)`, nat, js);
    else h.nativeOnly(A, `spLimit(${i}, ${max}) (at the limit, band)`, nat, js, (s) => s === '0');
  }
  h.testCase(A, 'spLimitThrows(200000) (uncaught RangeError)', () => spN.spLimitThrows(200_000), () => spJ.spLimitThrows(200_000));
  h.testCase(A, 'spLimitThrows(5)', () => spN.spLimitThrows(5), () => spJ.spLimitThrows(5));
  // Where Hermes throws in the app (shape 0): binary search for the largest n that works in JS.
  let lo = 100_000;
  let hi = 140_000;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (spJ.spLimit(0, m) === 0) lo = m;
    else hi = m;
  }
  let loN = 100_000;
  let hiN = 140_000;
  while (hiN - loN > 1) {
    const m = (loN + hiN) >> 1;
    if (spN.spLimit(0, m) === 0) loN = m;
    else hiN = m;
  }
  h.log('LIMIT9', JSON.stringify({ jsMaxSpread: lo, nativeMaxSpread: loN }));
}

// ---- Enums ----
function enums(h: Tools) {
  const A = 'enums9';
  const cases: [string, (m: Any, u: Any, b: Any) => Any][] = [
    ['module objects (Q9Dir, Q9Color, Q9Frac, Q9Dup)', (m) => [m.Q9Dir, m.Q9Color, m.Q9Frac, m.Q9Dup]],
    ['enStep', (m) => [0, 1, 10, 11, 99, -0, NaN].map((d) => m.enStep(d))],
    ['enSum', (m) => m.enSum()],
    ['enBits', (m) => [0, 1, 3, -1, 2147483647].map((x) => m.enBits(x))],
    ['enName', (m) => [0, 1, 10, 11, 5, -0, 1.5].map((d) => m.enName(d))],
    ['enText', (m) => [0, 11, 5, NaN, -0].map((d) => m.enText(d))],
    ['enInverses', (m) => m.enInverses()],
    ['enColor', (m) => ['red', 'green', 'blue'].map((c) => m.enColor(c))],
    ['inCell', (m) => [m.inCell(0, 'red'), m.inCell(1, 'green'), m.inCell(10, 'blue')]],
    ['enFromCell', (m) => m.enFromCell({ dir: 11, color: 'blue', k: 3 })],
    ['enString', (m) => m.enString('green')],
    ['enMov', (m) => [m.enMov(0, 2), m.enMov(1, 2)]],
    ['enFracs', (m) => m.enFracs()],
    ['enList', (m) => [m.enList([0, 1, 10, 11]), m.enList([])]],
    ['enReturns', (m) => [m.enReturns(1), m.enReturns(0)]],
    ['enColors', (m) => m.enColors(5)],
    ['enMap', (m) => m.enMap([0, 1, 11, 0])],
    ['uses: euSum (another file, import * as, barrel)', (_m, u) => u.euSum()],
    ['uses: euColor', (_m, u) => ['red', 'green', 'blue'].map((c) => u.euColor(c))],
    ['uses: euName', (_m, u) => [0, 1, 10, 11, 4].map((d) => u.euName(d))],
    ['uses: euCell', (_m, u) => [u.euCell(0), u.euCell(11)]],
    ['barrel: Q9Direction and Q9Tone are the enums of q9enums', (m, _u, b) => [b.Q9Direction === m.Q9Dir, b.Q9Tone === m.Q9Color, b.Q9Direction]],
    ['enum as an argument from JS (module members)', (m) => [m.enStep(m.Q9Dir.Left), m.enColor(m.Q9Color.Blue), m.enName(m.Q9Dir.Right)]],
  ];
  for (const [n, f] of cases) h.testCase(A, n, () => f(enN, euN, brN), () => f(enJ, euJ, brJ));
  // A string that is not a member of a string enum: the native code throws an Error with the parameter; the JS carries on.
  for (const [n, fN, fJ] of [
    ['enColor("purple")', () => enN.enColor('purple' as Any), () => enJ.enColor('purple' as Any)],
    ['euColor("Red")', () => euN.euColor('Red' as Any), () => euJ.euColor('Red' as Any)],
    ['enFromCell(color "x")', () => enN.enFromCell({ dir: 0, color: 'x' as Any, k: 1 }), () => enJ.enFromCell({ dir: 0, color: 'x' as Any, k: 1 })],
  ] as [string, () => Any, () => Any][]) h.nativeOnly(A, n, dR(h, R(fN)), dR(h, R(fJ)), (s) => s.startsWith('throws Error('));
}

// ---- ES2024–ES2025 ----
function es2025(h: Tools) {
  const A = 'es2025';
  const evens: [number[], number[]][] = [
    [[1, 2, 3], [2, 3, 4]],
    [[1, 2, 3, 4, 5], [5, 1]],
    [[], [1]],
    [[NaN, -0, 1], [0, NaN]],
    [[-0, 0, -0], [-0]],
    [[3, 1, 2], [3, 1, 2]],
    [[1e300, -Infinity], [Infinity, 1e300]],
  ];
  for (const [a, b] of evens) {
    h.testCase(A, `esOperations(${h.desc(a)}, ${h.desc(b)})`, () => esN.esOperations(a, b), () => esJ.esOperations(a, b));
    h.testCase(A, `esNegativeZero(${h.desc(a)}, ${h.desc(b)})`, () => esN.esNegativeZero(a, b), () => esJ.esNegativeZero(a, b));
    h.testCase(A, `isUnion(${h.desc(a)}, ${h.desc(b)})`, () => esN.isUnion(a, b), () => esJ.isUnion(a, b));
    h.testCase(A, `esSetsBoundary(${h.desc(a)}, ${h.desc(b)})`, () => esN.esSetsBoundary(new Set(a), new Set(b)), () => esJ.esSetsBoundary(new Set(a), new Set(b)));
  }
  for (const n of [0, 1, 5, 11, 30]) h.testCase(A, `esChained(${n})`, () => esN.esChained(n), () => esJ.esChained(n));
  for (const [a, b] of [['a,b,c', 'b,c,d'], ['', ''], ['x,ñ,😀,\uD800', '\uD800,y'], ['a,a,b', 'a']]) h.testCase(A, `esStrings(${h.desc(a)}, ${h.desc(b)})`, () => esN.esStrings(a, b), () => esJ.esStrings(a, b));
  for (const xs of [[], [1, 2, 3, 4, 5], [-0, 0, NaN, NaN, -1.5, 2.5, 3], [0.5, -0.5, 7]]) {
    h.testCase(A, `esGroups(${h.desc(xs)})`, () => esN.esGroups(xs), () => esJ.esGroups(xs));
    h.testCase(A, `esGroupsMap(${h.desc(xs)})`, () => esN.esGroupsMap(xs), () => esJ.esGroupsMap(xs));
  }
  for (const n of [0, 1, 7, 20]) h.testCase(A, `esGroupsTyped(${n})`, () => esN.esGroupsTyped(n), () => esJ.esGroupsTyped(n));
  for (const s of ['', 'abc', '\uD800', '\uDC00', 'a\uD800b\uDC00c', '😀', '\uDC00\uD800', 'x\uD83D', '\uDE00y']) h.testCase(A, `esWellFormed(${h.desc(s)})`, () => esN.esWellFormed(s), () => esJ.esWellFormed(s));
  for (const xs of [[-0], [0, -0], [-0, 0], [1, -0, NaN, -0], []]) {
    h.testCase(A, `esFromArray(${h.desc(xs)})`, () => esN.esFromArray(xs), () => esJ.esFromArray(xs));
    h.testCase(A, `esWithAdd(${h.desc(xs)})`, () => esN.esWithAdd(xs), () => esJ.esWithAdd(xs));
    h.testCase(A, `esCopy(${h.desc(xs)})`, () => esN.esCopy(new Set(xs)), () => esJ.esCopy(new Set(xs)));
    h.testCase(A, `esInBox(${h.desc(xs)})`, () => esN.esInBox(xs), () => esJ.esInBox(xs));
    h.testCase(A, `isMap(${h.desc(xs)})`, () => esN.isMap(xs), () => esJ.isMap(xs));
  }
  h.testCase(A, 'esPredicates', () => [esN.esPredicates(new Set(['a', 'b']), new Set(['a', 'b', 'c'])), esN.esPredicates(new Set(), new Set()), esN.esPredicates(new Set(['\uD800']), new Set(['x']))], () => [esJ.esPredicates(new Set(['a', 'b']), new Set(['a', 'b', 'c'])), esJ.esPredicates(new Set(), new Set()), esJ.esPredicates(new Set(['\uD800']), new Set(['x']))]);
  h.testCase(A, 'esGroupsBoundary', () => esN.esGroupsBoundary(['a', 'bb', 'ccc', '', 'ñ', '😀']), () => esJ.esGroupsBoundary(['a', 'bb', 'ccc', '', 'ñ', '😀']));
  for (const n of [0, 10, 43]) h.testCase(A, `esSets(${n}) (Sets from another file)`, () => esN.esSets(n), () => esJ.esSets(n));
  h.testCase(A, 'esGroupsOther', () => esN.esGroupsOther(), () => esJ.esGroupsOther());
  h.testCase(A, 'q9data direct', () => [daN.esMultiples(3, 10), daN.esWords()], () => [daJ.esMultiples(3, 10), daJ.esWords()]);
}

async function es2025Async(h: Tools) {
  const A = 'es2025';
  for (const xs of [[-0], [0, -0, NaN], []]) h.equal(A, `esFromArrayAsync(${h.desc(xs)})`, h.desc(await esN.esFromArrayAsync(xs)), h.desc(await esJ.esFromArrayAsync(xs)));
}

// ---- Guards of the index prover ----
const ASSERT_MSG = 'non-null assertion failed';
function indices(h: Tools) {
  const A = 'indices9';
  const F = (xs: number[]) => Float64Array.from(xs);
  const col = (n: number, k = 1) => Array.from({ length: n }, (_, i) => (i + 1) * k + 0.25 * i * i);
  const c = (name: string, f: (m: Any) => Any, tested: boolean) => {
    const nat = dR(h, R(() => f(igN)));
    const js = dR(h, R(() => f(igJ)));
    // Unproven, out of range: JS reads undefined (NaN in the text); the native code throws the TypeError of `!`.
    if (nat !== js && !tested && js.includes('NaN')) h.nativeOnly(A, name, nat, js, (s) => (s.startsWith('throws TypeError(') || s.includes('TypeError')) && s.includes(ASSERT_MSG));
    else h.equal(A, name, nat, js);
  };
  for (const n of [0, 1, 2, 3, 6]) {
    const x = col(n);
    c(`pTail(${n})`, (m) => m.igpTail(F(x)), true);
    c(`pTailNoBar(${n})`, (m) => m.igpTailNoBar(F(x)), true);
    c(`pList(${n})`, (m) => m.igpList(x.slice()), true);
    c(`nLessEqualLength(${n})`, (m) => m.ignLessEqualLength(F(x)), false);
    c(`pLessEqualMinusOne(${n})`, (m) => m.igpLessEqualMinusOne(F(x)), true);
    c(`nLessEqualMinusOnePlusOne(${n})`, (m) => m.ignLessEqualMinusOnePlusOne(F(x)), false);
    for (const k of [0, 1, n, n + 1]) c(`nBoundLessEqual(${n}, ${k})`, (m) => m.ignBoundLessEqual(F(x), k), false);
    for (const k of [-1, 0, 1, 2, 9]) c(`pMinusK(${n}, ${k})`, (m) => m.igpMinusK(F(x), k), true);
    c(`nPlusOne(${n})`, (m) => m.ignPlusOne(F(x)), false);
    for (const k of [-2, -1, 0, 1]) c(`nMinusKFree(${n}, ${k})`, (m) => m.ignMinusKFree(F(x), k), false);
    for (const e of [-1, 0, 1]) c(`nMReassigned(${n}, ${e})`, (m) => m.ignMReassigned(F(x), e), false);
    c(`nShortenedList(${n})`, (m) => m.ignListShortened(x.slice()), false);
    c(`nBaseReassigned(${n})`, (m) => m.ignBaseReassigned(F(x), F(col(1))), false);
    for (const d of [0, 1, 2, 3, 5, 7]) {
      const dx = col(d, 3);
      const dy = col(d, -2);
      const t = `${n},${d}`;
      c(`pGuardThrow(${t})`, (m) => m.igpGuardThrow(F(x), F(dx)), true);
      c(`pGuardReturn(${t})`, (m) => m.igpGuardReturn(F(x), F(dx), F(dy)), true);
      c(`pGuardReturn(${t}, short dy)`, (m) => m.igpGuardReturn(F(x), F(dx), F(col(Math.max(0, d - 2)))), true);
      for (const b of [true, false]) c(`pOuterBlock(${t}, ${b})`, (m) => m.igpOuterBlock(F(x), F(dx), b), true);
      c(`pSnapStops(${t})`, (m) => m.igpSnapStops(F(x), F(x), F(dx), F(dy), F(dx), 1.5, -0.5), true);
      c(`pSnapStops(${t}, short ys)`, (m) => m.igpSnapStops(F(x), F(col(Math.max(0, n - 2))), F(dx), F(dy), F(dx), 1.5, -0.5), true);
      c(`nShortenedAfterGuard(${t})`, (m) => m.ignShortenedAfterGuard(F(x), dx.slice()), false);
      for (const b of [true, false]) {
        c(`nReassignedAfterGuard(${t}, ${b})`, (m) => m.ignReassignedAfterGuard(F(x), F(dx), b), false);
        c(`nOtherBranch(${t}, ${b})`, (m) => m.ignOtherBranch(F(x), F(dx), b), false);
        c(`nWithAnd(${t}, ${b})`, (m) => m.ignWithAnd(F(x), F(dx), b), false);
      }
      c(`nReversed(${t})`, (m) => m.ignReversed(F(x), F(dx)), false);
      c(`nEqualThrows(${t})`, (m) => m.ignEqualThrows(F(x), F(dx)), false);
      c(`nNeverLeaves(${t})`, (m) => m.ignNoExit(F(x), F(dx)), false);
      c(`nGuardAfter(${t})`, (m) => m.ignGuardAfter(F(x), F(dx)), false);
      c(`nEqualsGrows(${t})`, (m) => m.ignEqualGrows(x.slice(), dx.slice()), false);
      c(`nEqualsGrows(${t}, x x)`, (m) => m.ignEqualGrows(x.slice(), x.slice()), false);
      c(`nBoundedGrows(${t})`, (m) => m.ignBoundedGrows(x.slice(), F(dx)), false);
      c(`pBoundedLength(${t})`, (m) => m.igpBoundedLength(x.slice(), F(dx)), true);
      for (const mm of [-1, 0, 2, 4]) for (const e of [0, 3]) c(`nMChangesAfterGuard(${t}, ${mm}, ${e})`, (m) => m.ignMChangesAfterGuard(F(dx), mm, e), false);
      for (const mm of [0, 2, 9]) {
        const cc = col(mm === 9 ? d : mm);
        c(`pParam(${t}, ${mm})`, (m) => m.igpParam(F(dx), cc, mm), true);
      }
      for (const mm of [NaN, -1, 0, 1.5, 2, 4.5, Infinity]) {
        c(`nBoundNaN(${t}, ${mm})`, (m) => m.ignBoundNaN(F(dx), mm), false);
        c(`pNonIntegerBound(${t}, ${mm})`, (m) => m.igpNonIntegerBound(F(dx), mm), true);
      }
    }
    for (const d of [n, n + 1, Math.max(0, n - 1)]) {
      const [a, b, cc] = [col(d), col(n, 2), col(n, -1)];
      c(`pHaversine(${n},${d})`, (m) => { const o = new Float64Array(n); return [m.igpHaversine(F(a), F(b), F(cc), o), o]; }, true);
      c(`pHaversine(${n},${d}) b a`, (m) => { const o = new Float64Array(n); return [m.igpHaversine(F(b), F(a), F(cc), o), o]; }, true);
    }
  }
}

// ---- x[i]! on collection fields (RefCell) and #[inline(always)] helpers ----
function guard(h: Tools) {
  const A = 'guard9';
  // `x!` without a value: the native code throws XTR's TypeError (catchable); JavaScript carries on with undefined (NaN, or an index
  // `undefined | 0` that reads another element) or throws another TypeError later (`a[i]![0] = (a[i]![0] + 1) | 0`: Hermes throws when
  // evaluating the right side, the native code checks the left side first; tests/guard.test.ts). Documented (language.md, `x!`).
  const asserts = (name: string, fN: () => Any, fJ: () => Any) => {
    const nat = dR(h, R(fN));
    const js = dR(h, R(fJ));
    if (nat !== js && nat.includes(ASSERT_MSG)) h.nativeOnly(A, name, nat, js, (s) => s.includes('TypeError') && s.includes(ASSERT_MSG));
    else h.equal(A, name, nat, js);
  };
  for (let what = 0; what <= 14; what++) for (const i of [0, 1, 2, -1]) for (const j of what === 6 || what >= 13 ? [0, 1, 2] : [0]) (what === 4 ? asserts : (n: string, a: () => Any, b: () => Any) => h.testCase(A, n, a, b))(`guCase(${what}, ${i}, ${j})`, () => guN.guCase(what, i, j), () => guJ.guCase(what, i, j));
  for (const i of [0, 1, 2, -1]) {
    h.testCase(A, `guInherited(${i})`, () => guN.guInherited(i), () => guJ.guInherited(i));
    h.testCase(A, `guOutside(${i})`, () => guN.guOutside(i), () => guJ.guOutside(i));
  }
  h.testCase(A, 'guRepro(0)', () => guN.guRepro(0), () => guJ.guRepro(0));
  // Out of range, uncaught: the native code throws Hermes's TypeError (in JS, the same TypeError when reading undefined).
  h.testCase(A, 'guRepro(5) (uncaught)', () => guN.guRepro(5), () => guJ.guRepro(5));
  // Methods of the exported class from JavaScript.
  h.testCase(A, 'Q9Buckets from JS', () => { const b = new guN.Q9Buckets(3); return [b.add(1, 4), b.remove(2), b.brief(0), b.text()]; }, () => { const b = new guJ.Q9Buckets(3); return [b.add(1, 4), b.remove(2), b.brief(0), b.text()]; });
  h.testCase(A, 'Q9Buckets.add outside (uncaught)', () => new guN.Q9Buckets(1).add(3, 1), () => new guJ.Q9Buckets(1).add(3, 1));
  for (const [k, d] of [[0, 0], [1, 1], [2, 3], [3, 0], [0, 4], [-1, 0], [0, -1]]) asserts(`guTest(${k}, ${d}) (inline(always))`, () => guN.guTest(k, d), () => guJ.guTest(k, d));
  h.testCase(A, 'Q9Table.read from JS', () => { const t = new guN.Q9Table(5); return [t.read(0, 1), t.read(2, 2)]; }, () => { const t = new guJ.Q9Table(5); return [t.read(0, 1), t.read(2, 2)]; });
  asserts('Q9Table.read outside (uncaught)', () => new guN.Q9Table(2).read(0, 5), () => new guJ.Q9Table(2).read(0, 5));
}

// ---- Benchmarks (native against Hermes; in ns per element) ----
function benches(h: Tools) {
  const A = 'bench9';
  const N = 100_000;
  const xs = Float64Array.from({ length: N }, (_, i) => ((i * 7919) % 1000) / 1000);
  h.cost(A, 'record spread {...p, x, weight} (per element)', N * 5, () => spN.spBenchSpread(xs, 5), () => spJ.spBenchSpread(xs, 5));
  h.cost(A, 'record manual copy (per element)', N * 5, () => spN.spBenchManual(xs, 5), () => spJ.spBenchManual(xs, 5));
  const arr = Array.from(xs.subarray(0, 1000));
  h.cost(A, 'Math.max/min(...xs) 1000 (per element)', 1000 * 200, () => spN.spBenchMaxSpread(arr, 200), () => spJ.spBenchMaxSpread(arr, 200));
  h.cost(A, 'Math.max/min loop 1000 (per element)', 1000 * 200, () => spN.spBenchMaxLoop(arr, 200), () => spJ.spBenchMaxLoop(arr, 200));
  const a = Int32Array.from({ length: 10_000 }, (_, i) => (i * 3) | 0);
  const b = Int32Array.from({ length: 10_000 }, (_, i) => (i * 5) | 0);
  h.cost(A, 'Set union/intersection/difference/symDiff/isSubsetOf 10k+10k (per element per round)', 20_000 * 10, () => esN.esBenchSets(a, b, 10), () => esJ.esBenchSets(a, b, 10));
  h.cost(A, 'Map.groupBy 100k into 16 groups (per element)', N * 3, () => esN.esBenchGroups(xs, 3), () => esJ.esBenchGroups(xs, 3));
  const ks = Int32Array.from({ length: N }, (_, i) => (i * 2654435761) | 0);
  h.cost(A, 'hash: helper in another file (per element)', N * 10, () => usN.imHashOther(ks, 10), () => usJ.imHashOther(ks, 10));
  h.cost(A, 'hash: helper in the same file (per element)', N * 10, () => usN.imHashLocal(ks, 10), () => usJ.imHashLocal(ks, 10));
  h.cost(A, 'union areas: helper in another file (per element)', N * 5, () => usN.imAreasOther(xs, 5), () => usJ.imAreasOther(xs, 5));
  h.cost(A, 'union areas: helper in the same file (per element)', N * 5, () => usN.imAreasLocal(xs, 5), () => usJ.imAreasLocal(xs, 5));
  const big = Array.from({ length: 1000 }, (_, i) => i * 0.5);
  h.cost(A, 'exported rest called with ...1000 from JS (per element)', 1000 * 100, () => { for (let r = 0; r < 100; r++) spN.spExported(1, ...big); }, () => { for (let r = 0; r < 100; r++) spJ.spExported(1, ...big); });
}

export function ninth(h: Tools) {
  for (const [n, f] of [['imports', imports], ['spread', spread], ['limit', limit], ['enums', enums], ['es2025', es2025], ['indices', indices], ['guard', guard], ['benches', benches]] as [string, (h: Tools) => void][]) {
    try {
      f(h);
    } catch (e) {
      h.log('AREA_ERROR', 'ninth-' + n, String((e as Error)?.stack ?? e));
      h.equal('ninth-' + n, 'AREA_ERROR', String(e), '');
    }
  }
}

export async function ninthAsync(h: Tools) {
  for (const [n, f] of [['imports', importsAsync], ['spread', spreadAsync], ['es2025', es2025Async]] as [string, (h: Tools) => Promise<void>][]) {
    try {
      await f(h);
    } catch (e) {
      h.log('AREA_ERROR', 'ninth-' + n + ' async', String((e as Error)?.stack ?? e));
      h.equal('ninth-' + n, 'AREA_ERROR async', String(e), '');
    }
  }
}
