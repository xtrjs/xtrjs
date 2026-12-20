// On-device checks of what was added with ABI 7: each function in checks/*.xtr.ts (native
// in Release) against the same function as JS (checks/js/*.ts, same text) in the same app.
//
// Output: `[XTR_CHECK] …` lines through console.log (os_log on iOS, logcat on Android):
//   DIFF <area> <case> native=… js=…   a difference between native and JS (there must be none)
//   ONLY <area> <case> native=… js=…   a case where the difference is the documented one (e.g. a wrong type:
//                                       native throws an Error with the path, JS carries on with NaN)
//   COST <area> <case> …               measured costs
//   AREA <area> ok=<n> diff=<n> …      summary per area
//   END (end) / ERROR
import * as asN from './asynchronous.xtr';
import * as clN from './classes.xtr';
import * as rsN from './leftovers.xtr';
import * as t4N from './texts4.xtr';
import * as clJ from './js/classes';
import * as rsJ from './js/leftovers';
import * as t4J from './js/texts4';
import * as caN from './strings.xtr';
import * as coN from './collections.xtr';
import * as asJ from './js/asynchronous';
import * as caJ from './js/strings';
import * as coJ from './js/collections';
import * as opJ from './js/optionals';
import * as vuJ from './js/writeback';
import * as opN from './optionals.xtr';
import * as vuN from './writeback.xtr';
import * as feN from './dates.xtr';
import * as feJ from './js/dates';
import * as c3N from './classes3.xtr';
import * as c3J from './js/classes3';
import * as inN from './intl.xtr';
import * as inJ from './js/intl';
import * as r4N from './leftovers4.xtr';
import * as r4J from './js/leftovers4';
import * as stN from './state.xtr';
import * as stJ from './js/state';
import * as g5N from './geo5.xtr';
import * as g5J from './js/geo5';
import * as r5N from './routes5.xtr';
import * as r5J from './js/routes5';
import * as cmN from './conveniences.xtr';
import * as cmJ from './js/conveniences';
import * as n6N from './n6number.xtr';
import * as n6J from './js/n6number';
import * as v6N from './n6truthiness.xtr';
import * as v6J from './js/n6truthiness';
import * as un6N from './n6unions.xtr';
import * as un6J from './js/n6unions';
import * as u6N from './u6unions.xtr';
import * as u6J from './js/u6unions';
import * as uf6N from './u6boundary.xtr';
import * as uf6J from './js/u6boundary';
import * as tu6N from './u6tuples.xtr';
import * as tu6J from './js/u6tuples';
import * as k6N from './k6closures.xtr';
import * as k6J from './js/k6closures';
import * as p6N from './p6platform.xtr';
import * as p6J from './js/p6platform';
import * as fc6N from './p6cache.xtr';
import * as fc6J from './js/p6cache';
import * as j6N from './j6json.xtr';
import * as j6J from './js/j6json';
import * as ju6N from './j6uses.xtr';
import * as ju6J from './js/j6uses';
import * as jc6N from './j6closures.xtr';
import * as jc6J from './js/j6closures';
import * as x6N from './x6extra.xtr';
import * as x6J from './js/x6extra';
import * as m7N from './m7memory.xtr';
import * as m7J from './js/m7memory';
import * as f8N from './f8boundary.xtr';
import * as f8J from './js/f8boundary';
import { MODULES9, ninth, ninthAsync, type Tools } from './ninth';

export const PREFIX = '[XTR_CHECK]';
// On a real iPhone os_log truncates long messages: the lines also go to stdout (global.__xtrOut from the app's native
// bridge, which `devicectl … --console` forwards to the Mac).
const output = (globalThis as unknown as { __xtrOut?: (s: string) => void }).__xtrOut;
export const log = (...xs: unknown[]) => {
  console.log(PREFIX, ...xs);
  output?.([PREFIX, ...xs.map((x) => (typeof x === 'string' ? x : String(x)))].join(' '));
};

type Any = any;

// ---- Canonical description of a value (tells apart -0, NaN, undefined/null, holes, UTF-16 units, the order
// of keys and of Map/Set, the class and message of an error) ----
function text(s: string): string {
  let r = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    r += c < 0x20 || c > 0x7e || c === 0x22 || c === 0x5c ? '\\u' + c.toString(16).padStart(4, '0') : s[i];
  }
  return r + '"';
}

export function desc(v: Any, prof = 0): string {
  if (prof > 8) return '…';
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string') return text(v);
  if (typeof v === 'boolean') return String(v);
  if (v instanceof Error) {
    const own = Object.prototype.hasOwnProperty.call(v, 'message');
    return `${v.constructor?.name}(name=${text(v.name)} message=${text(v.message)} own=${own})`;
  }
  if (Array.isArray(v)) {
    const xs: string[] = [];
    for (let i = 0; i < v.length; i++) xs.push(i in v ? desc(v[i], prof + 1) : '<hole>');
    const extra = Object.keys(v).filter((k) => !/^\d+$/.test(k));
    return `[${xs.join(',')}]${extra.length ? '+' + extra.map((k) => k + ':' + desc(v[k], prof + 1)).join(',') : ''}`;
  }
  if (v instanceof Date) return `Date(${desc(v.getTime())})`;
  if (ArrayBuffer.isView(v)) return `${v.constructor.name}[${Array.from(v as unknown as ArrayLike<number>, (x) => desc(x)).join(',')}]`;
  if (v instanceof Map) return `Map{${Array.from(v, ([k, x]) => desc(k, prof + 1) + '=>' + desc(x, prof + 1)).join(',')}}`;
  if (v instanceof Set) return `Set{${Array.from(v, (x) => desc(x, prof + 1)).join(',')}}`;
  if (typeof v === 'object') return `{${Object.keys(v).map((k) => k + ':' + desc(v[k], prof + 1)).join(',')}}`;
  return typeof v;
}

const shortFmt = (s: string, n = 300) => (s.length > n ? s.slice(0, n) + `…(${s.length})` : s);

function attempt(f: () => Any): Any {
  try {
    return { ok: f() };
  } catch (e) {
    return { err: e };
  }
}
const descR = (r: Any) => ('err' in r ? 'throws ' + desc(r.err) : desc(r.ok));

// ---- Result log ----
type Area = { ok: number; diff: number; only: number; pending?: number; cases: Record<string, Any> };
const areas: Record<string, Area> = {};
const area = (a: string) => (areas[a] ??= { ok: 0, diff: 0, only: 0, cases: {} });

/** Native and JS must give exactly the same. */
function equal(a: string, testCase: string, native: string, js: string) {
  const ar = area(a);
  if (native === js) {
    ar.ok++;
    ar.cases[testCase] = 'ok';
  } else {
    ar.diff++;
    ar.cases[testCase] = { native: shortFmt(native, 2000), js: shortFmt(js, 2000) };
    log('DIFF', a, testCase, 'native=' + shortFmt(native, 600), 'js=' + shortFmt(js, 600));
  }
}

/** Documented difference: the native result must satisfy `wait` (e.g. an Error with the path). */
function nativeOnly(a: string, testCase: string, native: string, js: string, wait: (n: string) => boolean) {
  const ar = area(a);
  const good = wait(native);
  if (good) ar.only++;
  else ar.diff++;
  ar.cases[testCase] = { native: shortFmt(native), js: shortFmt(js), expected: good };
  log(good ? 'ONLY' : 'DIFF', a, testCase, 'native=' + shortFmt(native), 'js=' + shortFmt(js));
}

function testCase(a: string, name: string, fN: () => Any, fJ: () => Any) {
  equal(a, name, descR(attempt(fN)), descR(attempt(fJ)));
}

function errorCase(a: string, name: string, fN: () => Any, fJ: () => Any, path: string) {
  nativeOnly(a, name, descR(attempt(fN)), descR(attempt(fJ)), (n) => n.startsWith('throws Error(') && n.includes(text(path).slice(1, -1)));
}

const costs: Record<string, Any> = {};
const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
function measures(f: () => unknown, runs = 7): number {
  f();
  f();
  const ts: number[] = [];
  for (let r = 0; r < runs; r++) {
    const t = performance.now();
    f();
    ts.push(performance.now() - t);
  }
  return median(ts);
}
/** ns per element of native and of JS. */
function cost(a: string, name: string, n: number, fN: () => unknown, fJ: () => unknown) {
  const msN = measures(fN);
  const msJ = measures(fJ);
  const r = { n, nativeMs: +msN.toFixed(3), jsMs: +msJ.toFixed(3), nativeNsPerElem: +((msN * 1e6) / n).toFixed(1), jsNsPerElem: +((msJ * 1e6) / n).toFixed(1) };
  costs[`${a}.${name}`] = r;
  log('COST', a, name, JSON.stringify(r));
}

// Seeded LCG: the same inputs on both sides.
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

// ---- Area 2: Array / Map / Set / nested records / string[] ----
function area2() {
  const A = '2';
  const path = () => ({ id: 1, pts: [{ x: 1, y: 2 }, { x: 3, y: 5 }], marks: new Set([5, 1, 3]), tags: ['a', 'ñ'] });
  const cases: [string, (m: Any) => Any][] = [
    ['sumArr', (m) => m.sumArr([1.5, -0, 2e300, -2e300, 3])],
    ['sumArr_empty', (m) => m.sumArr([])],
    ['doubleUp', (m) => m.doubleUp([1, 2, 3.5, -0, NaN, Infinity])],
    ['sumPoints', (m) => m.sumPoints([{ x: 1, y: 2 }, { x: 3, y: 4 }])],
    ['sumPoints_extra', (m) => m.sumPoints([{ y: 2, x: 1, z: 'extra' }])],
    ['points', (m) => m.points(5)],
    ['frequencies', (m) => m.frequencies([1, 2, 2, NaN, NaN, -0, 0, 3])],
    ['sumMap', (m) => m.sumMap(new Map([[1, 2], [3, 4], [-0, 9]]))],
    ['uniques', (m) => m.uniques([3, 1, 3, 2, 1])],
    ['sumSet', (m) => m.sumSet(new Set([1.5, 2.5, NaN]))],
    ['byId', (m) => m.byId([{ x: 1, y: 2 }, { x: 3, y: 4 }])],
    ['groups', (m) => m.groups([1, 2, 3, 4, 5, 6])],
    ['summary', (m) => m.summary(path())],
    ['newRoute', (m) => m.newRoute(7, 5)],
    ['matrix', (m) => m.matrix(3)],
    ['transpose', (m) => m.transpose([[1, 2, 3], [4, 5, 6]])],
    ['transpose_empty', (m) => m.transpose([])],
    ['words', (m) => m.words('a b  c ñ😀')],
    ['words_empty', (m) => m.words('')],
    ['join', (m) => m.join(['x', 'ñ', '😀', '\uD800', ''], '·')],
    ['lengths', (m) => m.lengths(['', 'ab', '😀', '\uDC00'])],
    ['negates', (m) => m.negates([true, false, true])],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(coN), () => f(coJ));

  // A value of the wrong type: native throws an Error with the path; JS carries on (NaN, undefined…).
  const errors: [string, (m: Any) => Any, string][] = [
    ['xs_string', (m) => m.sumArr([1, 2, 'x']), '"xs[2]" must be a number (f64)'],
    ['xs_hole', (m) => m.sumArr([1, , 3]), '"xs[1]"'],
    ['xs_arraylike', (m) => m.sumArr({ length: 2, 0: 1, 1: 2 }), '"xs"'],
    ['ps_missing_field', (m) => m.sumPoints([{ x: 1, y: 2 }, { x: 1 }]), '"ps[1].y"'],
    ['map_value', (m) => m.sumMap(new Map<Any, Any>([[1, 2], [3, 'a']])), '"m[1].value"'],
    ['map_key', (m) => m.sumMap(new Map<Any, Any>([['k', 2]])), '"m[0].key"'],
    ['map_no_map', (m) => m.sumMap({}), '"m"'],
    ['set_element', (m) => m.sumSet(new Set<Any>([1, 'a'])), '"s[1]"'],
    ['nested', (m) => m.summary({ id: 1, pts: [{ x: 1, y: 'q' }], marks: new Set([1]), tags: [] }), '"r.pts[0].y"'],
    ['nested_set', (m) => m.summary({ id: 1, pts: [], marks: [1], tags: [] }), '"r.marks"'],
    ['string_array', (m) => m.join(['a', 1], ','), '"xs[1]"'],
    ['bool_array', (m) => m.negates([true, 1]), '"xs[1]"'],
    ['matrix_row', (m) => m.transpose([[1], [2, 'x']]), '"m[1][1]"'],
  ];
  for (const [n, f, path2] of errors) errorCase(A, n, () => f(coN), () => f(coJ), path2);

  // Cost per element (N = 100 000).
  const N = 100_000;
  const xs = Array.from({ length: N }, (_, i) => i * 0.5);
  const ps = Array.from({ length: N }, (_, i) => ({ x: i, y: i / 2 }));
  const m = new Map<number, number>(xs.map((x) => [x, x]));
  const s = new Set<number>(xs);
  const ss = Array.from({ length: N }, (_, i) => 'w' + (i % 1000));
  const sentence = ss.join(' ');
  cost(A, 'f64[] in (sumArr)', N, () => coN.sumArr(xs), () => coJ.sumArr(xs));
  cost(A, 'f64[] in+out (doubleUp)', N, () => coN.doubleUp(xs), () => coJ.doubleUp(xs));
  cost(A, 'record[] in (sumPoints)', N, () => coN.sumPoints(ps), () => coJ.sumPoints(ps));
  cost(A, 'record[] out (points)', N, () => coN.points(N), () => coJ.points(N));
  cost(A, 'Map in (sumMap)', N, () => coN.sumMap(m), () => coJ.sumMap(m));
  cost(A, 'Map out (frequencies)', N, () => coN.frequencies(xs), () => coJ.frequencies(xs));
  cost(A, 'Set in (sumSet)', N, () => coN.sumSet(s), () => coJ.sumSet(s));
  cost(A, 'string[] in (join)', N, () => coN.join(ss, ','), () => coJ.join(ss, ','));
  cost(A, 'string[] out (words)', N, () => coN.words(sentence), () => coJ.words(sentence));
}

// ---- Area 3: strings ----
const ODD = ['\uD800', '\uDC00x', 'a\0b', '😀', 'ñandú àéîõü', '􏿿', '', 'é', '﻿  ', '\uDFFF\uD800', 'x'];

function numberSamples(): number[] {
  const r = lcg(7);
  const xs = [2.5, 1.005, 0.125, 1.45, 8.345, 0.5, 1.5, -2.5, 3.5, 1e21, 1e21 - 65536, 123.456, 1e-7, 5e-324, 1.7976931348623157e308, -0, 0, NaN, Infinity, -Infinity, 0.000001, 10.235, 1.0005, 4.35, 0.045, 1.25, 12345, 0.00015, 2 ** 53, 2 ** 53 + 2, 0.1, 0.2 + 0.1, 1 / 3, 2 / 3, 999.995, 9.995, 0.95, 0.05, 25, 2.675];
  for (let i = 0; i < 1500; i++) xs.push(Math.floor(r() * 100000) / 8 - 5000); // exact binary ties
  for (let i = 0; i < 1500; i++) xs.push(Math.floor(r() * 1e6) / 1000); // decimal near-ties
  for (let i = 0; i < 2000; i++) xs.push((r() - 0.5) * 10 ** Math.floor(r() * 50 - 20)); // assorted magnitudes
  for (let i = 0; i < 500; i++) xs.push(Math.floor(r() * 1e4) + 0.5); // .5 integers
  return xs;
}

function area3() {
  const A = '3';
  for (const s of ODD) {
    const k = desc(s);
    testCase(A, 'echo ' + k, () => caN.echo(s), () => caJ.echo(s));
    testCase(A, 'codes ' + k, () => caN.codes(s), () => caJ.codes(s));
    testCase(A, 'wraps ' + k, () => caN.wraps(s), () => caJ.wraps(s));
    testCase(A, 'fails ' + k, () => caN.fails(s), () => caJ.fails(s));
  }
  // The native echo returns exactly the same units (also a long string with everything).
  const long_ = ODD.join('|').repeat(2000);
  const echoN = caN.echo(long_);
  equal(A, 'echo long_ ===', String(echoN === long_), 'true');
  testCase(A, 'fromCodes', () => caN.fromCodes([0xd800, 0, 0xdfff, 65, 0xffff, 0xfeff, 0xd83d, 0xde00]), () => caJ.fromCodes([0xd800, 0, 0xdfff, 65, 0xffff, 0xfeff, 0xd83d, 0xde00]));

  // Number → text: fixed cases and a sweep; each list is compared element by element.
  const xs = numberSamples();
  const sweep = (name: string, fN: () => string[], fJ: () => string[], entries: Any[]) => {
    const rN = attempt(fN);
    const rJ = attempt(fJ);
    if ('err' in rN || 'err' in rJ) return equal(A, name, descR(rN), descR(rJ));
    const delta: string[] = [];
    for (let i = 0; i < rJ.ok.length; i++) if (!Object.is(rN.ok[i], rJ.ok[i])) delta.push(`${desc(entries[i])}: native=${desc(rN.ok[i])} js=${desc(rJ.ok[i])}`);
    if (rN.ok.length !== rJ.ok.length) delta.push(`length ${rN.ok.length} vs ${rJ.ok.length}`);
    equal(A, `${name} (${rJ.ok.length} values)`, delta.length ? `${delta.length} differ; ${delta.slice(0, 12).join('; ')}` : 'same', 'same');
  };
  for (const d of [0, 1, 2, 3, 5, 10, 20, 100]) sweep(`toFixed(${d})`, () => caN.fixedOnes(xs, d), () => caJ.fixedOnes(xs, d), xs);
  for (const d of [0, 1, 2, 5, 15, 20, 100]) sweep(`toExponential(${d})`, () => caN.exponentials(xs, d), () => caJ.exponentials(xs, d), xs);
  sweep('toExponential()', () => caN.exponentialsNoDigits(xs), () => caJ.exponentialsNoDigits(xs), xs);
  for (const p of [1, 2, 3, 5, 10, 17, 21, 100]) sweep(`toPrecision(${p})`, () => caN.precisions(xs, p), () => caJ.precisions(xs, p), xs);
  sweep('String(x)', () => caN.texts(xs), () => caJ.texts(xs), xs);
  // Errors thrown by JavaScript itself: same class, the message is XTR's text (documented difference).
  const sameClass = (c: string) => (n: string) => n.startsWith(`throws ${c}(`);
  nativeOnly(A, 'toFixed(101) RangeError', descR(attempt(() => caN.fixedOnes([1], 101))), descR(attempt(() => caJ.fixedOnes([1], 101))), sameClass('RangeError'));
  nativeOnly(A, 'toExponential(-1) RangeError', descR(attempt(() => caN.exponentials([1], -1))), descR(attempt(() => caJ.exponentials([1], -1))), sameClass('RangeError'));
  nativeOnly(A, 'toPrecision(0) RangeError', descR(attempt(() => caN.precisions([1], 0))), descR(attempt(() => caJ.precisions([1], 0))), sameClass('RangeError'));
  // The task's fixed cases, one by one in the log (Hermes against native).
  const fixedTask: [number, number][] = [[2.5, 0], [1.005, 2], [0.125, 2], [1.45, 1], [8.345, 2], [0.5, 0], [1.5, 0], [-2.5, 0], [10.235, 2], [1.0005, 3], [999.995, 2], [2.675, 2]];
  for (const [x, d] of fixedTask) testCase(A, `(${x}).toFixed(${d})`, () => caN.fixedOnes([x], d)[0], () => caJ.fixedOnes([x], d)[0]);

  // Text → number.
  const r = lcg(11);
  const dig = '0123456789abcdefghijklmnopqrstuvwxyz';
  for (const radix of [36, 7, 3, 23, 10, 16, 2]) {
    const ss: string[] = [];
    for (let i = 0; i < 1500; i++) {
      const len = 1 + Math.floor(r() * (radix === 2 ? 70 : 18));
      let s = '';
      for (let j = 0; j < len; j++) s += dig[Math.floor(r() * radix)];
      ss.push(s);
    }
    ss.push('zzzzzzzzzzzzzzzz', '1y2p0ij32e8e7', '-ZZZZZZZZZZZZ', '  12abc', '', '0x10');
    sweep(`parseInt radix ${radix}`, () => caN.integers(ss, radix) as Any, () => caJ.integers(ss, radix) as Any, ss);
  }
  const numericTexts = ['0x1F', '  12.5e3  ', '1_000', 'Infinity', '-Infinity', '-0', '.5', '5.', '1e400', '4.9e-324', '2.4703282292062328e-324', '0b101', '0o17', '', ' ', '12abc', '1e', '+.e1', ' 12', '9007199254740993', '0.1000000000000000055511151231257827', '1.7976931348623158e308', '00012', 'NaN'];
  for (let i = 0; i < 1000; i++) {
    let s = (r() < 0.5 ? '-' : '') + String(Math.floor(r() * 1e9));
    s += '.' + String(Math.floor(r() * 1e9)) + String(Math.floor(r() * 1e9));
    if (r() < 0.5) s += 'e' + String(Math.floor(r() * 600 - 300));
    numericTexts.push(s);
  }
  sweep('parseFloat', () => caN.floats(numericTexts) as Any, () => caJ.floats(numericTexts) as Any, numericTexts);
  sweep('Number(s)', () => caN.numbers(numericTexts) as Any, () => caJ.numbers(numericTexts) as Any, numericTexts);

  // Upper case, lower case and normalize with non-ASCII text (native asks the runtime).
  const unicode = ['straße', 'İstanbul', 'ΣΑΣ ΟΔΟΣ Σ', 'ǅǆǄ', 'ŉ', 'ﬁ ﬀ', 'àÉ', 'ꞵ', 'ἈΙ ᾼ', 'i̇', 'ΐ', 'Ω', '𐐀', '😀a', '\uD800é', 'ASCII only', 'ǰ', 'ﬃ', 'Ⅻ', 'ⓐ'];
  testCase(A, 'toUpperCase', () => caN.upper(unicode), () => caJ.upper(unicode));
  testCase(A, 'toLowerCase', () => caN.minus(unicode), () => caJ.minus(unicode));
  const toNormalize = ['é', 'é', 'ﬁ', '한국어', 'Å', 'Ω', '\uD800é', 'x²', 'ṩ', 'ḍ̇', '…', ''];
  for (const f of ['NFC', 'NFD', 'NFKC', 'NFKD']) testCase(A, `normalize(${f})`, () => caN.normalize(toNormalize, f), () => caJ.normalize(toNormalize, f));
  nativeOnly(A, 'normalize(XYZ) RangeError', descR(attempt(() => caN.normalize(['a'], 'XYZ'))), descR(attempt(() => caJ.normalize(['a'], 'XYZ'))), sameClass('RangeError'));
  const M = 20_000;
  cost(A, 'toUpperCase ASCII (per call)', M, () => caN.upperTimes('hello world', M), () => caJ.upperTimes('hello world', M));
  cost(A, 'toUpperCase non-ASCII (per call)', M, () => caN.upperTimes('ñandú àé', M), () => caJ.upperTimes('ñandú àé', M));
  cost(A, 'normalize NFD non-ASCII (per call)', M, () => caN.normalizeTimes('ñandú àé', M), () => caJ.normalizeTimes('ñandú àé', M));
  const length = 'ñandú àé '.repeat(10_000);
  cost(A, 'string in+out 90k units (echo, per unit)', length.length, () => caN.echo(length), () => caJ.echo(length));
}

// ---- Area 5: undefined / null ----
function area5() {
  const A = '5';
  const cases: [string, (m: Any) => Any][] = [
    ['withOptional(1)', (m) => m.withOptional(1)],
    ['withOptional(1, undefined)', (m) => m.withOptional(1, undefined)],
    ['withOptional(1, 3)', (m) => m.withOptional(1, 3)],
    ['withDefault(2)', (m) => m.withDefault(2)],
    ['withDefault(2, undefined, 1)', (m) => m.withDefault(2, undefined, 1)],
    ['withDefault(2, 3)', (m) => m.withDefault(2, 3)],
    ['readNote without value', (m) => m.readNote({ id: 1, weight: null, label: undefined })],
    ['readNote complete', (m) => m.readNote({ id: 2, value: 2.5, weight: 3, label: ['x', 'y'] })],
    ['readNote value undefined', (m) => m.readNote({ id: 3, value: undefined, weight: null, label: undefined })],
    ['readNote without label', (m) => m.readNote({ id: 4, value: 1, weight: 2 })],
    ['createNote(1, undefined, null)', (m) => m.createNote(1, undefined, null)],
    ['createNote(0, 2, 3)', (m) => m.createNote(0, 2, 3)],
    ['createNote keys', (m) => Object.keys(m.createNote(1, undefined, null)).join(',') + ' value in: ' + String('value' in m.createNote(1, undefined, null))],
    ['state(undefined)', (m) => m.state(undefined)],
    ['state(null)', (m) => m.state(null)],
    ['state(0)', (m) => m.state(0)],
    ['state()', (m) => m.state()],
    ['undefinedOnly()', (m) => m.undefinedOnly()],
    ['nullOnly(null)', (m) => m.nullOnly(null)],
    ['nullOnly(text)', (m) => m.nullOnly('ñ\uD800')],
    ['countHoles', (m) => m.countHoles([1, undefined, 2, undefined])],
    ['optionalMap', (m) => m.optionalMap(5)],
    ['returnsOptional(0)', (m) => m.returnsOptional(0)],
    ['returnsOptional(3)', (m) => m.returnsOptional(3)],
    ['returnsNull(0)', (m) => m.returnsNull(0)],
    ['returnsNull(2)', (m) => m.returnsNull(2)],
    ['returnsThree(0)', (m) => m.returnsThree(0)],
    ['returnsThree(1)', (m) => m.returnsThree(1)],
    ['returnsThree(5)', (m) => m.returnsThree(5)],
    ['optionalChain(undefined)', (m) => m.optionalChain(undefined, 0)],
    ['optionalChain([1,2], 1)', (m) => m.optionalChain([1, 2], 1)],
    ['optionalChain([1], 5)', (m) => m.optionalChain([1], 5)],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(opN), () => f(opJ));
  const errors: [string, (m: Any) => Any, string][] = [
    ['null in k?: f64', (m) => m.withOptional(1, null), '"k"'],
    ['null in k = 2', (m) => m.withDefault(2, null), '"k"'],
    ['undefined in weight: f64 | null', (m) => m.readNote({ id: 1, value: 1, weight: undefined, label: undefined }), '"n.weight"'],
    ['null in value?: f64', (m) => m.readNote({ id: 1, value: null, weight: 1, label: undefined }), '"n.value"'],
    ['null in f64 | undefined', (m) => m.undefinedOnly(null), '"x"'],
    ['undefined in string | null', (m) => m.nullOnly(undefined), '"x"'],
    ['null in (f64 | undefined)[]', (m) => m.countHoles([1, null]), '"xs[1]"'],
    ['missing x (no optional)', (m) => m.withOptional(), 'expects 1 to 2 arguments, got 0'],
  ];
  for (const [n, f, path] of errors) errorCase(A, n, () => f(opN), () => f(opJ), path);
  // A hole in (f64 | undefined)[]: JS reads it as undefined.
  const h = [1, , 2];
  equal(A, 'hole in (f64 | undefined)[]', descR(attempt(() => opN.countHoles(h as Any))), descR(attempt(() => opJ.countHoles(h as Any))));
}

// ---- Area 6: mutated parameters written back ----
function area6() {
  const A = '6';
  // Each case creates its inputs twice (one for each side), calls and describes the inputs afterwards, the
  // result (or the error) and whether the objects inside are still the same.
  const cases: [string, (m: Any) => Any][] = [
    ['push', (m) => { const xs = [1, 2]; const r = attempt(() => m.push(xs, 3)); return [descR(r), desc(xs)]; }],
    ['grows', (m) => { const xs = [1]; m.grows(xs, 5); return desc(xs); }],
    ['trims', (m) => { const xs = [1, 2, 3, 4]; m.trims(xs, 2); return desc(xs); }],
    ['trims negative', (m) => { const xs = [1, 2]; const r = attempt(() => m.trims(xs, -1)); return [descR(r).replace(/message=.*/, ''), desc(xs)]; }],
    ['sorts', (m) => { const xs = [3, 1, 2, 10, -5, 0.5]; m.sorts(xs); return desc(xs); }],
    ['changeOne', (m) => { const xs = [1, 2, 3]; m.changeOne(xs, 1, 9); return desc(xs); }],
    ['changeOne at the end', (m) => { const xs = [1, 2, 3]; m.changeOne(xs, 3, 9); return desc(xs); }],
    ['sumOne', (m) => { const xs = [1, -0.5, 3]; m.sumOne(xs); return desc(xs); }],
    ['property extra', (m) => { const xs: Any = [1, 2]; xs.extra = 'q'; m.push(xs, 3); return desc(xs); }],
    ['changeMap order', (m) => { const mm = new Map([[1, 1], [2, 2], [3, 3]]); m.changeMap(mm); return desc(mm); }],
    ['changeSet order', (m) => { const s = new Set([1, 2, 3]); m.changeSet(s); return desc(s); }],
    ['emptySet', (m) => { const s = new Set([1, 2, 3]); m.emptySet(s); return desc(s); }],
    ['movePoints identity', (m) => {
      const ps = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
      const p0 = ps[0], p1 = ps[1];
      const n = m.movePoints(ps, 1.5);
      return [n, desc(ps), ps[0] === p0, ps[1] === p1];
    }],
    ['changeRoute identity', (m) => {
      const r = { id: 1, pts: [{ x: 1, y: 2 }], marks: new Set([5]), names: ['ab', 'c'] };
      const pts = r.pts, p0 = r.pts[0], marks = r.marks, names = r.names;
      m.changeRoute(r);
      return [desc(r), r.pts === pts, r.pts[0] === p0, r.marks === marks, r.names === names];
    }],
    ['pushAndThrow', (m) => { const xs = [1]; const r = attempt(() => m.pushAndThrow(xs, -1)); return [descR(r), desc(xs)]; }],
    ['pushAndThrow without error', (m) => { const xs = [1]; m.pushAndThrow(xs, 2); return desc(xs); }],
    ['changeStrings', (m) => { const xs = ['a\u0000', 'b']; m.changeStrings(xs); return desc(xs); }],
    ['changeOptionals', (m) => { const xs = [1, undefined, 2]; m.changeOptionals(xs); return desc(xs); }],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(vuN), () => f(vuJ));

  // Aliasing: native throws an Error and changes nothing; JS changes the object (documented difference).
  const alias = (m: Any) => { const a = [{ x: 1, y: 2 }]; const r = attempt(() => m.copyFirst(a, a)); return `${descR(r)} after=${desc(a)}`; };
  nativeOnly(A, 'alias copyFirst(a, a)', alias(vuN), alias(vuJ), (s) => s.startsWith('throws Error(') && s.includes('after=[{x:1,y:2}]'));
  const twoTimes = (m: Any) => { const p = { x: 0, y: 0 }; const ps = [p, p]; const r = attempt(() => m.movePoints(ps, 1)); return `${descR(r)} after=${desc(ps)}`; };
  nativeOnly(A, 'alias [p, p]', twoTimes(vuN), twoTimes(vuJ), (s) => s.includes('holds the same object twice') && s.includes('after=[{x:0,y:0},{x:0,y:0}]'));
  // Map with its own `set`: the bridge writes with Map.prototype.set (intrinsic); JS calls the own one.
  const ownField = (m: Any) => { const mm: Any = new Map([[1, 1]]); let calls = 0; mm.set = function (k: Any, v: Any) { calls++; return Map.prototype.set.call(this, k, v); }; m.changeMap(mm); return `${desc(mm)} ownSetCalls=${calls}`; };
  nativeOnly(A, 'Map with its own set', ownField(vuN), ownField(vuJ), (s) => s.endsWith('ownSetCalls=0'));
  // A wrong type inside the mutated parameter: Error with the path and nothing changed.
  const wrong = (m: Any) => { const xs: Any = [1, 'x']; const r = attempt(() => m.push(xs, 3)); return `${descR(r)} after=${desc(xs)}`; };
  nativeOnly(A, 'wrong type in a changed parameter', wrong(vuN), wrong(vuJ), (s) => s.includes(text('"xs[1]"').slice(1, -1)) && s.includes('after=[1,"x"]'));

  // Cost per element.
  const N = 100_000;
  const base = Array.from({ length: N }, (_, i) => i * 0.5);
  cost(A, 'f64[] read-only (readOnly)', N, () => vuN.readOnly(base), () => vuJ.readOnly(base));
  const a1 = base.slice();
  const b1 = base.slice();
  cost(A, 'f64[] all changed (sumOne)', N, () => vuN.sumOne(a1), () => vuJ.sumOne(b1));
  const a2 = base.slice();
  const b2 = base.slice();
  let k = 0;
  cost(A, 'f64[] one changed (changeOne)', N, () => vuN.changeOne(a2, 7, k++), () => vuJ.changeOne(b2, 7, k++));
  cost(A, 'f64[] grow from 0 (grows)', N, () => vuN.grows([], N), () => vuJ.grows([], N));
  const R = 20_000;
  const pa = Array.from({ length: R }, (_, i) => ({ x: i, y: i }));
  const pb = Array.from({ length: R }, (_, i) => ({ x: i, y: i }));
  cost(A, 'record[] all changed (changeAll)', R, () => vuN.changeAll(pa), () => vuJ.changeAll(pb));
  cost(A, 'record[] read-only (sumPoints)', R, () => coN.sumPoints(pa), () => coJ.sumPoints(pb));
  const ma = new Map<number, number>(base.map((x) => [x, x]));
  const mb = new Map<number, number>(base.map((x) => [x, x]));
  cost(A, 'Map 100k, 4 changes (changeMap)', N, () => vuN.changeMap(ma), () => vuJ.changeMap(mb));
}

// ---- Area 4: async ----
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function attemptA(f: () => Promise<Any>): Promise<Any> {
  try {
    return { ok: await f() };
  } catch (e) {
    return { err: e };
  }
}

/** Runs `f` while a 5 ms setInterval measures the largest gap between ticks of the JS thread. */
async function withTicks(f: () => Promise<Any>): Promise<{ ms: number; maxGapMs: number; ticks: number; value: Any }> {
  let last = performance.now();
  let maxGap = 0;
  let ticks = 0;
  const id = setInterval(() => {
    const t = performance.now();
    maxGap = Math.max(maxGap, t - last);
    last = t;
    ticks++;
  }, 5);
  await wait(20);
  last = performance.now();
  maxGap = 0;
  ticks = 0;
  const t0 = performance.now();
  const value = await f();
  const ms = performance.now() - t0;
  const t = performance.now();
  maxGap = Math.max(maxGap, t - last);
  clearInterval(id);
  return { ms: +ms.toFixed(1), maxGapMs: +maxGap.toFixed(1), ticks, value };
}

async function area4() {
  const A = '4';
  const cases: [string, (m: Any) => Promise<Any>][] = [
    ['compute(1000)', (m) => m.compute(1000)],
    ['parallel(1000)', (m) => m.parallel(1000)],
    ['sequential(1000)', (m) => m.sequential(1000)],
    ['sleepFor(30)', (m) => m.sleepFor(30)],
    ['failsAsync(3)', (m) => m.failsAsync(3)],
    ['failsAsync(0)', (m) => m.failsAsync(0)],
    ['textAsync', (m) => m.textAsync('ñ\uD800😀', 3)],
    ['list(5)', (m) => m.list(5)],
    ['maybe(0)', (m) => m.maybe(0)],
    ['maybe(2)', (m) => m.maybe(2)],
    ['maybeNull(0)', (m) => m.maybeNull(0)],
    ['maybeNull(1)', (m) => m.maybeNull(1)],
    ['threeStates(0)', (m) => m.threeStates(0)],
    ['threeStates(1)', (m) => m.threeStates(1)],
    ['threeStates(2)', (m) => m.threeStates(2)],
  ];
  for (const [n, f] of cases) equal(A, n, descR(await attemptA(() => f(asN))), descR(await attemptA(() => f(asJ))));
  // A wrong argument: native rejects with an Error with the path (does not throw on the call).
  {
    let threw = false;
    let p: Any;
    try {
      p = (asN.compute as Any)('x');
    } catch {
      threw = true;
    }
    const r = p ? descR(await attemptA(() => p)) : 'threw synchronously';
    nativeOnly(A, 'argument wrong: promise rejected', `${r} threwSync=${threw}`, '(JS: NaN)', (s) => s.startsWith('throws Error(') && s.includes(text('"n"').slice(1, -1)) && s.endsWith('threwSync=false'));
  }

  // Microtasks after invokeAsync: then → queueMicrotask → setTimeout(0), in that order.
  for (const [side, m] of [['native', asN], ['js', asJ]] as [string, Any][]) {
    const order: string[] = [];
    await m.compute(10).then(() => {
      order.push('then');
      queueMicrotask(() => order.push('micro'));
      Promise.resolve().then(() => order.push('promise'));
      setTimeout(() => order.push('timeout'), 0);
    });
    order.push('after-await');
    await wait(30);
    area(A).cases['order ' + side] = order.join(',');
    log('ORDER', side, order.join(','));
  }
  equal(A, 'microtask order', String(area(A).cases['order native']), String(area(A).cases['order js']));

  // Round-trip latency of an empty async call (100 in a row, with await).
  for (const [side, m] of [['native', asN], ['js', asJ]] as [string, Any][]) {
    await m.compute(0);
    const t = performance.now();
    for (let i = 0; i < 100; i++) await m.compute(0);
    const us = ((performance.now() - t) / 100) * 1000;
    costs[`4.round trip ${side}`] = { usPerCall: +us.toFixed(1) };
    log('COST', A, `async round trip ${side}`, `${us.toFixed(1)} µs/call`);
  }

  // Promise.all in parallel against sequential (native); and JS to compare with a smaller n.
  const NP = 20_000_000;
  await asN.parallel(1000);
  const sec = await withTicks(() => asN.sequential(NP));
  const pair = await withTicks(() => asN.parallel(NP));
  equal(A, 'parallel = sequential (native, n big)', desc(pair.value), desc(sec.value));
  costs['4.Promise.all'] = { n: NP, sequentialMs: sec.ms, parallelMs: pair.ms, speedup: +(sec.ms / pair.ms).toFixed(2), maxGapSecMs: sec.maxGapMs, maxGapParMs: pair.maxGapMs };
  log('COST', A, 'Promise.all x3', JSON.stringify(costs['4.Promise.all']));

  // The JS thread stays free during a long native call; in JS the computation blocks it. Reference: the largest
  // gap between ticks with nothing to do (one frame on iOS; on a loaded emulator, quite a bit more).
  const idle = await withTicks(() => wait(300));
  costs['4.idle'] = { ms: idle.ms, maxGapMs: idle.maxGapMs, ticks: idle.ticks };
  log('COST', A, 'idle JS thread (300 ms wait)', JSON.stringify(costs['4.idle']));
  const threshold = Math.max(50, 2 * idle.maxGapMs);
  const lenN = await withTicks(() => asN.compute(NP * 2));
  const NJ = 2_000_000;
  const lenJ = await withTicks(() => asJ.compute(NJ));
  costs['4.responsive'] = { native: { n: NP * 2, ms: lenN.ms, maxGapMs: lenN.maxGapMs, ticks: lenN.ticks }, js: { n: NJ, ms: lenJ.ms, maxGapMs: lenJ.maxGapMs, ticks: lenJ.ticks } };
  log('COST', A, 'JS thread during a long call', JSON.stringify(costs['4.responsive']));
  const free = lenN.maxGapMs < threshold && lenN.ticks > lenN.ms / (2 * Math.max(17, idle.maxGapMs));
  nativeOnly(A, 'JS thread free during the call', `maxGap=${lenN.maxGapMs}ms ticks=${lenN.ticks} in ${lenN.ms}ms (idle maxGap ${idle.maxGapMs}ms)`, `maxGap=${lenJ.maxGapMs}ms in ${lenJ.ms}ms`, () => free);
  equal(A, 'compute(2e6) native = JS', desc(await asN.compute(NJ)), desc(lenJ.value));

  // The timer: sleepFor(200) takes ~200 ms and does not block.
  const asleep = await withTicks(() => asN.sleepFor(200));
  costs['4.sleepFor(200)'] = { ms: asleep.ms, maxGapMs: asleep.maxGapMs };
  nativeOnly(A, 'sleepFor(200)', `ms=${asleep.ms} maxGap=${asleep.maxGapMs}`, '', () => asleep.ms >= 195 && asleep.ms < 400 && asleep.maxGapMs < threshold);

  // console from a worker thread (the lines must show up in os_log/logcat with «async console 1001»).
  const r = await asN.withLog(1001);
  equal(A, 'withLog result', desc(r - 1000), desc((await asJ.withLog(2001)) - 2000));
  // Several at once.
  const several = await Promise.all([asN.withLog(1002), asN.withLog(1003), asN.withLog(1004)]);
  equal(A, 'withLog x3', desc(several), '[1003,1004,1005]');
}

// ---- Console capture: what console.<method> receives (native calls the same globalThis.console) ----
const METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;
function withConsole<T>(f: () => T): { r: T; lines: string[]; restore: () => void } {
  const c = console as Any;
  const before = METHODS.map((m) => c[m]);
  const lines: string[] = [];
  METHODS.forEach((m) => {
    c[m] = function (this: Any, ...xs: Any[]) {
      lines.push(`${m}${this === console ? '' : '(this!)'} ${xs.map((x) => desc(x)).join(' ')}`);
    };
  });
  const restore = () => METHODS.forEach((m, i) => (c[m] = before[i]));
  try {
    return { r: f(), lines, restore };
  } catch (e) {
    restore();
    throw e;
  }
}
function consoleSync(f: () => Any): string {
  const { r, lines, restore } = withConsole(() => attempt(f));
  restore();
  return `${descR(r)} console=[${lines.join(' | ')}]`;
}
async function consoleAsync(f: () => Promise<Any>): Promise<string> {
  const { r, lines, restore } = withConsole(() => attemptA(f));
  const v = await r;
  restore();
  return `${descR(v)} console=[${lines.join(' | ')}]`;
}

// ---- Strings in Map, Set and records through JSI ----
const LISTS4: string[][] = [[], ['a'], ['a', 'A', 'a', '', 'é', 'é', '😀', '\uD800', '\uD800', '\uDC00', 'b', ''], ['b', 'b', 'c']];
const TEXTS4 = ['', 'a', 'a b!c', '😀', 'a😀b', '\uD800', '\uDC00\uD800', '😀\uD83D', 'x􏿿y', 'ñé'];
const URIS4 = ['', 'abc', "AZaz09-_.!~*'()", ';/?:@&=+$,#', ' %<>"`{}|\\^[]', 'ñ é 😀 中', '\u0000\u007f\u0080߿ࠀ￿', '\uD800', 'a\uDC00', '😀\uD83D', '􏿿'];
const ENCODED4 = ['', '%', '%4', '%41', '%4g', '%2F%3B%23%3f', '%C3%B1', '%c3%b1x', '%C3', '%C3%', '%C3%2', '%C3%41', '%E4%B8%AD', '%F0%9F%98%80', '%F0%9F%98', '%80', '%C0%80', '%C1%BF', '%E0%80%80', '%ED%A0%80', '%F4%90%80%80', '%F8%80%80%80%80', '%FF', 'a%20b+c', '%25', '%E2%82%AC%2B', '%%41'];
const team = (): Any => ({
  title: 'T😀',
  boss: { name: 'Ana\uD800', age: 40, nickname: undefined },
  members: [{ name: 'b', age: -0, nickname: 'bb' }, { name: '', age: NaN }],
  labels: new Map([['x', 'y'], ['', '\uDC00'], ['é', 'é']]),
});

function areaStrings4() {
  const A = 'texts4';
  for (const xs of LISTS4) {
    const k = desc(xs);
    testCase(A, 't4Count ' + k, () => t4N.t4Count(xs), () => t4J.t4Count(xs));
    testCase(A, 't4Read ' + k, () => t4N.t4Read(new Map(xs.map((x, i) => [x, i * 0.5]))), () => t4J.t4Read(new Map(xs.map((x, i) => [x, i * 0.5]))));
    testCase(A, 't4Reverse ' + k, () => t4N.t4Reverse(new Map(xs.map((x, i) => [x, xs[xs.length - 1 - i]]))), () => t4J.t4Reverse(new Map(xs.map((x, i) => [x, xs[xs.length - 1 - i]]))));
    testCase(A, 't4Set ' + k, () => t4N.t4Set(new Set(xs), '\uD83D'), () => t4J.t4Set(new Set(xs), '\uD83D'));
    const om = () => new Map<number, string | undefined>(xs.map((x, i) => [i - 1, i % 3 === 0 ? undefined : x]));
    testCase(A, 't4Optionals ' + k, () => t4N.t4Optionals(om()), () => t4J.t4Optionals(om()));
    testCase(A, 't4CreateTeam ' + k, () => t4N.t4CreateTeam(xs), () => t4J.t4CreateTeam(xs));
  }
  for (const n of [0, 1, 3, 5, 12]) testCase(A, `t4Walk(${n})`, () => t4N.t4Walk(n), () => t4J.t4Walk(n));
  for (const n of [0, 1, 20, 300]) testCase(A, `t4ManyKeys(${n})`, () => t4N.t4ManyKeys(n), () => t4J.t4ManyKeys(n));
  for (const n of [0, 1, 4]) testCase(A, `t4People(${n})`, () => t4N.t4People(n), () => t4J.t4People(n));
  for (const s of TEXTS4) testCase(A, 't4Points ' + desc(s), () => t4N.t4Points(s), () => t4J.t4Points(s));
  const people: Any[] = [{ name: 'a', age: 1 }, { name: 'b', age: 2, nickname: undefined }, { name: '😀', age: -0, nickname: '\uD800' }, { nickname: 'x', age: 3, name: 'order' }];
  for (const p of people) testCase(A, 't4Introduce ' + desc(p), () => t4N.t4Introduce(p), () => t4J.t4Introduce(p));
  testCase(A, 't4Resume', () => t4N.t4Resume(team()), () => t4J.t4Resume(team()));
  // Wrong values: native throws an Error with the path.
  const errors: [string, (m: Any) => Any, string][] = [
    ['key no text', (m) => m.t4Read(new Map<Any, Any>([['a', 1], [2, 3]])), '"m[1].key"'],
    ['value no text', (m) => m.t4Reverse(new Map<Any, Any>([['a', 1]])), '"m[0].value"'],
    ['set no text', (m) => m.t4Set(new Set<Any>(['a', 1]), ''), '"s[1]"'],
    ['field optional null', (m) => m.t4Introduce({ name: 'a', age: 1, nickname: null }), '"p.nickname"'],
    ['field nested', (m) => m.t4Resume({ ...team(), boss: { name: 1, age: 1 } }), '"e.boss.name"'],
    ['member', (m) => m.t4Resume({ ...team(), members: [{ name: 'a', age: 'x' }] }), '"e.members[0].age"'],
    ['labels', (m) => m.t4Resume({ ...team(), labels: new Map<Any, Any>([['a', undefined]]) }), '"e.labels[0].value"'],
    ['optional null in Map', (m) => m.t4Optionals(new Map<Any, Any>([[1, null]])), '"m[0].value"'],
  ];
  for (const [n, f, path] of errors) errorCase(A, n, () => f(t4N), () => f(t4J), path);

  // Mutated parameters written back: the same object, and the ones inside too.
  const writeback: [string, (m: Any) => Any][] = [
    ['t4ChangeMap', (m) => { const mm = new Map([['b', 2], ['a', 1], ['c', 3]]); m.t4ChangeMap(mm); return desc(mm); }],
    ['t4ChangeMap empty', (m) => { const mm = new Map<string, number>(); m.t4ChangeMap(mm); return desc(mm); }],
    ['t4ChangeSet', (m) => { const s = new Set(['x', 'y', '\uD800']); m.t4ChangeSet(s); return desc(s); }],
    ['t4ChangeOptionals', (m) => { const mm = new Map<number, string | undefined>([[1, 'a'], [2, undefined], [-0, '']]); m.t4ChangeOptionals(mm); return desc(mm); }],
    ['t4ChangeTeam identity', (m) => {
      const e = team();
      const boss = e.boss, members = e.members, m0 = e.members[0], et = e.labels;
      m.t4ChangeTeam(e);
      return [desc(e), e.boss === boss, e.members === members, e.members[0] === m0, e.labels === et, Object.keys(e.boss).join(','), Object.keys(e.members[0]).join(','), Object.keys(e.members[2] ?? {}).join(',')];
    }],
    ['t4ChangePeople identity', (m) => {
      const ps: Any[] = [{ name: 'a', age: 1 }, { name: 'b', age: 2, nickname: 'q' }];
      const p0 = ps[0];
      m.t4ChangePeople(ps);
      return [desc(ps), ps[0] === p0, Object.keys(ps[0]).join(',')];
    }],
  ];
  for (const [n, f] of writeback) testCase(A, n, () => f(t4N), () => f(t4J));

  // console with texts, records with text fields and values taken from Map<string, …>/Set<string>.
  const speak = (m: Any) => consoleSync(() => m.t4Speak(new Map([['a', 'ñ'], ['', '\uD800']]), new Set(['x', '😀']), { name: 'P', age: 1, nickname: 'pp' }, { name: 'Q\uDC00', n: -0, ok: true }));
  equal(A, 't4Speak console', speak(t4N), speak(t4J));

  // encodeURI*, decodeURI*: the same text and the same URIError (class and message) as Hermes.
  for (const c of [false, true]) {
    for (const s of URIS4) testCase(A, `t4Encode(${desc(s)}, ${c})`, () => t4N.t4Encode(s, c), () => t4J.t4Encode(s, c));
    for (const s of ENCODED4) testCase(A, `t4Decode(${desc(s)}, ${c})`, () => t4N.t4Decode(s, c), () => t4J.t4Decode(s, c));
  }
  for (const s of ['%', '%C3', '\uD800', 'ok%20', '%E0%80%80']) testCase(A, `t4TakeURI(${desc(s)})`, () => t4N.t4TakeURI(s), () => t4J.t4TakeURI(s));
  let everything = '';
  for (let cp = 0; cp < 0x800; cp++) everything += String.fromCodePoint(cp);
  for (const cp of [0xfff, 0x1000, 0xd7ff, 0xe000, 0xfffd, 0x10000, 0x10ffff, 0x1f600]) everything += String.fromCodePoint(cp);
  for (const c of [false, true]) {
    testCase(A, `t4Encode(everything, ${c})`, () => t4N.t4Encode(everything, c), () => t4J.t4Encode(everything, c));
    const e = t4J.t4Encode(everything, c);
    testCase(A, `t4Decode(everything, ${c})`, () => t4N.t4Decode(e, c), () => t4J.t4Decode(e, c));
    testCase(A, `t4Decode(all lowercase, ${c})`, () => t4N.t4Decode(e.toLowerCase(), c), () => t4J.t4Decode(e.toLowerCase(), c));
  }

  // Cost per input at the boundary (N = 100 000).
  const N = 100_000;
  const ms = new Map<string, number>(Array.from({ length: N }, (_, i) => ['k' + i, i]));
  const ss = new Set<string>(ms.keys());
  cost(A, 'Map<string, f64> in (t4SumMap)', N, () => t4N.t4SumMap(ms), () => t4J.t4SumMap(ms));
  cost(A, 'Map<string, f64> out (t4MakeMap)', N, () => t4N.t4MakeMap(N), () => t4J.t4MakeMap(N));
  cost(A, 'Set<string> in (t4TamSet)', N, () => t4N.t4TamSet(ss), () => t4J.t4TamSet(ss));
  const mc = new Map<string, number>(Array.from({ length: N }, (_, i) => ['k' + i, i]));
  const mj = new Map<string, number>(Array.from({ length: N }, (_, i) => ['k' + i, i]));
  cost(A, 'Map<string, f64> written back, 3 changes (t4ChangeMap)', N, () => t4N.t4ChangeMap(mc), () => t4J.t4ChangeMap(mj));
  const M = 20_000;
  cost(A, 'encodeURIComponent non-ASCII (per call)', M, () => t4N.t4EncodeTimes('ñandú 😀 a/b', M), () => t4J.t4EncodeTimes('ñandú 😀 a/b', M));
}

async function areaStrings4Async() {
  const A = 'texts4';
  for (const xs of LISTS4) {
    const k = desc(xs);
    equal(A, 't4CountAsync ' + k, descR(await attemptA(() => t4N.t4CountAsync(xs))), descR(await attemptA(() => t4J.t4CountAsync(xs))));
    equal(A, 't4SetAsync ' + k, descR(await attemptA(() => t4N.t4SetAsync(new Set(xs)))), descR(await attemptA(() => t4J.t4SetAsync(new Set(xs)))));
    const om = () => new Map<number, string | undefined>(xs.map((x, i) => [i, i % 2 ? undefined : x]));
    equal(A, 't4OptionalsAsync ' + k, descR(await attemptA(() => t4N.t4OptionalsAsync(om()))), descR(await attemptA(() => t4J.t4OptionalsAsync(om()))));
  }
  equal(A, 't4TeamAsync', descR(await attemptA(() => t4N.t4TeamAsync(team(), '\uD800'))), descR(await attemptA(() => t4J.t4TeamAsync(team(), '\uD800'))));
  const speaks = (m: Any) => consoleAsync(() => m.t4SpeakAsync(new Map([['a', '😀']]), { name: 'Q', n: 1.5, ok: false }));
  equal(A, 't4SpeakAsync console', await speaks(t4N), await speaks(t4J));
  // A wrong argument: the promise rejects with the path.
  const r = descR(await attemptA(() => (t4N.t4TeamAsync as Any)({ ...team(), labels: new Map<Any, Any>([[1, 'a']]) }, '')));
  nativeOnly(A, 't4TeamAsync argument wrong', r, '(JS continues)', (s) => s.startsWith('throws Error(') && s.includes(text('"e.labels[0].key"').slice(1, -1)));
}

// ---- Pending items that were closed ----
function areaLeftovers() {
  const A = 'leftovers';
  const xs = [1, 2, 3, 4, 5, 6.5, -0, 9, 10];
  const cases: [string, (m: Any) => Any][] = [
    ['rsGroup', (m) => m.rsGroup(xs)],
    ['rsGroup empty', (m) => m.rsGroup([])],
    ['rsOptional', (m) => m.rsOptional([3, -1, 2, -5, 8])],
    ['rsRecords(4)', (m) => m.rsRecords(4)],
    ['rsRecords(0)', (m) => m.rsRecords(0)],
    ['rsFlatten', (m) => m.rsFlatten([[1, 2], [], [3, -0], [NaN]])],
    ['rsFlattenDeep', (m) => m.rsFlattenDeep([[[1], [2, 3]], [], [[4], []]])],
    ['rsFlatMap', (m) => m.rsFlatMap([1, 3, 2.5, 7])],
    ['rsFlatMapRecords', (m) => m.rsFlatMapRecords([1, -0, 2])],
    ['rsFromPairs(1, 2)', (m) => m.rsFromPairs(1, 2)],
    ['rsFromPairs(NaN, 0)', (m) => m.rsFromPairs(NaN, 0)],
    ['rsCopyMap', (m) => { const mm = new Map([[1, 1], [0.5, 2], [NaN, 3]]); const r = m.rsCopyMap(mm); return [desc(r), desc(mm), r === mm]; }],
    ['rsSets', (m) => m.rsSets(new Map([[1, 'a'], [2, 'b'], [-0, 'c'], [NaN, 'd']]))],
    ['rsSetStrings', (m) => m.rsSetStrings(new Map([[1, 'a'], [2, 'a'], [3, '\uD800'], [4, '']]))],
    ['rsWithText', (m) => m.rsWithText(['a', 'b', 'c', 'ñ'], -1)],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(rsN), () => f(rsJ));
  for (const [t, s, e] of [[0, 3, 4], [1, 0, 9], [-2, 0, 2], [0, -3, -1], [5, 1, 3], [2, 2, 2]]) testCase(A, `rsCopy(${t}, ${s}, ${e})`, () => rsN.rsCopy(xs, t, s, e), () => rsJ.rsCopy(xs, t, s, e));
  for (const [i, d] of [[0, 0], [2, 1], [-2, 5], [20, 1], [3, -1]]) testCase(A, `rsCopies(${i}, ${d})`, () => rsN.rsCopies(xs, i, d), () => rsJ.rsCopies(xs, i, d));
  // with out of range: RangeError, same class and same message as Hermes (uncaught and caught).
  for (const i of [0, -1, 8, -9, 9, -10, 100]) {
    testCase(A, `rsWith(${i})`, () => rsN.rsWith(xs, i, 42), () => rsJ.rsWith(xs, i, 42));
    testCase(A, `rsWithTaken(${i})`, () => rsN.rsWithTaken(xs, i), () => rsJ.rsWithTaken(xs, i));
  }
  testCase(A, 'rsWith([], 0)', () => rsN.rsWith([], 0, 1), () => rsJ.rsWith([], 0, 1));
  // Written back: the arrays inside the Map are the same objects.
  const writeback: [string, (m: Any) => Any][] = [
    ['rsAdd', (m) => { const a = [3, 1]; const mm = new Map([[0, a], [1, []]]); m.rsAdd(mm, 0, 2); m.rsAdd(mm, 5, 9); return [desc(mm), mm.get(0) === a]; }],
    ['rsAddForced', (m) => { const a: number[] = []; const mm = new Map([[7, a]]); const r = m.rsAddForced(mm, 7, 1.5); return [r, desc(mm), mm.get(7) === a]; }],
    ['rsChangeRecordInMap', (m) => { const p = { x: 1, xs: [0] }; const mm = new Map([[2, p], [3, { x: -0, xs: [] }]]); m.rsChangeRecordInMap(mm); return [desc(mm), mm.get(2) === p, mm.get(2)!.xs === p.xs]; }],
    ['rsCopyInPlace', (m) => { const a = xs.slice(); m.rsCopyInPlace(a, 0, 6); return desc(a); }],
    ['rsCopyInPlace negative', (m) => { const a = xs.slice(); m.rsCopyInPlace(a, -2, 0); return desc(a); }],
  ];
  for (const [n, f] of writeback) testCase(A, n, () => f(rsN), () => f(rsJ));
  // m.get(k)! without the key, used as an object: Hermes's TypeError with its message (it used to be a panic).
  const noKey = (m: Any) => { const mm = new Map([[7, [1]]]); const r = attempt(() => m.rsAddForced(mm, 8, 1.5)); return `${descR(r)} after=${desc(mm)}`; };
  equal(A, 'rsAddForced without the key (x! with no value)', noKey(rsN), noKey(rsJ));
  // Cost: a Map<i32, f64[]> of 10 000 keys changed through get(k)!.push and written back.
  const N = 10_000;
  const hm = () => new Map<number, number[]>(Array.from({ length: N }, (_, i) => [i, [i, i + 1]]));
  const ma = hm();
  const mb = hm();
  cost(A, 'Map<i32, f64[]> 10k keys, one get(k)!.push written back (rsAddForced)', N, () => rsN.rsAddForced(ma, 5, 1), () => rsJ.rsAddForced(mb, 5, 1));
}

async function areaLeftoversAsync() {
  const A = 'leftovers';
  const entries: [string, () => [Map<number, number[]>, Set<number>]][] = [
    ['full', () => [new Map([[1, [1, 2.5]], [NaN, [9]], [-0, []], [3, [-1, -0]]]), new Set([3, 0, 1])]],
    ['empty', () => [new Map(), new Set()]],
  ];
  for (const [n, e] of entries) {
    equal(A, 'rsParallelMaps ' + n, descR(await attemptA(() => rsN.rsParallelMaps(...e()))), descR(await attemptA(() => rsJ.rsParallelMaps(...e()))));
  }
  equal(A, 'rsParallelSets', descR(await attemptA(() => rsN.rsParallelSets(new Set(['a', '', '😀'])))), descR(await attemptA(() => rsJ.rsParallelSets(new Set(['a', '', '😀'])))));
}

// ---- Classes ----
/** An error as JS sees it: its class and the module classes it is an instance of, name, message, own fields. */
function descError(e: Any, mod: Any): string {
  if (!(e instanceof Error)) return 'not an Error: ' + desc(e);
  const classes = ['AppError', 'NotFound', 'Plain', 'Measurement'].map((k) => (e instanceof mod[k] ? k : '-')).join(',');
  const natives = [RangeError, TypeError, Error].map((C) => (e instanceof C ? C.name : '-')).join(',');
  const ownField = Object.keys(mod).find((k) => /^[A-Z]/.test(k) && Object.getPrototypeOf(e) === mod[k].prototype) ?? `other(${Object.getPrototypeOf(e)?.constructor?.name})`;
  const own = Object.keys(e).sort().map((k) => `${k}=${desc(e[k])}`).join(',');
  return `proto=${ownField} ${classes} ${natives} name=${text(e.name)} message=${Object.prototype.hasOwnProperty.call(e, 'message') ? text(e.message) : '<none>'} own={${own}} stack=${typeof e.stack}`;
}
function attemptE(f: () => Any, mod: Any): string {
  try {
    return 'ok ' + desc(f());
  } catch (e) {
    return 'throws ' + descError(e, mod);
  }
}
async function attemptEA(f: () => Promise<Any>, mod: Any): Promise<string> {
  try {
    return 'ok ' + desc(await f());
  } catch (e) {
    return 'throws ' + descError(e, mod);
  }
}

function areaClasses() {
  const A = 'classes';
  const cases: [string, (m: Any) => Any][] = [
    ['clVectors(3, 4)', (m) => m.clVectors(3, 4)],
    ['clVectors(-0, 0)', (m) => m.clVectors(-0, 0)],
    ['clAlias(3)', (m) => m.clAlias(3)],
    ['clList(10)', (m) => m.clList(10)],
    ['clCycle(7)', (m) => m.clCycle(7)],
    ['clShapes(1.5)', (m) => m.clShapes(1.5)],
    ['clTree', (m) => m.clTree([5, 3, 8, 1, 4, 7, 9, 2, 6])],
    ['clTree empty', (m) => m.clTree([])],
    ['clTemperatures(-300)', (m) => m.clTemperatures(-300)],
    ['clTemperatures(21.5)', (m) => m.clTemperatures(21.5)],
    ['clInventory(6, 5)', (m) => m.clInventory(6, 5)],
    ['clInventory(0, 1)', (m) => m.clInventory(0, 1)],
    ['clInstanceMap(5)', (m) => m.clInstanceMap(5)],
    ['clList(20000) (recursion in Drop)', (m) => m.clList(20000)],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(clN), () => f(clJ));
  for (const p of ['', 'abc', 'x/y', 'r', 'p', 'x\uD800"\\\n']) {
    equal(A, `clTest(${desc(p)})`, attemptE(() => clN.clTest(p), clN), attemptE(() => clJ.clTest(p), clJ));
    equal(A, `clThrows(${desc(p)})`, attemptE(() => clN.clThrows(p), clN), attemptE(() => clJ.clThrows(p), clJ));
    equal(A, `clRethrows(${desc(p)})`, attemptE(() => clN.clRethrows(p), clN), attemptE(() => clJ.clRethrows(p), clJ));
  }
  for (const [v, x] of [[1.5, ''], [-0, 'a'], [NaN, ''], [2, 'é😀']] as [number, string][]) equal(A, `clMeasure(${desc(v)}, ${desc(x)})`, attemptE(() => clN.clMeasure(v, x), clN), attemptE(() => clJ.clMeasure(v, x), clJ));
  // The recreated error belongs to the module's class (instanceof with the exported class) and carries a stack.
  try {
    clN.clThrows('xq');
  } catch (e) {
    equal(A, 'instanceof clN.NotFound', String(e instanceof clN.NotFound && e instanceof clN.AppError && !(e instanceof clJ.NotFound)), 'true');
  }
  cost(A, 'built-in RangeError thrown to JS (per call)', 1000, () => { for (let i = 0; i < 1000; i++) try { rsN.rsWith([1], 5, 0); } catch {} }, () => { for (let i = 0; i < 1000; i++) try { rsJ.rsWith([1], 5, 0); } catch {} });
  cost(A, 'custom error thrown to JS (per call)', 1000, () => { for (let i = 0; i < 1000; i++) try { clN.clThrows('x'); } catch {} }, () => { for (let i = 0; i < 1000; i++) try { clJ.clThrows('x'); } catch {} });
}

async function areaClassesAsync() {
  const A = 'classes';
  for (const p of ['', 'abc', 'xz', 'r', 'p']) equal(A, `clThrowsAsync(${desc(p)})`, await attemptEA(() => clN.clThrowsAsync(p), clN), await attemptEA(() => clJ.clThrowsAsync(p), clJ));
  for (const [v, x] of [[1.5, ''], [2, 'é😀']] as [number, string][]) equal(A, `clMeasureAsync(${desc(v)}, ${desc(x)})`, await attemptEA(() => clN.clMeasureAsync(v, x), clN), await attemptEA(() => clJ.clMeasureAsync(v, x), clJ));
  for (const n of [0, 5, 30]) equal(A, `clParallel(${n})`, await attemptEA(() => clN.clParallel(n), clN), await attemptEA(() => clJ.clParallel(n), clJ));
}

// ---- Date ----
/** Compares two lists element by element (the first differences, with their input). */
function list(a: string, name: string, fN: () => Any[], fJ: () => Any[], entries: Any[]) {
  const rN = attempt(fN);
  const rJ = attempt(fJ);
  if ('err' in rN || 'err' in rJ) return equal(a, name, descR(rN), descR(rJ));
  const delta: string[] = [];
  for (let i = 0; i < Math.max(rN.ok.length, rJ.ok.length); i++) {
    const x = desc(rN.ok[i]);
    const y = desc(rJ.ok[i]);
    if (x !== y) delta.push(`${desc(entries[i])}: native=${x} js=${y}`);
  }
  equal(a, `${name} (${rJ.ok.length} values)`, delta.length ? `${delta.length} differ; ${delta.slice(0, 6).join('; ')}` : 'same', 'same');
}

/** The engine and the process time zone, for the log. */
function zone(): Record<string, Any> {
  const h = (globalThis as Any).HermesInternal;
  const props = h?.getRuntimeProperties?.() ?? {};
  const r = {
    hermes: props['OSS Release Version'] ?? null,
    january: new Date(2024, 0, 1).getTimezoneOffset(),
    july: new Date(2024, 6, 1).getTimezoneOffset(),
    in1900: new Date(1900, 0, 1).getTimezoneOffset(),
    now: new Date().toString(),
  };
  log('ZONE', JSON.stringify(r));
  return r;
}

/** Instants where the local offset changes (according to JS) between `from` and `upTo`, sampling every `step` ms. */
function transitions(from: number, upTo: number, step: number): number[] {
  const r: number[] = [];
  let prev = new Date(from).getTimezoneOffset();
  for (let t = from + step; t <= upTo; t += step) {
    const o = new Date(t).getTimezoneOffset();
    if (o !== prev) {
      // Binary search down to the millisecond.
      let lo = t - step;
      let hi = t;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (new Date(mid).getTimezoneOffset() === prev) lo = mid;
        else hi = mid;
      }
      r.push(hi);
      prev = o;
    }
  }
  return r;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

function areaDates() {
  const A = 'dates';
  const z = zone();
  area(A).cases.zone = z;
  for (const f of ['feGetters', 'feFormats', 'feLocales', 'feUtc', 'feSetters', 'feText', 'feIdentity', 'feNow']) {
    list(A, f, () => (feN as Any)[f](), () => (feJ as Any)[f](), []);
  }
  for (const [y, m, d] of [[2020, 1, 29], [1969, 12, 31], [10000, 1, 1], [0, 1, 1], [2024, 13, 40]]) testCase(A, `feParseFromStrings(${y}, ${m}, ${d})`, () => feN.feParseFromStrings(y, m, d), () => feJ.feParseFromStrings(y, m, d));
  const ts = [0, -1, 1e12, 1700000000000, 1711846800000, -2208988800000, 253402300799999, 951782400000, 1e12 + 1];
  testCase(A, 'feIsoInMaps', () => feN.feIsoInMaps(ts), () => feJ.feIsoInMaps(ts));
  testCase(A, 'feDatesInCollections', () => feN.feDatesInCollections(ts), () => feJ.feDatesInCollections(ts));
  testCase(A, 'feDatesInCollections empty', () => feN.feDatesInCollections([]), () => feJ.feDatesInCollections([]));
  testCase(A, 'feDatesInClasses', () => feN.feDatesInClasses(ts), () => feJ.feDatesInClasses(ts));
  testCase(A, 'feDatesInClasses empty', () => feN.feDatesInClasses([]), () => feJ.feDatesInClasses([]));

  // Local time: the transitions of the process time zone (according to Hermes) from 1880 to 2040, each with instants
  // around it; plus instants outside 1970–2038 (React Native 0.88's rule uses an equivalent year).
  const tr = [...transitions(Date.UTC(1880, 0), Date.UTC(1969, 0), DAY), ...transitions(Date.UTC(1969, 0), Date.UTC(2041, 0), 6 * HOUR)];
  area(A).cases.transitions = tr.length;
  log('TRANSITIONS', tr.length, tr.slice(-6).map((t) => new Date(t).toISOString()).join(','));
  const instants: number[] = [];
  for (const t of tr) for (const d of [-HOUR, -1, 0, 1, HOUR / 2, HOUR, 2 * HOUR]) instants.push(t + d);
  for (let y = 1600; y <= 2400; y += 7) for (const m of [0, 6]) instants.push(Date.UTC(y, m, 15, 12), Date.UTC(y, m, 1));
  instants.push(-8.64e15, 8.64e15, -62198755200000, 4102444800000, 2147483647000, 2147483648000, -2147483649000, NaN);
  for (let i = 0; i < instants.length; i += 500) {
    const part = instants.slice(i, i + 500);
    list(A, `feInLocal [${i}…]`, () => feN.feInLocal(part), () => feJ.feInLocal(part), part);
  }
  // Local times around each transition (those in the gap and the repeated ones) and in distant years.
  const ps: number[] = [];
  const labels: string[] = [];
  for (const t of tr) {
    const d = new Date(t - HOUR);
    for (let h = -2; h <= 3; h++) for (const mi of [0, 15, 30, 45, 59]) {
      ps.push(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + h, mi);
      labels.push(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()} ${d.getHours() + h}:${mi}`);
    }
  }
  for (const y of [1, 99, 100, 1583, 1800, 1883, 1900, 1950, 1969, 1970, 2037, 2038, 2039, 2100, 2500, 275760, -271821]) for (const m of [0, 3, 6, 9]) {
    ps.push(y, m, 1, 12, 0);
    labels.push(`${y}-${m}-1 12:00`);
  }
  for (let i = 0; i < ps.length; i += 1500) {
    const part = ps.slice(i, i + 1500);
    list(A, `feFromLocal [${i / 5}…]`, () => feN.feFromLocal(part), () => feJ.feFromLocal(part), labels.slice(i / 5, i / 5 + 300));
  }
  // Date.parse of what Hermes writes in this zone.
  const texts: string[] = [];
  for (const t of [0, 1e12, -1e12, 1711846800000, 1729990800000, ...tr.slice(-8), -62135596800000, 8.64e15, -8.64e15, 253402300800000]) {
    const d = new Date(t);
    texts.push(d.toString(), d.toUTCString(), d.toISOString(), d.toDateString(), `${d.toDateString()} ${d.toTimeString()}`, d.toString().replace(/GMT.*/, ''));
  }
  texts.push('Invalid Date', '2024-03-31T01:30', '2024-03-31', '2024-10-27T01:30:00', 'Sun Mar 31 2024 01:30:00', '1900-01-01T00:00');
  list(A, 'feParse', () => feN.feParse(texts), () => feJ.feParse(texts), texts);

  // Invalid dates and RangeErrors that cross JSI (same class and same message as Hermes).
  for (const t of [NaN, 8.64e15, 8.64e15 + 1, -8.64e15 - 1, Infinity, 0, -62198755200001, 253402300800000]) {
    testCase(A, `feIsoOf(${t})`, () => feN.feIsoOf(t), () => feJ.feIsoOf(t));
    testCase(A, `feIso(new Date(${t}))`, () => feN.feIso(new Date(t)), () => feJ.feIso(new Date(t)));
    testCase(A, `feTextOf(${t})`, () => feN.feTextOf(t), () => feJ.feTextOf(t));
  }
  testCase(A, 'feIso(new Date("x"))', () => feN.feIso(new Date('x')), () => feJ.feIso(new Date('x')));

  // The boundary: the same object, setTime written back, new dates (the scenario of tests/dates-jsi.test.ts).
  const scenario = (m: Any): string => {
    const out: Any[] = [];
    const d = new Date(86400000);
    m.feMove(d, 1000);
    out.push(d.getTime(), m.feSame(d, d), m.feSame(d, new Date(86401000)), m.feReturns(d) === d);
    const n = m.feNew(5);
    out.push(n instanceof Date, n.getTime(), Object.getPrototypeOf(n) === Date.prototype);
    const ns = m.feNewMany(7);
    out.push(ns.length, ns[0] === ns[1], ns[0] !== ns[2], ns[2].getTime());
    const ds = [new Date(10), d, new Date(20)];
    out.push(m.feFirstAtStart(ds), ds[0].getTime(), ds[1] === d, ds[2].getTime());
    const e = new Date(30);
    m.feFirstAtStart([e, e]);
    out.push(e.getTime());
    const ev = m.feEvent('x', 1e12);
    out.push(ev.name, ev.when instanceof Date, ev.when.getTime(), Object.keys(ev).join(','));
    const ev2 = { name: 'y', when: new Date(Date.UTC(2020, 5, 15)) };
    const c0 = ev2.when;
    out.push(m.feWhen(ev2), ev2.when.getTime(), ev2.when === c0);
    out.push(m.feOptional(), m.feOptional(undefined), m.feOptional(new Date(3)));
    const f = new Date(0);
    try { m.feThrowsAfter(f); out.push('no error'); } catch (x: Any) { out.push(x.name, x.message, x instanceof RangeError); }
    out.push(f.getTime());
    for (const t of [0, -62135596800000, 1710054000000, 1730613600000, -2208988800000]) out.push(m.feLocal(new Date(t)));
    const g = new Date(4);
    out.push(m.feInvalid(g), g.getTime());
    const s = new Date(1e12);
    out.push(m.feSame(s, s), m.feReturns(s) === s, s.getTime());
    // A date with own properties and a changed prototype is still the same object.
    const p: Any = new Date(77);
    p.extra = 'q';
    m.feMove(p, 3);
    out.push(p.getTime(), p.extra);
    return out.map((x) => desc(x)).join(' ');
  };
  testCase(A, 'boundary', () => scenario(feN), () => scenario(feJ));
  // A value that is not a date: native throws an Error with the path; JS throws another error (or carries on).
  errorCase(A, 'feMove({})', () => feN.feMove({} as Any, 1), () => feJ.feMove({} as Any, 1), '"d"');
  errorCase(A, 'feMove(number)', () => feN.feMove(5 as Any, 1), () => feJ.feMove(5 as Any, 1), '"d"');
  errorCase(A, 'feFirstAtStart([date, {}])', () => feN.feFirstAtStart([new Date(1), {} as Any]), () => feJ.feFirstAtStart([new Date(1), {} as Any]), '"ds[1]"');

  // Map<string, Date>: the one that comes out of a class field and a received one whose dates change.
  const agenda = (m: Any) => {
    const r: Map<string, Date> = m.feAgendaMap([1e12, 1e12 + DAY, 1.1e12, 0]);
    const vals = [...r.values()];
    return [desc(r), r.get('latest') === r.get('2004-11'), r.get('created') === r.get('1970-01'), new Set(vals).size];
  };
  testCase(A, 'feAgendaMap', () => agenda(feN), () => agenda(feJ));
  testCase(A, 'feAgendaMap empty', () => feN.feAgendaMap([]), () => feJ.feAgendaMap([]));
  const enMap = (m: Any) => {
    const a = new Date(1000);
    const b = new Date(NaN);
    const mm = new Map([['a', a], ['b', b], ['a2', a]]);
    const r = m.feMoveInMap(mm, 5);
    return [r, desc(mm), mm.get('a') === a, mm.get('a2') === a, a.getTime()];
  };
  testCase(A, 'feMoveInMap (the same date twice)', () => enMap(feN), () => enMap(feJ));

  // Date.now: integer, from the same clock (between two JS reads), never going backwards.
  let outside = 0;
  let notInteger = 0;
  let backwards = 0;
  let prev = 0;
  for (let i = 0; i < 2000; i++) {
    const t0 = Date.now();
    const n = feN.feNowMs();
    const d = feN.feNewNow().getTime();
    const t1 = Date.now();
    if (n < t0 || n > t1 || d < n || d > t1) outside++;
    if (!Number.isInteger(n) || !Number.isInteger(d)) notInteger++;
    if (n < prev) backwards++;
    prev = n;
  }
  equal(A, 'Date.now (2000 calls)', `outside=${outside} nonInteger=${notInteger} backwards=${backwards}`, 'outside=0 nonInteger=0 backwards=0');
  cost(A, 'Date.now (per call)', 1000, () => { for (let i = 0; i < 1000; i++) feN.feNowMs(); }, () => { for (let i = 0; i < 1000; i++) feJ.feNowMs(); });
  const many = Array.from({ length: 2000 }, (_, i) => 1e12 + i * 7 * HOUR);
  cost(A, 'local fields + 6 texts per instant (feInLocal)', many.length, () => feN.feInLocal(many), () => feJ.feInLocal(many));
  cost(A, 'getHours (per call)', 20_000, () => feN.feHoursTimes(20_000, false), () => feJ.feHoursTimes(20_000, false));
  cost(A, 'getUTCHours (per call)', 20_000, () => feN.feHoursTimes(20_000, true), () => feJ.feHoursTimes(20_000, true));
  equal(A, 'feHoursTimes', desc(feN.feHoursTimes(5000, false)) + desc(feN.feHoursTimes(5000, true)), desc(feJ.feHoursTimes(5000, false)) + desc(feJ.feHoursTimes(5000, true)));
  const dates = Array.from({ length: 10_000 }, (_, i) => new Date(i));
  cost(A, 'Date[] in, one changed (feFirstAtStart)', dates.length, () => feN.feFirstAtStart(dates), () => feJ.feFirstAtStart(dates));
  cost(A, 'Date out (feNew, per call)', 1000, () => { for (let i = 0; i < 1000; i++) feN.feNew(i); }, () => { for (let i = 0; i < 1000; i++) feJ.feNew(i); });
}

async function areaDatesAsync() {
  const A = 'dates';
  const a = (n: string, fN: () => Promise<Any>, fJ: () => Promise<Any>) => Promise.all([attemptA(fN), attemptA(fJ)]).then(([x, y]) => equal(A, n, descR(x), descR(y)));
  await a('feNewAsync(1e12)', () => feN.feNewAsync(1e12), () => feJ.feNewAsync(1e12));
  await a('feNewAsync(NaN)', () => feN.feNewAsync(NaN), () => feJ.feNewAsync(NaN));
  const several = async (m: Any) => { const r = await m.feSeveralAsync(5); return [desc(r), r[0] === r[1], r[0] !== r[2], r[0] instanceof Date]; };
  await a('feSeveralAsync identity', () => several(feN), () => several(feJ));
  const events = async (m: Any) => { const r = await m.feOccurrencesAsync(5); return [desc(r), r[0].when === r[2].when, r[0].when === r[4].when, r[1].when !== r[3].when]; };
  await a('feOccurrencesAsync identity', () => events(feN), () => events(feJ));
  const ts = [0, 1711846800000, 1729990800000, -2208988800000, 4102444800000, NaN, 1e12];
  await a('feInLocalAsync (worker thread)', () => feN.feInLocalAsync(ts), () => feJ.feInLocalAsync(ts));
  const map = async (m: Any) => { const r = await m.feMapAsync([1e12, 1.2e12]); return [desc(r), r.get('latest') === r.get('2008-01')]; };
  await a('feMapAsync', () => map(feN), () => map(feJ));
  await a('feOptionalAsync(-1)', () => feN.feOptionalAsync(-1), () => feJ.feOptionalAsync(-1));
  await a('feOptionalAsync(5)', () => feN.feOptionalAsync(5), () => feJ.feOptionalAsync(5));
  // Several at once (worker threads in parallel with localtime_r).
  const pair = (m: Any) => Promise.all([m.feInLocalAsync(ts), m.feInLocalAsync(ts.slice().reverse()), m.feInLocalAsync(ts)]);
  await a('feInLocalAsync x3 in parallel', () => pair(feN), () => pair(feJ));
}

// ---- Classes, second batch ----
function areaClasses3() {
  const A = 'classes3';
  const cases: [string, (m: Any) => Any][] = [];
  for (const x of [0, 1.5, -3, NaN, 1e300, -0]) cases.push([`c3Increments(${desc(x)})`, (m) => m.c3Increments(x)]);
  for (const n of [0, 1, 4]) cases.push([`c3IncrementsInLoops(${n})`, (m) => m.c3IncrementsInLoops(n)]);
  for (const n of [0, 1, 5, 12]) cases.push([`c3Stacks(${n})`, (m) => m.c3Stacks(n)]);
  for (const w of [0, 2, -1.5]) cases.push([`c3Boxes(${w})`, (m) => m.c3Boxes(w)]);
  for (const n of [0, 1, 7, 30]) cases.push([`c3TreeNodes(${n})`, (m) => m.c3TreeNodes(n)]);
  for (const n of [0, 1, 4, 9]) cases.push([`c3Series(${n})`, (m) => m.c3Series(n)]);
  for (const xs of [[], ['a'], ['a', 'b', 'a', 'c', 'b', 'a'], ['', '\uD800', '😀', '']]) cases.push([`c3Frequencies(${desc(xs)})`, (m) => m.c3Frequencies(xs)]);
  for (const n of [1, 2, 5]) cases.push([`c3CyclicGraph(${n})`, (m) => m.c3CyclicGraph(n)]);
  for (const n of [1, 3, 200000]) cases.push([`c3LongString(${n})`, (m) => m.c3LongString(n)]);
  for (const xs of [[], ['a'], ['a', 'b', 'a']]) cases.push([`c3Records(${desc(xs)})`, (m) => m.c3Records(xs)]);
  for (const n of [0, 1, 3, 6]) cases.push([`c3Queues(${n})`, (m) => m.c3Queues(n)]);
  for (const k of [0, 2, -1.25, NaN]) cases.push([`c3SuperAssign(${desc(k)})`, (m) => m.c3SuperAssign(k)]);
  for (const [n, f] of cases) testCase(A, n, () => f(c3N), () => f(c3J));
  // Repeated: cycles are broken at the end of each call (memory does not grow without bound, no hangs).
  testCase(A, 'c3CyclicGraph(5) x2000', () => { let s = 0; for (let i = 0; i < 2000; i++) s += c3N.c3CyclicGraph(5); return s; }, () => { let s = 0; for (let i = 0; i < 2000; i++) s += c3J.c3CyclicGraph(5); return s; });
  cost(A, 'c3Stacks(12) (per call)', 1000, () => { for (let i = 0; i < 1000; i++) c3N.c3Stacks(12); }, () => { for (let i = 0; i < 1000; i++) c3J.c3Stacks(12); });
}

// ---- Intl and the locale-dependent methods ----
const IN_LANGUAGES = ['es-ES', 'pt-PT', 'en-US', 'ar-EG', 'ja-JP', 'de-CH', 'tr-TR', 'zh-Hans-CN', 'hi-IN', 'fr-CA', 'he-IL', 'en'];
const IN_WORDS = ['b', 'a', 'C', 'á', 'ñ', 'n', 'o', 'ä', 'z', 'Ö', 'co', 'ch', 'Ärger', 'Zebra', 'éclair', 'eclair', 'item10', 'item9', '', 'a-b', 'ab', '日本', 'にほん', 'عربي', '😀', '\ud800'];
function inWords(n: number): string[] {
  const r = lcg(66);
  const letters = 'aábcçdeéfghiíjklmnñoóöpqrsßtuúüvwxyzAÁBÇEÉÖZ ';
  const xs: string[] = [];
  for (let i = 0; i < n; i++) {
    let s = '';
    const len = 1 + Math.floor(r() * 8);
    for (let j = 0; j < len; j++) s += letters[Math.floor(r() * letters.length)];
    xs.push(s);
  }
  return xs;
}

function areaIntl() {
  const A = 'intl';
  const bits = (x: number) => { const f = new Float64Array([x]); const u = new Uint32Array(f.buffer); return u[1].toString(16) + u[0].toString(16).padStart(8, '0'); };
  const nanN = feN.feInvalid(new Date(0));
  log('nan', JSON.stringify({ NaN: bits(NaN), div: bits(0 / 0), neg: bits(-NaN), native: bits(nanN), sNaN: NaN.toLocaleString(), sNeg: (-NaN).toLocaleString(), sDiv: (0 / 0).toLocaleString(), sNative: nanN.toLocaleString(), sMath: Math.sqrt(-1).toLocaleString(), bMath: bits(Math.sqrt(-1)), sNum: Number('x').toLocaleString(), bNum: bits(Number('x')) }));
  log('locale', JSON.stringify({ default: new Intl.NumberFormat().resolvedOptions().locale, collator: new Intl.Collator().resolvedOptions().locale, sample: (1234.5).toLocaleString(), date: new Date(1.7e12).toLocaleString() }));
  for (const [x, c, d] of [[1234.567, 'EUR', 2], [-0.005, 'USD', 0], [1e21, 'JPY', 3], [NaN, 'GBP', 1], [-0, 'BRL', 2], [0.5, 'CHF', 2], [Infinity, 'EGP', 1]] as [number, string, number][]) {
    testCase(A, `inNumbers(${x},${c},${d})`, () => inN.inNumbers(x, c, d), () => inJ.inNumbers(x, c, d));
  }
  for (const loc of IN_LANGUAGES) {
    for (const [x, t] of [[1234567.891, 1.7e12], [-0.5, 0], [1e-7, -1e13]]) {
      testCase(A, `inInLanguage(${x},${t},${loc})`, () => inN.inInLanguage(x, t, loc), () => inJ.inInLanguage(x, t, loc));
    }
  }
  for (const t of [0, 1.7e12, -1e13, 951782400000, NaN]) {
    for (const z of ['UTC', 'Asia/Kolkata', 'America/St_Johns', 'Europe/Lisbon', 'Asia/Tokyo']) {
      testCase(A, `inDates(${t},${z})`, () => inN.inDates(t, z), () => inJ.inDates(t, z));
    }
  }
  for (const [a, b] of [['a', 'B'], ['ä', 'z'], ['résumé', 'resume'], ['item10', 'item9'], ['', 'a'], ['Å', 'Z'], ['\ud800', 'a'], ['日本', 'にほん'], ['ß', 'ss'], ['a', 'A'], ['عربي', 'abc']]) {
    testCase(A, `inCompare(${text(a)},${text(b)})`, () => inN.inCompare(a, b), () => inJ.inCompare(a, b));
  }
  for (const s of ['istanbul ÇİĞ', 'IXJ̃', 'straße ǅ', 'ﬃ', 'ΌΣΟΣ όσος', '', 'Iı İi']) {
    testCase(A, `inUppercase(${text(s)})`, () => inN.inUppercase(s), () => inJ.inUppercase(s));
  }
  testCase(A, 'inSort', () => inN.inSort(IN_WORDS), () => inJ.inSort(IN_WORDS));
  const many = inWords(500);
  testCase(A, 'inSort 500', () => inN.inSort(many), () => inJ.inSort(many));
  for (const [n, x] of [['NaN', NaN], ['Math.sqrt(-1)', Math.sqrt(-1)], ['-Math.sqrt(-1)', -Math.sqrt(-1)], ['1.5', 1.5]] as [string, number][]) {
    testCase(A, `inSignNaN(${n})`, () => inN.inSignNaN(x), () => inJ.inSignNaN(x));
  }
  testCase(A, 'inErrors', () => inN.inErrors(), () => inJ.inErrors());
  for (const d of [1, 20, 21, 200, -1]) testCase(A, `inThrows(${d}) uncaught`, () => inN.inThrows(d), () => inJ.inThrows(d));
  for (const l of ['en', 'xx_YY!', '', 'de-CH-u-co-phonebk']) testCase(A, `inThrowsLanguage(${text(l)})`, () => inN.inThrowsLanguage(l), () => inJ.inThrowsLanguage(l));
  testCase(A, 'inPrices', () => inN.inPrices([1, 1234.5, -7, 0.4999]), () => inJ.inPrices([1, 1234.5, -7, 0.4999]));
  testCase(A, 'inPrices empty', () => inN.inPrices([]), () => inJ.inPrices([]));
  testCase(A, 'inNonNullLocale(1)', () => inN.inNonNullLocale(1), () => inJ.inNonNullLocale(1));
  testCase(A, 'inNonNullLocale(2)', () => inN.inNonNullLocale(2), () => inJ.inNonNullLocale(2));
  testCase(A, 'inMeasureFormat(1000)', () => inN.inMeasureFormat(1000), () => inJ.inMeasureFormat(1000));
  testCase(A, 'inMeasureToLocale(1000)', () => inN.inMeasureToLocale(1000), () => inJ.inMeasureToLocale(1000));
  const n = 2000;
  const ps = inWords(n);
  testCase(A, 'inMeasureCompare 2000', () => inN.inMeasureCompare(ps), () => inJ.inMeasureCompare(ps));
  testCase(A, 'inMeasureCollator 2000', () => inN.inMeasureCollator(ps), () => inJ.inMeasureCollator(ps));
  // Costs: per operation (format/toLocaleString) and per sorted element (about n·log2(n) ≈ 11 comparisons each).
  cost(A, 'NumberFormat#format (per op, one object)', n, () => inN.inMeasureFormat(n), () => inJ.inMeasureFormat(n));
  cost(A, "toLocaleString('de-DE') (per op)", n, () => inN.inMeasureToLocale(n), () => inJ.inMeasureToLocale(n));
  cost(A, 'sort with localeCompare (per element)', n, () => inN.inMeasureCompare(ps), () => inJ.inMeasureCompare(ps));
  cost(A, 'sort with Collator#compare (per element)', n, () => inN.inMeasureCollator(ps), () => inJ.inMeasureCollator(ps));
}

async function areaIntlAsync() {
  const A = 'intl';
  const a = (n: string, fN: () => Promise<Any>, fJ: () => Promise<Any>) => Promise.all([attemptA(fN), attemptA(fJ)]).then(([x, y]) => equal(A, n, descR(x), descR(y)));
  for (const [x, s] of [[1234567.5, 'é'], [-0, 'İ'], [NaN, '']] as [number, string][]) {
    await a(`inAsync(${x},${text(s)})`, () => inN.inAsync(x, s), () => inJ.inAsync(x, s));
  }
  for (const d of [1, 200]) await a(`inAsyncThrows(${d})`, () => inN.inAsyncThrows(d), () => inJ.inAsyncThrows(d));
  await a('inInParallel(0.5)', () => inN.inInParallel(0.5), () => inJ.inInParallel(0.5));
  // A date the caller changes right after the call: both versions format it with the time of the call.
  const date = async (m: Any) => { const d = new Date(1.7e12); const p = m.inDateAsync(d, 'Asia/Kolkata'); d.setTime(0); return [await p, d.getTime()]; };
  await a('inDateAsync (changed after the call)', () => date(inN), () => date(inJ));
  for (const loc of ['sv', 'de-CH', 'ja-JP', 'ar-EG']) await a(`inSortAsync(${loc})`, () => inN.inSortAsync(IN_WORDS, loc), () => inJ.inSortAsync(IN_WORDS, loc));
  // Many operations at once from several worker threads while the JS thread is busy: no deadlocks.
  const cap = (p: Promise<Any>) => Promise.race([p, wait(60_000).then(() => 'TIMEOUT')]);
  const many = async (m: Any) => {
    const ps = [0, 1, 2, 3, 4, 5, 6, 7].map(() => m.inMeasureFormatAsync(300));
    const t = performance.now();
    while (performance.now() - t < 100) { /* busy JS thread */ }
    return cap(Promise.all([...ps, m.inSortAsync(IN_WORDS, 'es'), m.inInParallel(3)]));
  };
  await a('8 async exports with 300 formats each + busy JS thread', () => many(inN), () => many(inJ));
  // Cost per operation from a worker thread (each goes to the JS thread and the worker thread waits).
  const n = 2000;
  for (let r = 0; r < 2; r++) await inN.inMeasureFormatAsync(50);
  const measure = async (f: () => Promise<Any>) => { const ts: number[] = []; for (let r = 0; r < 5; r++) { const t = performance.now(); await f(); ts.push(performance.now() - t); } return median(ts); };
  const msN = await measure(() => inN.inMeasureFormatAsync(n));
  const msJ = await measure(() => inJ.inMeasureFormatAsync(n));
  const r = { n, nativeMs: +msN.toFixed(3), jsMs: +msJ.toFixed(3), nativeNsPerElem: +((msN * 1e6) / n).toFixed(1), jsNsPerElem: +((msJ * 1e6) / n).toFixed(1) };
  costs[`${A}.NumberFormat#format from a worker thread (per op)`] = r;
  log('COST', A, 'NumberFormat#format from a worker thread (per op)', JSON.stringify(r));
  const g = await withTicks(() => inN.inMeasureFormatAsync(n));
  log('COST', A, 'worker-thread formats: longest JS-thread gap', JSON.stringify({ ms: g.ms, maxGapMs: g.maxGapMs, ticks: g.ticks }));
}

// ---- x! without a value, a[i]++ as a value, dates written back and in async ----
function areaLeftovers4() {
  const A = 'leftovers4';
  const cases: [string, (m: Any) => Any][] = [];
  for (const k of [1, 2]) {
    cases.push([`r4MapPush(${k})`, (m) => m.r4MapPush(k)], [`r4MapField(${k})`, (m) => m.r4MapField(k)], [`r4MapAssign(${k})`, (m) => m.r4MapAssign(k)]);
    cases.push([`r4Uncaught(${k})`, (m) => m.r4Uncaught(k)], [`r4UncaughtPush(${k})`, (m) => m.r4UncaughtPush(k)]);
  }
  for (const n of [0, 1, 2, 3]) cases.push([`r4Optionals(${n})`, (m) => m.r4Optionals(n)]);
  for (const [xs, i] of [[[1, 20], 0], [[1, 2], 0], [[1, 2], 5], [[], -1], [[3], -1]] as [number[], number][]) cases.push([`r4Find(${desc(xs)},${i})`, (m) => m.r4Find(xs, i)]);
  for (const n of [0, 1]) cases.push([`r4Instances(${n})`, (m) => m.r4Instances(n)]);
  for (const [xs, i] of [[[1, 2, 3], 1], [[0.5, NaN, -0], 0], [[Infinity, 1e308, -1], 1]] as [number[], number][]) cases.push([`r4List(${desc(xs)},${i})`, (m) => m.r4List(xs, i)]);
  for (const xs of [[1, 2], [2147483646, -2147483647], [-1, 0]]) cases.push([`r4Integers(${desc(xs)})`, (m) => m.r4Integers(xs)]);
  for (const x of [0, 126, 127, -128, -1]) cases.push([`r4Int8(${x})`, (m) => m.r4Int8(x)]);
  for (const x of [0, 254, 255, 254.5, -3, NaN]) cases.push([`r4Clamped(${x})`, (m) => m.r4Clamped(x)]);
  for (const x of [0, 16777216, 0.1, 3.4028234663852886e38, -0]) cases.push([`r4F32(${x})`, (m) => m.r4F32(x)]);
  for (const x of [0, 4294967295, 4294967294]) cases.push([`r4U32(${x})`, (m) => m.r4U32(x)]);
  cases.push(['r4Parameter', (m) => { const a = new Float64Array([1, 2, 3]); const r = m.r4Parameter(a, 1); return [desc(a), r]; }]);
  cases.push(['r4InRecord', (m) => { const r = { xs: [5, 6] }; const xs = r.xs; const v = m.r4InRecord(r); return [desc(r), v, r.xs === xs]; }]);
  // Dates written back: the same JS object in every place.
  cases.push(['r4Agenda', (m) => {
    const d0 = new Date(100); const d1 = new Date(200); const dd = new Date(300);
    const e0 = { name: 'a', when: d0 }; const es = [e0, { name: 'b', when: d1 }];
    const n = m.r4Agenda(es, dd);
    return [n, desc(es), es[0] === e0, es[0].when === d0, es[1].when === d0, es[3].when === dd, es[2].when instanceof Date, d1.getTime()];
  }]);
  cases.push(['r4Agenda empty', (m) => { const dd = new Date(300); const es: Any[] = []; const n = m.r4Agenda(es, dd); return [n, desc(es), es[1].when === dd]; }]);
  cases.push(['r4Rotate', (m) => {
    const a = new Date(1); const b = new Date(2); const c = new Date(3); const ds = [a, b, c];
    const r = m.r4Rotate(ds);
    return [desc(ds), ds[0] === c, ds[1] === b, ds[2] === a, ds[3] === ds[4], r === ds[3], ds.length];
  }]);
  cases.push(['r4Rotate one', (m) => { const a = new Date(1); const ds = [a]; const r = m.r4Rotate(ds); return [desc(ds), ds[0] === a, r === ds[2]]; }]);
  cases.push(['r4InMap', (m) => {
    const da = new Date(10); const db = new Date(20); const d = new Date(30); const mm = new Map([['a', da], ['b', db], ['c', da]]);
    m.r4InMap(mm, d);
    return [desc(mm), mm.get('a') === da, mm.get('c') === da, mm.get('d') === d, da.getTime(), db.getTime()];
  }]);
  for (const [n, f] of cases) testCase(A, n, () => f(r4N), () => f(r4J));
}

async function areaLeftovers4Async() {
  const A = 'leftovers4';
  const a = (n: string, fN: () => Promise<Any>, fJ: () => Promise<Any>) => Promise.all([attemptA(fN), attemptA(fJ)]).then(([x, y]) => equal(A, n, descR(x), descR(y)));
  for (const k of [1, 2]) await a(`r4UncaughtAsync(${k})`, () => r4N.r4UncaughtAsync(k), () => r4J.r4UncaughtAsync(k));
  const inside = async (m: Any) => { const d = new Date(1.7e12); const p = m.r4InsideOf(d, 5); d.setTime(0); const r = await p; return [desc(r), r === d, d.getTime()]; };
  await a('r4InsideOf (changed after the call)', () => inside(r4N), () => inside(r4J));
  await a('r4InsideOf(Invalid Date)', () => r4N.r4InsideOf(new Date(NaN), 1), () => r4J.r4InsideOf(new Date(NaN), 1));
  await a('r4OptionalAsync()', () => r4N.r4OptionalAsync(), () => r4J.r4OptionalAsync());
  await a('r4OptionalAsync(d)', () => r4N.r4OptionalAsync(new Date(42)), () => r4J.r4OptionalAsync(new Date(42)));
  for (const t of [0, 1711846800000, -2208988800000, NaN]) {
    const local = async (m: Any) => { const d = new Date(t); const p = m.r4LocalAsync(d); d.setTime(5); return p; };
    await a(`r4LocalAsync(${t})`, () => local(r4N), () => local(r4J));
  }
}


// ---- Fifth batch: exported classes (state between calls), imports between files, conveniences ----
const stGraph = (m: Any, name = ' streets ') =>
  new m.StGraph(Float64Array.of(0, 3, 3, 0, 10), Float64Array.of(0, 0, 4, 4, 10), Int32Array.of(0, 1, 1, 2, 2, 3, 3, 0), name);
const isTypeError = (n: string) => n.startsWith('throws TypeError(');

function areaState() {
  const A = 'state';
  const cases: [string, (m: Any) => Any][] = [
    ['create and methods', (m) => { const g = stGraph(m); const r = g.path(0, 2); return [g.size, g.name, g.neighbors(1), g.calls(), r, g.distance(r), g.calls(), m.stDegree(g, 0), g.calls()]; }],
    ['setter', (m) => { const g = stGraph(m); g.name = '  another  '; return [g.name, (g.name = 'x'), g.name]; }],
    ['no route (custom error)', (m) => { const g = stGraph(m); try { g.path(0, 4); return 'no'; } catch (e: Any) { return [desc(e), e instanceof m.StNoRoute, e instanceof Error, e.from, e.upTo, e.name, g.calls()]; } }],
    ['constructor throws RangeError', (m) => new m.StGraph(Float64Array.of(1), Float64Array.of(1, 2), new Int32Array(0), 'a')],
    ['constructor throws (edge outside)', (m) => stGraph(m).append(0, 9)],
    ['private method throws', (m) => { const g = stGraph(m); try { g.append(7, 0); } catch (e) { return [desc(e), g.neighbors(0)]; } return 'no'; }],
    ['output typed array', (m) => { const g = stGraph(m); const o = new Float64Array(2); g.coordinates(2, o); return o; }],
    ['written back', (m) => { const g = stGraph(m); g.neighbors(0); const ps = [{ node: 1, cost: 0 }, { node: 2, cost: 0 }]; const p0 = ps[0]; g.annotate(ps); return [ps, ps[0] === p0]; }],
    ['another instance as a parameter', (m) => { const g = stGraph(m); const h = stGraph(m, 'h'); const n = g.unite(h, 0, 2); return [n, h.neighbors(0), g.neighbors(0), g.same(h), g.same(g), h.same(h)]; }],
    ['the same instance twice', (m) => { const g = stGraph(m); return [g.unite(g, 1, 3), g.neighbors(1)]; }],
    ['optionals', (m) => { const g = stGraph(m); return [g.optional(1), g.optional(1, undefined, 2), g.optional(1, 2), g.optional(1, 2, undefined)]; }],
    ['state persists', (m) => { const g = stGraph(m); const r = g.path(0, 3); const a = g.distance(r); g.moves(3, 1, -2); g.moves(3, 0.5, 0.25); return [a, g.distance(r), g.calls()]; }],
    ['statics', (m) => [m.StGraph.VERSION, m.StGraph.LABEL, m.StGraph.name, m.StGraph.length]],
    ['prototype', (m) => {
      const P = m.StGraph.prototype;
      const names = Object.getOwnPropertyNames(P).sort();
      return names.map((k) => { const d = Object.getOwnPropertyDescriptor(P, k)!; return `${k}:${d.enumerable}:${typeof d.value === 'function' ? 'f' + d.value.length + d.value.name : ''}${d.get ? 'get' : ''}${d.set ? 'set' : ''}`; });
    }],
    ['identity and properties', (m) => { const g = stGraph(m); return [g instanceof m.StGraph, g.constructor === m.StGraph, Object.getPrototypeOf(g) === m.StGraph.prototype, Object.keys(g), JSON.stringify(g), desc({ ...g }), String(g), typeof g]; }],
    ['subclass JS', (m) => {
      class Mine extends m.StGraph {
        label = 'mine';
        twice(): number { return this.size * 2; }
        get name(): string { return 'mine:' + super.name; }
      }
      const g: Any = new (Mine as Any)(Float64Array.of(0, 1), Float64Array.of(0, 1), Int32Array.of(0, 1), 'q');
      return [g instanceof Mine, g instanceof m.StGraph, g.twice(), g.name, g.path(1, 0), m.stDegree(g, 0), Object.keys(g), g.same(g)];
    }],
    ['custom error in the constructor', (m) => { try { new m.StStrict(-2); return 'no'; } catch (e: Any) { return [desc(e), e instanceof m.StNoRoute, e.from, e.upTo]; } }],
    ['TypeError from a method', (m) => { const e = new m.StStrict(0); return [e.n, attempt(() => e.fails()).err?.constructor?.name, attempt(() => e.fails()).err?.message, new m.StStrict(3).fails()]; }],
    ['counter', (m) => { const c = new m.StCounter(); let r = 0; for (let i = 0; i < 1000; i++) r = c.sum(i * 0.5); return [r, c.value]; }],
    ['many instances', (m) => { const cs: Any[] = []; for (let i = 0; i < 5000; i++) { const c = new m.StCounter(); c.sum(i); cs.push(c); } let s = 0; for (const c of cs) s += c.sum(1); return s; }],
    ['block', (m) => [new m.StBlock(1000).total, new m.StBlock(0).total]],
    ['mesh: typed fields and borrows', (m) => {
      const ma = new m.StMesh(6);
      const ys = new Float64Array(6);
      const a = [ma.size, ma.product(), ma.weightOf(3), ma.raise(3, 2.5), ma.raise(3, -1), ma.weightOf(3), ma.summary(), m.stTotal(ma)];
      ma.copyYs(ys);
      return [a, ys, ma.product()];
    }],
    ['empty mesh', (m) => { const ma = new m.StMesh(0); return [ma.size, ma.product(), ma.summary()]; }],
    ['mesh index out of range', (m) => { const ma = new m.StMesh(2); return attempt(() => ma.weightOf(5)).err ? 'throws' : 'ok'; }],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(stN), () => f(stJ));

  // An object that is not a native instance: TypeError natively (in JS, TypeError only if it touches a #private).
  const foreign: [string, (m: Any) => Any][] = [
    ['method with {}', (m) => m.StGraph.prototype.neighbors.call({}, 1)],
    ['detached method', (m) => { const g = stGraph(m); const f = g.path; return f(0, 1); }],
    ['getter with {}', (m) => Object.getOwnPropertyDescriptor(m.StGraph.prototype, 'size')!.get!.call({})],
    ['instance of another class', (m) => stGraph(m).unite(new m.StCounter(), 0, 1)],
    ['plain object to an exported function', (m) => m.stDegree({ size: 3 }, 0)],
    ['instance of the JS class', (m) => stGraph(m).unite(stGraph(stJ), 0, 1)],
  ];
  for (const [n, f] of foreign) nativeOnly(A, n, descR(attempt(() => f(stN))), descR(attempt(() => f(stJ))), isTypeError);
  // Which one runs: the native methods are host functions.
  log('state native', String(stN.StGraph.prototype.path).includes('native code'), 'js', String(stJ.StGraph.prototype.path).includes('native code'));

  // Costs.
  const cN = new stN.StCounter();
  const cJ = new stJ.StCounter();
  const K = 100_000;
  cost(A, 'method call c.sum(x) (per call)', K, () => { for (let i = 0; i < K; i++) cN.sum(1); }, () => { for (let i = 0; i < K; i++) cJ.sum(1); });
  cost(A, 'exported fn stFlatSum(n, x) (per call)', K, () => { let n = 0; for (let i = 0; i < K; i++) n = stN.stFlatSum(n, 1); }, () => { let n = 0; for (let i = 0; i < K; i++) n = stJ.stFlatSum(n, 1); });
  const mesh = (m: Any) => { const n = 64; const xs = new Float64Array(n); const ys = new Float64Array(n); const ar: number[] = []; for (let i = 0; i < n; i++) { xs[i] = i % 8; ys[i] = Math.floor(i / 8); if (i % 8 < 7) ar.push(i, i + 1); if (i < 56) ar.push(i, i + 8); } return new m.StGraph(xs, ys, Int32Array.from(ar), 'm'); };
  const gN = mesh(stN);
  const gJ = mesh(stJ);
  testCase(A, 'BFS 64 nodes', () => gN.path(0, 63), () => gJ.path(0, 63));
  cost(A, 'BFS 64 nodes on kept state (per call)', 1000, () => { for (let i = 0; i < 1000; i++) gN.path(0, 63); }, () => { for (let i = 0; i < 1000; i++) gJ.path(0, 63); });
  cost(A, 'new StCounter() (per call)', 10_000, () => { for (let i = 0; i < 10_000; i++) new stN.StCounter(); }, () => { for (let i = 0; i < 10_000; i++) new stJ.StCounter(); });
}

/** Memory: 2 MB native blocks without references (phases to sample the process memory from outside). */
async function areaMemory() {
  const A = 'memory';
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const garbage = () => { let s = 0; for (let i = 0; i < 300; i++) { const a = new Array(20_000).fill(i); s += a.length; } return s; };
  log('MEM phase start', Date.now());
  await wait(1500);
  for (let round = 0; round < 4; round++) {
    let t = 0;
    for (let i = 0; i < 150; i++) t += new stN.StBlock(250_000).total; // 150 × 2 MB = 300 MB per round if nothing is freed
    log('MEM phase no-garbage', round, Date.now(), t);
    await wait(1500);
  }
  for (let round = 0; round < 4; round++) {
    let t = 0;
    for (let i = 0; i < 150; i++) {
      t += new stN.StBlock(250_000).total;
      if (i % 10 === 0) garbage();
    }
    stN.stFlatSum(0, 1); // one call: drains the queue of collected instances
    log('MEM phase with-garbage', round, Date.now(), t);
    await wait(1500);
  }
  log('MEM phase end', Date.now());
  area(A).ok++;
}

/**
 * Seventh batch (MODE=memory7): the memory of native state, with the process memory sampled from outside.
 * Phases: 2 MB blocks without JS garbage (the fifth batch: the GC only collects them if it knows their native size); 2 MB
 * instances that keep a function that keeps them (and a ring of instances), with and without JS garbage; cycles through
 * functions inside a call; and the cost of a call.
 */
async function areaMemory7() {
  const A = 'memory7';
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const garbage = () => { let s = 0; for (let i = 0; i < 300; i++) { const a = new Array(20_000).fill(i); s += a.length; } return s; };
  const usage = (m: Any) => { const o = new m.M7Listener(1000); const a = o.fire(); o.arm(); const b = o.fire(); const c = o.fire(); o.ring(10); return [a, b, c, o.ringLen(), o.total]; };
  testCase(A, 'M7Listener', () => usage(m7N), () => usage(m7J));
  testCase(A, 'm7Cycles(50)', () => m7N.m7Cycles(50), () => m7J.m7Cycles(50));
  const alive = new m7N.M7Listener(10);
  const aliveJ = new m7J.M7Listener(10);
  for (const o of [alive, aliveJ]) {
    o.arm();
    o.ring(5);
  }
  log('MEM7 phase start', Date.now());
  await wait(1500);
  for (let round = 0; round < 4; round++) {
    let t = 0;
    for (let i = 0; i < 150; i++) t += new stN.StBlock(250_000).total; // 150 × 2 MB = 300 MB per round if nothing is freed
    log('MEM7 phase blocks-no-garbage', round, Date.now(), t);
    await wait(1500);
  }
  const listener = () => { const o = new m7N.M7Listener(250_000); o.arm(); o.ring(10); return o.fire(); };
  for (let round = 0; round < 4; round++) {
    let t = 0;
    for (let i = 0; i < 150; i++) {
      t += listener();
      if (i % 10 === 0) garbage();
    }
    m7N.m7Nothing(0); // one call: drains the queue of collected instances
    log('MEM7 phase cycles-with-garbage', round, Date.now(), t);
    await wait(1500);
  }
  for (let round = 0; round < 4; round++) {
    let t = 0;
    for (let i = 0; i < 150; i++) t += listener();
    log('MEM7 phase cycles-no-garbage', round, Date.now(), t);
    await wait(1500);
  }
  for (let round = 0; round < 4; round++) {
    let t = 0;
    for (let i = 0; i < 50; i++) t += m7N.m7Cycles(200); // ~1.6 MB in cycles per call if they were not freed
    log('MEM7 phase cycles-in-call', round, Date.now(), t);
    await wait(1500);
  }
  testCase(A, 'kept instance still works', () => [alive.fire(), alive.fire(), alive.ringLen()], () => [aliveJ.fire(), aliveJ.fire(), aliveJ.ringLen()]);
  log('MEM7 phase end', Date.now());
  const K = 100_000;
  const cN = new stN.StCounter();
  const cJ = new stJ.StCounter();
  cost(A, 'method call c.sum(x) (per call)', K, () => { for (let i = 0; i < K; i++) cN.sum(1); }, () => { for (let i = 0; i < K; i++) cJ.sum(1); });
  cost(A, 'exported fn stFlatSum(n, x) (per call)', K, () => { let n = 0; for (let i = 0; i < K; i++) n = stN.stFlatSum(n, 1); }, () => { let n = 0; for (let i = 0; i < K; i++) n = stJ.stFlatSum(n, 1); });
  const bigN = new stN.StBlock(250_000);
  const bigJ = new stJ.StBlock(250_000);
  cost(A, 'getter on a 2 MB instance b.total (per call, sums 250,000)', 100, () => { for (let i = 0; i < 100; i++) bigN.total; }, () => { for (let i = 0; i < 100; i++) bigJ.total; });
  const oN = new m7N.M7Listener(10);
  const oJ = new m7J.M7Listener(10);
  oN.arm();
  oJ.arm();
  cost(A, 'method call through a kept closure o.fire() (per call)', K, () => { for (let i = 0; i < K; i++) oN.fire(); }, () => { for (let i = 0; i < K; i++) oJ.fire(); });
  cost(A, 'new M7Listener(10) + arm() (per instance)', 10_000, () => { for (let i = 0; i < 10_000; i++) new m7N.M7Listener(10).arm(); }, () => { for (let i = 0; i < 10_000; i++) new m7J.M7Listener(10).arm(); });
  cost(A, 'm7Cycles(100): 100 cycles through closures freed per call (per cycle)', 100, () => m7N.m7Cycles(100), () => m7J.m7Cycles(100));
}

function areaModules() {
  const A = 'modules';
  const lats = Float64Array.of(40.28, 40.281, 40.2795, 40.27, 40.2683);
  const lons = Float64Array.of(-7.5, -7.503, -7.505, -7.51, -7.4999);
  const cases: [string, (g: Any, r: Any) => Any][] = [
    ['g5Haversine', (g) => g.g5Haversine({ lat: 40.28, lon: -7.5 }, { lat: 41.15, lon: -8.61 })],
    ['G5_RADIO', (g) => g.G5_RADIO],
    ['r5Length', (_g, r) => r.r5Length(lats, lons)],
    ['r5Legs', (_g, r) => r.r5Legs(lats, lons)],
    ['r5Diagonal', (_g, r) => r.r5Diagonal({ min: { lat: 0, lon: 0 }, max: { lat: 1, lon: 1 } })],
    ['r5Double (in place, from another file)', (_g, r) => { const v = Float64Array.of(1, -0.5, 3); r.r5Double(v); return v; }],
    ['r5Move (written back, from another file)', (_g, r) => { const ps = [{ lat: 1, lon: 2 }, { lat: 3, lon: 4 }]; const p1 = ps[1]; const n = r.r5Move(ps); return [n, ps, ps[1] === p1]; }],
    ['r5RootOrMinus', (_g, r) => [r.r5RootOrMinus(9), r.r5RootOrMinus(-1)]],
    ['r5RootThrows (error from another file)', (_g, r) => r.r5RootThrows(-4)],
    ['r5RadLocal (helper with the same name)', (_g, r) => r.r5RadLocal(3)],
    ['r5Radio (constant imported renamed)', (_g, r) => r.r5Radio()],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(g5N, r5N), () => f(g5J, r5J));
  const xs = Float64Array.from({ length: 10_000 }, (_, i) => 40 + i * 1e-4);
  const ys = Float64Array.from({ length: 10_000 }, (_, i) => -7.5 - i * 1e-4);
  cost(A, 'r5Length 10k points (per point)', 10_000, () => r5N.r5Length(xs, ys), () => r5J.r5Length(xs, ys));
}

function areaConveniences() {
  const A = 'conveniences';
  const p = { id: 7, name: 'Plaça', lat: 40.28, lon: -7.5 };
  const pz = { id: 7, name: 'Plaça', lat: 40.28, lon: -7.5, zone: 3 };
  const rows = () => [{ id: 1, total: 0, pts: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }, { id: 2, total: 0, pts: [] }, { id: 3, total: 9, pts: [{ x: -1, y: 5 }] }];
  const cases: [string, (m: Any) => Any][] = [
    ['cmScale', (m) => m.cmScale(1.5)],
    ['cmShadow', (m) => m.cmShadow(2)],
    ['cmCount', (m) => m.cmCount()],
    ['cmTable', (m) => m.cmTable()],
    ['cmGreeting', (m) => m.cmGreeting(-3)],
    ['cmClassify', (m) => [4, -3, 0].map((k) => m.cmClassify(k))],
    ['cmByDefault', (m) => [m.cmByDefault(), m.cmByDefault(1), m.cmByDefault(undefined)]],
    ['cmOdd', (m) => m.cmOdd()],
    ['cmMeasure', (m) => m.cmMeasure(0.25)],
    ['CM_NAME', (m) => m.CM_NAME],
    ['cmSum', (m) => m.cmSum(p)],
    ['cmZone', (m) => [m.cmZone(p), m.cmZone(pz), m.cmZone({ ...p, zone: undefined })]],
    ['cmLabel', (m) => m.cmLabel(p)],
    ['cmFirst', (m) => m.cmFirst([1, 2, 3, 4])],
    ['cmWithDefault', (m) => [m.cmWithDefault([1]), m.cmWithDefault([1, 2])]],
    ['cmTypedArrays', (m) => m.cmTypedArrays(Float64Array.of(2, 3))],
    ['cmTraverse', (m) => m.cmTraverse([p, pz, { ...pz, lat: -1 }])],
    ['cmPairs', (m) => m.cmPairs([[1, 2], [5, 3], [0.5, 0.25]])],
    ['cmCenter (Readonly)', (m) => m.cmCenter([p, pz])],
    ['cmUnnamed (Omit)', (m) => m.cmUnnamed(pz)],
    ['cmApply (Partial)', (m) => [m.cmApply({ lat: 1, lon: 2 }, {}), m.cmApply({ lat: 1, lon: 2 }, { lon: 5 }), m.cmApply({ lat: 1, lon: 2 }, { lat: undefined, lon: 0 })]],
    ['cmSummary', (m) => m.cmSummary({ name: 'ñ', xs: Float64Array.of(1, 2, 3), marks: Uint8Array.of(2, 0) })],
    ['cmSummary (view of another buffer)', (m) => { const b = new Float64Array(10).map((_, i) => i); return m.cmSummary({ name: 'v', xs: b.subarray(3, 6), marks: new Uint8Array(0) }); }],
    ['cmCreate', (m) => m.cmCreate(5)],
    ['cmScaled', (m) => { const s = { name: 'a', xs: Float64Array.of(1, 2), marks: Uint8Array.of(9) }; const r = m.cmScaled(s, 3); return [r, s, r.xs === s.xs, r.marks === s.marks]; }],
    ['cmLayers', (m) => m.cmLayers(3)],
    ['cmWeights', (m) => m.cmWeights([{ weight: Float32Array.of(0.1, 0.2), ids: Int32Array.of(1, -5) }])],
    ['cmCloses (borrow that changes)', (m) => { const f = rows(); const p0 = f[0].pts[1]; const r = m.cmCloses(f); return [r, f, f[0].pts[1] === p0]; }],
    ['cmRead (borrow that reads)', (m) => [m.cmRead(rows(), 0), m.cmRead(rows(), 1)]],
    ['cmBorrowedMap', (m) => m.cmBorrowedMap(4)],
    ['cmDifferences (a[i - 1] in i32)', (m) => m.cmDifferences(Int32Array.of(5, 2147483647, -2147483648, 0, 7))],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(cmN), () => f(cmJ));
}

// ---- Sixth batch: number and truthiness, unions/literals/tuples, closures, platform functions, JSON ----
const NUMS6 = [0, -0, 1, -1, 1.5, -2.5, 3, 7, 1e300, -1e-300, 2 ** 31, -(2 ** 31) - 1, 2 ** 53 + 2, NaN, Infinity, -Infinity];

function areaNumber6() {
  const A = 'number6';
  const lists = [[], [1], [1, 2.5, -3, 0.1], [5, 4, 3, 2, 1, -0, NaN], NUMS6];
  const f64s = (xs: number[]) => Float64Array.from(xs);
  for (const xs of lists) {
    const k = desc(xs);
    const c = (n: string, f: (m: Any) => Any) => testCase(A, `${n}(${k})`, () => f(n6N), () => f(n6J));
    c('n6Sum', (m) => m.n6Sum(f64s(xs)));
    c('n6SumList', (m) => m.n6SumList(xs));
    c('n6Mean', (m) => m.n6Mean(xs));
    c('n6Invert', (m) => m.n6Invert(f64s(xs)));
    c('n6Steps', (m) => m.n6Steps(f64s(xs)));
    c('n6Nested', (m) => m.n6Nested(xs));
    c('n6Count', (m) => m.n6Count(xs));
    c('n6Accumulate', (m) => m.n6Accumulate(xs));
    if (xs.length) c('n6Last', (m) => m.n6Last(xs));
    if (xs.length) c('n6Generics', (m) => m.n6Generics(xs, Int32Array.from([3, -4])));
    c('n6Read', (m) => [0, 1, 1.5, -1, -0, 3, 1e10, NaN].map((i) => m.n6Read(xs, i)));
    c('n6Near2to53', (m) => m.n6Near2to53(f64s(xs)));
    c('n6NearMinus2to53', (m) => m.n6NearMinus2to53(f64s(xs)));
    c('n6Turns', (m) => m.n6Turns(f64s(xs)));
    c('n6Mixed', (m) => m.n6Mixed(f64s(xs)));
  }
  testCase(A, 'n6Count(0,-0,NaN)', () => n6N.n6Count([0, -0, 0, NaN, NaN, 1]), () => n6J.n6Count([0, -0, 0, NaN, NaN, 1]));
  testCase(A, 'n6Counter', () => [0, 1, 2, 7, 7.5, -3, NaN].map((n) => n6N.n6Counter(n)), () => [0, 1, 2, 7, 7.5, -3, NaN].map((n) => n6J.n6Counter(n)));
  for (const a of NUMS6) {
    const c = (n: string, f: (m: Any) => Any) => testCase(A, `${n}(${desc(a)})`, () => f(n6N), () => f(n6J));
    c('n6Negative/Bits/Compound/CompoundArr/Zero', (m) => [m.n6Negative(a), m.n6Bits(a), m.n6Compound(a), m.n6CompoundArr(a), m.n6Zero(a)]);
    c('n6Arithmetic/Rest/Divide', (m) => [0, -0, 2, -3, 0.5, NaN, Infinity].map((b) => [m.n6Arithmetic(a, b), m.n6Remainder(a, b), m.n6Divide(a, b)]));
  }
  for (const [x, y] of [[0, -0], [2147483647, 2147483647], [-2147483648, 1], [-7, 3], [0, 0]]) testCase(A, `n6Integers(${x},${y})`, () => n6N.n6Integers(Int32Array.from([x, y])), () => n6J.n6Integers(Int32Array.from([x, y])));
  for (const s of ['', 'a', 'hello, world', 'ünïcödé 😀'.repeat(20)]) testCase(A, `n6Hash/LastLetter(${shortFmt(desc(s), 30)})`, () => [n6N.n6Hash(s), n6N.n6LastLetter(s)], () => [n6J.n6Hash(s), n6J.n6LastLetter(s)]);
  const pts = [[0, 0], [3, 4], [3, 4.5], [-1, NaN]];
  for (const n of [0, 1, 3, 4]) testCase(A, `n6Distance(${n})`, () => n6N.n6Distance(pts.slice(0, n).map(([x, y]) => ({ x, y }))), () => n6J.n6Distance(pts.slice(0, n).map(([x, y]) => ({ x, y }))));
  testCase(A, 'n6TwoValues', () => n6N.n6TwoValues({ x: 1.5, y: -2 }), () => n6J.n6TwoValues({ x: 1.5, y: -2 }));

  // Truthiness (ToBoolean) and || && ! on numbers, strings and optionals.
  const V = 'truthiness6';
  const NUMS = [0, -0, NaN, 1, -1, 0.5, Infinity, -Infinity];
  const STRS = ['', 'a', '0', ' '];
  const all = (m: Any) => {
    const out: Any[] = [];
    for (const a of NUMS) {
      out.push(m.v6IfNumber(a));
      for (const b of NUMS) out.push(m.v6OrNumber(a, b), m.v6AndNumber(a, b));
      for (const o of [undefined, ...NUMS]) {
        out.push(m.v6OrOptional(o, a), m.v6AndOptional(o, a));
        for (const s of STRS) out.push(m.v6Conditions(a, s, o));
      }
      out.push(m.v6Short(a, Float64Array.from([7, 9])));
    }
    out.push(m.v6IfOptional(undefined), ...NUMS.map((a) => m.v6IfOptional(a)));
    out.push(...[0, 1, -1, 2147483647].map((x) => m.v6IfInteger(x)));
    for (const s of STRS) {
      out.push(m.v6NotString(s));
      for (const t of STRS) out.push(m.v6OrString(s, t), m.v6AndString(s, t));
    }
    for (const s of [null, ...STRS]) out.push(m.v6OrOptionalString(s, 'd'));
    for (const s of [undefined, ...STRS]) out.push(m.v6IfOptionalString(s));
    for (const s of [undefined, ...STRS, 'abc']) out.push(m.v6Long(s));
    out.push(m.v6Any(undefined), m.v6Any([]), m.v6Any([0]), m.v6While(Int32Array.from([3, 4, 0, 5])));
    for (const ws of [[], ['a'], ['a', 'b', 'a', 'c', 'a']]) out.push(m.v6Count(ws), m.v6CountI32(ws));
    return out;
  };
  // One case per result, so that a difference tells which one.
  const rN = attempt(() => all(v6N));
  const rJ = attempt(() => all(v6J));
  if ('err' in rN || 'err' in rJ) equal(V, 'all', descR(rN), descR(rJ));
  else rJ.ok.forEach((x: Any, i: number) => equal(V, `#${i}`, desc(rN.ok[i]), desc(x)));
  for (const k of [0, 1, 2, 3, 4, 5, 6]) testCase(V, `un6WithNumber/Truthiness(${k})`, () => [un6N.un6WithNumber(k), un6N.un6Truthiness(k)], () => [un6J.un6WithNumber(k), un6J.un6Truthiness(k)]);
  // An index that is not an element's (-1, 2.5, NaN): undefined in JS and, since `a[i] ?? d` out of range behaves as
  // in JS, natively too; before it was a panic (the documented difference of the sixth batch).
  for (const k of [-1, 2.5, NaN]) testCase(V, `un6Truthiness(${k}) out of range`, () => un6N.un6Truthiness(k), () => un6J.un6Truthiness(k));

  // Index loops: number against i32 (and against Hermes).
  const a = Float64Array.from({ length: 100_000 }, (_, i) => (i % 7) * 0.5);
  const l = Array.from(a);
  testCase(A, 'x6Laps number = i32', () => [x6N.x6LapsNumber(a, 3), x6N.x6LapsI32(a, 3), x6N.x6DifferencesNumber(l, 3), x6N.x6DifferencesI32(l, 3)], () => [x6J.x6LapsNumber(a, 3), x6J.x6LapsI32(a, 3), x6J.x6DifferencesNumber(l, 3), x6J.x6DifferencesI32(l, 3)]);
  cost(A, 'index loop Float64Array, number (per element)', 100_000 * 50, () => x6N.x6LapsNumber(a, 50), () => x6J.x6LapsNumber(a, 50));
  cost(A, 'index loop Float64Array, i32 (per element)', 100_000 * 50, () => x6N.x6LapsI32(a, 50), () => x6J.x6LapsI32(a, 50));
  cost(A, 'a[i] - a[i - 1] on number[], number (per element)', 100_000 * 50, () => x6N.x6DifferencesNumber(l, 50), () => x6J.x6DifferencesNumber(l, 50));
  cost(A, 'a[i] - a[i - 1] on f64[], i32 (per element)', 100_000 * 50, () => x6N.x6DifferencesI32(l, 50), () => x6J.x6DifferencesI32(l, 50));
}

async function areaUnions6() {
  const A = 'unions6';
  for (const k of [0, 1, 2, 3]) testCase(A, `u6Modes(${k})`, () => u6N.u6Modes(k), () => u6J.u6Modes(k));
  for (const m of ['bus', 'train', 'walk'] as Any[]) testCase(A, `u6Change(${m})`, () => u6N.u6Change(m), () => u6J.u6Change(m));
  for (const s of [1, -1] as Any[]) testCase(A, `u6Direction(${s})`, () => [u6N.u6Direction(s, 2.5), u6N.u6Direction(s, -0)], () => [u6J.u6Direction(s, 2.5), u6J.u6Direction(s, -0)]);
  for (const n of [0, 1, 3, 7]) testCase(A, `u6Legs(${n})`, () => u6N.u6Legs(n), () => u6J.u6Legs(n));
  for (const dx of [0, 1.5, -0, NaN]) testCase(A, `u6Figures(${dx})`, () => u6N.u6Figures(dx), () => u6J.u6Figures(dx));
  for (const k of [-1, 0, 1, 2]) testCase(A, `u6Combined/InClasses(${k})`, () => [u6N.u6Combined(k), u6N.u6InClasses(k)], () => [u6J.u6Combined(k), u6J.u6InClasses(k)]);
  for (const n of [0, 1, 4]) testCase(A, `tu6Points/Entries/Cells(${n})`, () => [tu6N.tu6Points(n), tu6N.tu6Entries(n), tu6N.tu6Cells(n)], () => [tu6J.tu6Points(n), tu6J.tu6Entries(n), tu6J.tu6Cells(n)]);

  // The boundary (the scenario of tests/unions.test.ts): parameters, results, fields, elements, Map, optionals.
  const create = (m: Any, k: number) => m.uf6Create(k);
  const cases: [string, (m: Any) => Any][] = [
    ['uf6Speed/Next', (m) => ['bus', 'train', 'walk'].map((x) => [m.uf6Speed(x), m.uf6Next(x)])],
    ['uf6List', (m) => m.uf6List(['walk', 'bus'])],
    ['uf6Direction', (m) => [m.uf6Direction(1, 2.5), m.uf6Direction(-1, 2.5), m.uf6Direction(-1, 0)]],
    ['uf6Describe/Maybe', (m) => [{ kind: 'stop', id: 3, name: 'Sé' }, { kind: 'walk', meters: 12.5 }, { kind: 'none' }].map((t) => [m.uf6Describe(t), m.uf6Maybe(t)])],
    ['uf6Maybe(undefined)', (m) => [m.uf6Maybe(undefined), m.uf6Maybe()]],
    ['uf6Create (result: keys and values)', (m) => [0, 1, 2].map((k) => [create(m, k), Object.keys(create(m, k)).join()])],
    ['uf6Reverse (elements)', (m) => m.uf6Reverse([create(m, 0), create(m, 1), create(m, 2), { kind: 'walk', meters: 1 }])],
    ['uf6ByKey (Map values)', (m) => m.uf6ByKey(new Map([['a', create(m, 1)], ['b', { kind: 'none' }]]))],
    ['uf6Sum/Pair (tuples)', (m) => [m.uf6Sum([1.5, 2]), m.uf6Pair(3), Array.isArray(m.uf6Pair(1)), m.uf6Pair(-0).length]],
    ['uf6Stop (fields: literal and tuple)', (m) => m.uf6Stop({ name: 'center', mode: 'walk', pos: [40.2, -7.5] })],
    ['uf6Pairs (tuples in an array)', (m) => m.uf6Pairs(3)],
    ['uf6Fixed/MakeFixed/Zero', (m) => [m.uf6Fixed({ typ: 'fixed', v: 4 }), m.uf6MakeFixed(2), m.uf6Zero({ c: 0, x: 1 })]],
    ['uf6Half (number and 1 | -1)', (m) => [m.uf6Half([3, -0.5], -1), m.uf6Half([-0, 1e300], 1)]],
  ];
  for (const [n, f] of cases) testCase(A, n, () => f(uf6N), () => f(uf6J));
  equal(A, 'uf6Register console', consoleSync(() => { uf6N.uf6Register({ kind: 'stop', id: 9, name: 'x' }, 'train'); uf6N.uf6Register({ kind: 'none' }, 'bus'); }), consoleSync(() => { uf6J.uf6Register({ kind: 'stop', id: 9, name: 'x' }, 'train'); uf6J.uf6Register({ kind: 'none' }, 'bus'); }));
  // Outside the type: the bridge throws an Error (in JS, TypeScript cannot prevent it at run time).
  const outside: [string, () => Any, () => Any][] = [
    ['speed("car")', () => (uf6N.uf6Speed as Any)('car'), () => (uf6J.uf6Speed as Any)('car')],
    ['direction(2)', () => (uf6N.uf6Direction as Any)(2, 1), () => (uf6J.uf6Direction as Any)(2, 1)],
    ['describe({kind:"fly"})', () => (uf6N.uf6Describe as Any)({ kind: 'fly' }), () => (uf6J.uf6Describe as Any)({ kind: 'fly' })],
    ['describe({kind:"walk"}) without meters', () => (uf6N.uf6Describe as Any)({ kind: 'walk' }), () => (uf6J.uf6Describe as Any)({ kind: 'walk' })],
    ['sum([1,2,3])', () => (uf6N.uf6Sum as Any)([1, 2, 3]), () => (uf6J.uf6Sum as Any)([1, 2, 3])],
    ['sum([1])', () => (uf6N.uf6Sum as Any)([1]), () => (uf6J.uf6Sum as Any)([1])],
    ['fixed({typ:"other"})', () => (uf6N.uf6Fixed as Any)({ typ: 'other', v: 1 }), () => (uf6J.uf6Fixed as Any)({ typ: 'other', v: 1 })],
    ['list(["bus","tram"])', () => (uf6N.uf6List as Any)(['bus', 'tram']), () => (uf6J.uf6List as Any)(['bus', 'tram'])],
    ['zero({c:-0})', () => (uf6N.uf6Zero as Any)({ c: -0, x: 1 }), () => (uf6J.uf6Zero as Any)({ c: -0, x: 1 })],
    ['half([1,2], 2)', () => (uf6N.uf6Half as Any)([1, 2], 2), () => (uf6J.uf6Half as Any)([1, 2], 2)],
    ['list(["bus\\0"])', () => (uf6N.uf6List as Any)(['bus\0']), () => (uf6J.uf6List as Any)(['bus\0'])],
    ['stop({pos:[1]})', () => (uf6N.uf6Stop as Any)({ name: 'a', mode: 'bus', pos: [1] }), () => (uf6J.uf6Stop as Any)({ name: 'a', mode: 'bus', pos: [1] })],
    ['byKey(Map with kind "x")', () => (uf6N.uf6ByKey as Any)(new Map([['a', { kind: 'x' }]])), () => (uf6J.uf6ByKey as Any)(new Map([['a', { kind: 'x' }]]))],
  ];
  for (const [n, fN, fJ] of outside) nativeOnly(A, `outside the type: ${n}`, descR(attempt(fN)), descR(attempt(fJ)), (s) => s.startsWith('throws Error('));
  // async: union and tuple parameter, union result.
  for (const [t, p] of [[{ kind: 'walk', meters: 2 }, [1, 0]], [{ kind: 'stop', id: 1, name: 'a' }, [0, 0]], [{ kind: 'none' }, [-0, 1]]] as Any[]) {
    equal(A, `uf6Async(${desc(t)})`, descR(await attemptA(() => uf6N.uf6Async(t, p))), descR(await attemptA(() => uf6J.uf6Async(t, p))));
  }
  const r = descR(await attemptA(() => (uf6N.uf6Async as Any)({ kind: 'bike' }, [1, 2])));
  nativeOnly(A, 'uf6Async outside the type (promise rejected)', r, '(JS continues)', (s) => s.startsWith('throws Error('));
  const r2 = descR(await attemptA(() => (uf6N.uf6Async as Any)({ kind: 'none' }, [1, 2, 3])));
  nativeOnly(A, 'uf6Async tuple of 3 (promise rejected)', r2, '(JS continues)', (s) => s.startsWith('throws Error('));
}

async function areaClosures6() {
  const A = 'closures6';
  for (const [a, n, s] of [[0, 0, ''], [1.5, 3, 'ab'], [NaN, 7, 'x'], [-0, 12, '😀'], [-2, 1, 'z']] as [number, number, string][]) {
    const cases: [string, (m: Any) => Any][] = [
      ['k6Locales', (m) => m.k6Locales(a, n, s)],
      ['k6Hoisted', (m) => m.k6Hoisted(n)],
      ['k6Recursion', (m) => m.k6Recursion(n)],
      ['k6Nested', (m) => m.k6Nested(a)],
      ['k6Shadows', (m) => m.k6Shadows(a)],
      ['k6Callbacks', (m) => m.k6Callbacks(new Float64Array([a, 1, n, -3]), a)],
      ['k6Objects', (m) => m.k6Objects(n)],
      ['k6Methods', (m) => m.k6Methods(a)],
      ['k6Errors', (m) => m.k6Errors(a)],
      ['k6Iterations', (m) => m.k6Iterations(n)],
      ['k6Values', (m) => m.k6Values(a, s)],
      ['k6State', (m) => m.k6State(a, n)],
      ['k6InLoop', (m) => m.k6InLoop(n)],
      ['k6Edges', (m) => m.k6Edges(a)],
      ['k6Generics', (m) => m.k6Generics(a, s)],
      ['k6CompoundOrder', (m) => m.k6CompoundOrder(a)],
      ['k6Shared', (m) => m.k6Shared(a)],
      ['k6Shared2', (m) => m.k6Shared2(a)],
      ['k6WithNumber', (m) => m.k6WithNumber(a)],
      ['k6Optionals', (m) => m.k6Optionals(a)],
    ];
    // A comparator that returns NaN is inconsistent: each engine sorts its own way (documented difference on the host).
    if (!Number.isNaN(a)) cases.push(['k6Comparators', (m) => m.k6Comparators(a)]);
    for (const [nm, f] of cases) testCase(A, `${nm}(${desc(a)}, ${n}, ${desc(s)})`, () => f(k6N), () => f(k6J));
    equal(A, `k6Async(${desc(a)})`, descR(await attemptA(() => k6N.k6Async(a))), descR(await attemptA(() => k6J.k6Async(a))));
  }
  // Functions do not cross JSI: no export receives or returns a function (TSN116 at compile time).
  const exportsK6 = Object.keys(k6N).filter((k) => typeof (k6N as Any)[k] === 'function');
  equal(A, 'closures6 exports are native', String(exportsK6.every((k) => (globalThis as Any).__xtr?.[k] === (k6N as Any)[k])), 'true');
}

// Platform: upper case, lower case and normalize with the function Hermes calls; local time with its cache.
const TEXTS6 = ['abc', 'ñandú Σ', 'ΑΣ Α', 'İstanbul ß ﬃ ǅ', '한국어 ｶﾞ ①', '\uD800x😀', ''];
async function areaPlatform6() {
  const A = 'platform6';
  // Every code point, in blocks of 0x10000 (the lines that change).
  let lines = 0;
  for (let b = 0; b < 0x110000; b += 0x10000) {
    const n = attempt(() => p6N.p6Points(b, b + 0x10000));
    const j = attempt(() => p6J.p6Points(b, b + 0x10000));
    if ('ok' in j) lines += j.ok.length;
    equal(A, `p6Points(0x${b.toString(16)}…)`, 'ok' in n ? `${n.ok.length} ${n.ok.join('\n')}` : descR(n), 'ok' in j ? `${j.ok.length} ${j.ok.join('\n')}` : descR(j));
  }
  log('PLATFORM lines of code points that change', lines);
  const tN = attempt(() => p6N.p6Strings());
  const tJ = attempt(() => p6J.p6Strings());
  if ('ok' in tN && 'ok' in tJ) tJ.ok.forEach((x: string, i: number) => equal(A, `p6Strings #${i}`, tN.ok[i], x));
  else equal(A, 'p6Strings', descR(tN), descR(tJ));
  for (const f of ['X', 'nfc', '', 'NFC', 'NFKD']) testCase(A, `p6BadShape(${desc(f)})`, () => p6N.p6BadShape(f), () => p6J.p6BadShape(f));
  for (const t of ['abc', 'ñandú', 'x'.repeat(100), ...TEXTS6]) testCase(A, `p6InPlace/Uppercase(${shortFmt(desc(t), 30)})`, () => [p6N.p6InPlace(t), p6N.p6Uppercase(t)], () => [p6J.p6InPlace(t), p6J.p6Uppercase(t)]);
  for (const [t, t0] of [['abc', 1.7e12], ['ñandú Σ', 1711846800000], ['İß', -2e12]] as [string, number][]) {
    const n = attempt(() => p6N.p6InClosures(t, t0));
    const j = attempt(() => p6J.p6InClosures(t, t0));
    equal(A, `p6InClosures(${desc(t)}, ${t0})`, 'ok' in n ? n.ok.join('\n') : descR(n), 'ok' in j ? j.ok.join('\n') : descR(j));
  }
  // Async: from worker threads (iOS: CoreFoundation; Android: JNI with the thread attached to the JVM).
  for (const [t, t0] of [['ñandú Σ ǅ', 1711846800000], ['abc', 1.7e12], ['\uD800ΑΣ', -1e12]] as [string, number][]) {
    const n = await attemptA(() => x6N.x6PlatformThread(t, t0));
    const j = await attemptA(() => x6J.x6PlatformThread(t, t0));
    equal(A, `x6PlatformThread(${desc(t)}, ${t0})`, 'ok' in n ? n.ok.join('\n') : descR(n), 'ok' in j ? j.ok.join('\n') : descR(j));
  }
  // Many async calls at once (2,000, 100 at a time) with non-ASCII text: no deadlocks (60 s guard).
  const t0 = performance.now();
  let mismatches = 0;
  let doneCount = 0;
  const keep = new Promise<string>((r) => setTimeout(() => r('timeout'), 60_000));
  for (let batch = 0; batch < 20; batch++) {
    const ks = Array.from({ length: 100 }, (_, i) => batch * 100 + i);
    const r = await Promise.race([Promise.all(ks.map((k) => x6N.x6UpperThread(TEXTS6[k % TEXTS6.length] + k, k))), keep]);
    if (r === 'timeout') {
      log('DIFF', A, 'x6UpperThread timeout in the batch', batch);
      area(A).diff++;
      break;
    }
    const expected = await Promise.all(ks.map((k) => x6J.x6UpperThread(TEXTS6[k % TEXTS6.length] + k, k)));
    (r as string[]).forEach((x, i) => {
      if (x !== expected[i]) mismatches++;
      doneCount++;
    });
  }
  const ms = performance.now() - t0;
  equal(A, `x6UpperThread 2000 calls async (${doneCount} done)`, `${mismatches} mismatches`, '0 mismatches');
  log('COST', A, 'x6UpperThread async, 2000 calls in batches of 100', JSON.stringify({ ms: +ms.toFixed(1), usPerCall: +((ms * 1000) / 2000).toFixed(1) }));

  // Hermes's offset cache: the host sequence (3 seeds × 3000 operations).
  for (const s of [1, 2, 3]) {
    const n = attempt(() => fc6N.fc6Sequence(s, 3000));
    const j = attempt(() => fc6J.fc6Sequence(s, 3000));
    let first = -1;
    if ('ok' in n && 'ok' in j) first = j.ok.findIndex((x: string, i: number) => x !== n.ok[i]);
    equal(A, `fc6Sequence(${s}, 3000)`, 'ok' in n ? `${n.ok.length} ${first < 0 ? '' : n.ok[first]}` : descR(n), 'ok' in j ? `${j.ok.length} ${first < 0 ? '' : j.ok[first]}` : descR(j));
  }
  testCase(A, 'x6Hours/x6Locales', () => [x6N.x6Hours(1.7e12, 1000, 1000), x6N.x6Hours(1.7e12, 1000, 3600000), x6N.x6Hours(1.7e12, 1000, 3 * 86400000), x6N.x6Locales(1000)], () => [x6J.x6Hours(1.7e12, 1000, 1000), x6J.x6Hours(1.7e12, 1000, 3600000), x6J.x6Hours(1.7e12, 1000, 3 * 86400000), x6J.x6Locales(1000)]);

  // Costs.
  const n14 = 'ñandú àéîõü Σß';
  cost(A, 'toUpperCase, 14 chars non-ASCII (per call)', 20_000, () => { for (let i = 0; i < 20_000; i++) p6N.p6Uppercase(n14); }, () => { for (let i = 0; i < 20_000; i++) p6J.p6Uppercase(n14); });
  cost(A, 'toUpperCase, 14 chars non-ASCII, loop inside (per call)', 20_000, () => x6N.x6UpperTimes(n14, 20_000), () => x6J.x6UpperTimes(n14, 20_000));
  cost(A, "normalize('NFD'), 14 chars non-ASCII, loop inside (per call)", 20_000, () => x6N.x6NormalizeTimes(n14, 20_000), () => x6J.x6NormalizeTimes(n14, 20_000));
  cost(A, 'toUpperCase, 14 chars ASCII, loop inside (per call)', 20_000, () => x6N.x6UpperTimes('hello, world!x', 20_000), () => x6J.x6UpperTimes('hello, world!x', 20_000));
  testCase(A, 'x6UpperTimes/NormalizeTimes', () => [x6N.x6UpperTimes(n14, 3), x6N.x6NormalizeTimes(n14, 3)], () => [x6J.x6UpperTimes(n14, 3), x6J.x6NormalizeTimes(n14, 3)]);
  cost(A, 'toUpperCase, 14 chars ASCII (per call)', 20_000, () => { for (let i = 0; i < 20_000; i++) p6N.p6Uppercase('hello, world!x'); }, () => { for (let i = 0; i < 20_000; i++) p6J.p6Uppercase('hello, world!x'); });
  cost(A, 'getHours after setTime, same day (per call)', 100_000, () => x6N.x6Hours(1.7e12, 100_000, 100), () => x6J.x6Hours(1.7e12, 100_000, 100));
  cost(A, 'getHours after setTime, hour steps (per call)', 100_000, () => x6N.x6Hours(1.7e12, 100_000, 3600000), () => x6J.x6Hours(1.7e12, 100_000, 3600000));
  cost(A, 'getHours after setTime, 3-day steps (per call)', 20_000, () => x6N.x6Hours(1.7e12, 20_000, 3 * 86400000), () => x6J.x6Hours(1.7e12, 20_000, 3 * 86400000));
  cost(A, 'new Date(y, m, d, h, mi) local (per call)', 20_000, () => x6N.x6Locales(20_000), () => x6J.x6Locales(20_000));
  const g = 'abcdefghij'.repeat(220_000); // 2.2 M ASCII units
  testCase(A, 'x6Uppercase 2.2 M ASCII', () => { const r = x6N.x6Uppercase(g); return [r.length, r.slice(0, 12), r === g.toUpperCase()]; }, () => { const r = x6J.x6Uppercase(g); return [r.length, r.slice(0, 12), true]; });
  cost(A, 'toUpperCase 2.2 M ASCII in place (per call)', 1, () => x6N.x6Uppercase(g), () => x6J.x6Uppercase(g));
  cost(A, 'toUpperCase 2.2 M ASCII with a copy (per call)', 1, () => x6N.x6UppercaseCopy(g), () => x6J.x6UppercaseCopy(g));
}

// Time zones: only the local time (MODE=hours6 with TZ_APP=<zone>).
async function areaHours6() {
  const A = 'hours6';
  log('ZONE', JSON.stringify(zone()));
  for (const s of [1, 2, 3, 4, 5]) {
    const n = attempt(() => fc6N.fc6Sequence(s, 3000));
    const j = attempt(() => fc6J.fc6Sequence(s, 3000));
    let first = -1;
    if ('ok' in n && 'ok' in j) first = j.ok.findIndex((x: string, i: number) => x !== n.ok[i]);
    equal(A, `fc6Sequence(${s}, 3000)`, 'ok' in n ? `${n.ok.length} ${first < 0 ? '' : n.ok[first]}` : descR(n), 'ok' in j ? `${j.ok.length} ${first < 0 ? '' : j.ok[first]}` : descR(j));
  }
  for (const [t, t0] of [['abc', 1.7e12], ['ñandú Σ', 1711846800000], ['x', -2e12], ['y', 4e12]] as [string, number][]) {
    const n = attempt(() => p6N.p6InClosures(t, t0));
    const j = attempt(() => p6J.p6InClosures(t, t0));
    equal(A, `p6InClosures(${desc(t)}, ${t0})`, 'ok' in n ? n.ok.join('\n') : descR(n), 'ok' in j ? j.ok.join('\n') : descR(j));
    const an = await attemptA(() => x6N.x6PlatformThread(t, t0));
    const aj = await attemptA(() => x6J.x6PlatformThread(t, t0));
    equal(A, `x6PlatformThread(${desc(t)}, ${t0})`, 'ok' in an ? an.ok.join('\n') : descR(an), 'ok' in aj ? aj.ok.join('\n') : descR(aj));
  }
  testCase(A, 'x6Hours/x6Locales', () => [x6N.x6Hours(1.7e12, 5000, 3600000), x6N.x6Hours(-3e12, 5000, 86400000 * 7), x6N.x6Locales(2000)], () => [x6J.x6Hours(1.7e12, 5000, 3600000), x6J.x6Hours(-3e12, 5000, 86400000 * 7), x6J.x6Locales(2000)]);
  cost(A, 'getHours after setTime, hour steps (per call)', 100_000, () => x6N.x6Hours(1.7e12, 100_000, 3600000), () => x6J.x6Hours(1.7e12, 100_000, 3600000));
}

// ---- JSON ----
const SYNTAX6 = [
  '', ' ', '{', '}', '[1,]', '01', '00', '"\u0001"', '{"a":1} x', 'tru', 'truex', 'nul', 'nulls', '"\\x"', '-', '--1', '-a', '"abc', '{"a" 1}', '{a:1}', '[1 2]', '[1,2', '1e', '1e+', '1-2', '1.2.3', '+1', '.5',
  '\u00a01', '\u2028 1', '{"a":1,}', '{,}', '[,1]', 'Infinity', 'NaN', '0x10', '\u0000', '"é', 'é', '\ud800', '"\\u12"', '"\\u00zz"', '"\\', '"a\nb"', '{"a"}', '{"a":}', '[1}', '{"a":1]', '"a" "b"', '1 2', '['.repeat(100000),
  '1.', '-01', '-00', '1.e5', '0.e-1', '"\\u001\u0010"', '1E+2', '-0.0e-0',
];
async function areaJson6() {
  const A = 'json6';
  const c = (n: string, f: (m: Any) => Any) => testCase(A, n, () => f(j6N), () => f(j6J));
  for (const k of [0, 2, -7.5]) c(`j6Numbers(${k})`, (m) => m.j6Numbers(k));
  for (const k of [0, -9]) c(`j6Integers(${k})`, (m) => m.j6Integers(k));
  c('j6Strings', (m) => m.j6Strings(3));
  c('j6TypedArrays', (m) => m.j6TypedArrays(7));
  for (const k of [0, 1, 3]) c(`j6Records(${k})`, (m) => m.j6Records(k));
  for (const k of [1, 2]) c(`j6Optionals(${k})`, (m) => m.j6Optionals(k));
  for (const k of [0, 2]) c(`j6Unions(${k})`, (m) => m.j6Unions(k));
  c('j6Collections', (m) => m.j6Collections(4));
  for (const t of [1e12, -1, 1.5]) c(`j6Dates(${t})`, (m) => m.j6Dates(t));
  // Classes: the key order given by the app's Babel (JS copy) against the one the compiler assumes; #private left out.
  for (const k of [1, 2]) c(`j6Classes(${k})`, (m) => m.j6Classes(k));
  for (const [k, s] of [[1, ' x'], [3, ' x'], [12, 'abcdefghijklmnop'], [0, '']] as [number, string][]) c(`j6Namespaces(${k}, ${desc(s)})`, (m) => m.j6Namespaces(k, s));
  // Cycles and nesting: Hermes's messages.
  c('j6Cycle', (m) => m.j6Cycle(1));
  for (const n of [1, 10, 511, 512, 600]) c(`j6Deep(${n})`, (m) => m.j6Deep(n));
  // Typed JSON.parse: valid texts.
  const u2 = j6J.j6Unions(2);
  const r3 = j6J.j6Records(3);
  const valid: [string, string][] = [
    ['j6ReadRoute', u2.slice(0, u2.indexOf('}{"kind"') + 1)],
    ['j6ReadRoute', ' {"active":false, "pair":[-0,"\\u00f1"],"mode":"brief","total":1e400,"legs":[{"meters":1,"kind":"walk","kind":"walk"},{"stops":[2147483647,-2147483648],"line":"\\ud83d\\ude00\\ud800","kind":"bus","__proto__":1}],"extra":{"a":[1,2,{}]},"total":-1.5}\n'],
    ['j6ReadStops', r3.slice(0, r3.indexOf(']{') + 1)],
    ['j6ReadStops', '[]'],
    ['j6ReadStops', '[{"id":"a","name":"b","pos":{"y":2,"x":1},"lines":[],"note":null,"zone":7}]'],
    ['j6WriteBackNumbers', '[0,-0,1e21,1e-7,5e-324,1.7976931348623157e308,1e309,-1e400,123456789012345678901234567890,0.1,0.30000000000000004,9007199254740993,18446744073709551615,18446744073709551616,1E2,1e+2,1.5E-3]'],
    ['j6WriteBackStrings', '["a\\"b\\\\c\\/d\\b\\f\\n\\r\\t","\\u0000\\u001F\\uD800\\uDC00\\udc00x","ñ€😀",""]'],
    ['j6ReadNumber', '-0'],
    ['j6ReadNumber', '  42  '],
    ['j6ReadNumber', '2.5e-3'],
    ['j6ReadOptional', 'null'],
    ['j6ReadOptional', '{"x":1,"y":2}'],
    ['j6ReadTuple', '["a",7,true]'],
    ['j6ReadModes', '["brief","fast","brief"]'],
    ['j6ReadText', '"\\ud800"'],
  ];
  for (const [f, s] of valid) c(`${f}(${shortFmt(desc(s), 60)})`, (m) => m[f](s));
  // SyntaxError: Hermes's class and message; and what only Hermes accepts.
  for (const s of SYNTAX6) {
    const f = s.startsWith('"') ? 'j6ReadText' : 'j6ReadNumber';
    c(`${f}(${shortFmt(desc(s), 40)})`, (m) => m[f](s));
  }
  c('j6WriteNumbers', (m) => m.j6WriteNumbers(Float64Array.from([1, -0, NaN, 1e21, 0.1])));
  // A valid JSON of another shape: TypeError natively, with the path (in JS, an object of another shape).
  for (const [f, s] of [['j6ReadRoute', '{"legs":5}'], ['j6ReadTuple', '["a",7]'], ['j6ReadModes', '["slow"]'], ['j6ReadStops', '[{"id":1}]']]) {
    nativeOnly(A, `${f}(${s}) of another type`, descR(attempt(() => (j6N as Any)[f](s))), descR(attempt(() => (j6J as Any)[f](s))), (n) => n.includes('TypeError: JSON.parse: the JSON does not match the type'));
  }
  // Uses: parameters, written back, instance fields, async.
  const s = '[{"x":1,"y":2},{"y":4,"x":3,"z":0}]';
  const boxed = '{"name":"n","ps":[{"x":1,"y":2}]}';
  testCase(A, 'ju6Uses', () => ju6N.ju6Uses(new Float64Array([1.5, -0]), [1, 2], s), () => ju6J.ju6Uses(new Float64Array([1.5, -0]), [1, 2], s));
  testCase(A, 'ju6Write (written back)', () => { const a = new Float64Array([1, 2]); return [ju6N.ju6Write(a), a]; }, () => { const a = new Float64Array([1, 2]); return [ju6J.ju6Write(a), a]; });
  testCase(A, 'ju6Returns (result)', () => ju6N.ju6Returns(boxed), () => ju6J.ju6Returns(boxed));
  equal(A, 'ju6OnThread (async)', descR(await attemptA(() => ju6N.ju6OnThread(boxed))), descR(await attemptA(() => ju6J.ju6OnThread(boxed))));
  equal(A, 'ju6OnThread SyntaxError (async)', descR(await attemptA(() => ju6N.ju6OnThread('{"name":'))), descR(await attemptA(() => ju6J.ju6OnThread('{"name":'))));
  // Closures.
  const read = '{"id":"q","vals":[0.1,0.2],"ok":false}';
  for (const [t, k, o] of [[read, 2, '{"vals":[],"ok":true,"id":"y","x":null}'], [read, 0, '{"id":"w","vals":[-0,1e21,5e-324],"ok":false}'], [read, 1, '{"id":"z",']] as [string, number, string][]) {
    testCase(A, `jc6Closures(${k}, ${shortFmt(desc(o), 30)})`, () => jc6N.jc6Closures(t, k, o), () => jc6J.jc6Closures(t, k, o));
  }
  nativeOnly(A, 'jc6Closures of another type', descR(attempt(() => jc6N.jc6Closures('[1]', 1, '{"id":"z","vals":[1,"2"],"ok":true}'))), descR(attempt(() => jc6J.jc6Closures('[1]', 1, '{"id":"z","vals":[1,"2"],"ok":true}'))), (n) => n.includes('at $ expected an object (Reading), got an array of 1 elements') && n.includes('at $.vals[1]: expected a number, got the string'));

  // Costs: about 66 KB (412 stops).
  const N = 412;
  const text6 = x6J.x6Text(N);
  testCase(A, `x6Text(${N}) (${text6.length} units)`, () => x6N.x6Text(N), () => text6);
  testCase(A, 'x6Parse/Stringify/RoundTrip', () => [x6N.x6Parse(text6, 2), x6N.x6Stringify(N, 2), x6N.x6RoundTrip(text6)], () => [x6J.x6Parse(text6, 2), x6J.x6Stringify(N, 2), x6J.x6RoundTrip(text6)]);
  log('JSON payload', text6.length, 'UTF-16 units');
  cost(A, `JSON.stringify ${text6.length} units (per call)`, 20, () => x6N.x6Stringify(N, 20), () => x6J.x6Stringify(N, 20));
  cost(A, `JSON.parse ${text6.length} units, typed (per call)`, 20, () => x6N.x6Parse(text6, 20), () => x6J.x6Parse(text6, 20));
  cost(A, 'JSON.parse + stringify through JSI, one call', 1, () => x6N.x6RoundTrip(text6), () => x6J.x6RoundTrip(text6));
  cost(A, 'plain JSON.parse(text) in Hermes, for reference (per call)', 1, () => JSON.parse(text6), () => JSON.parse(text6));
  cost(A, 'plain JSON.stringify(obj) in Hermes, for reference (per call)', 1, () => JSON.stringify(JSON.parse(text6)), () => JSON.stringify(JSON.parse(text6)));
}

// Memory: toUpperCase of 2.2 M ASCII units, in place and with a copy (MODE=memory6; RSS sampled outside).
async function areaMemory6() {
  const A = 'memory6';
  const g = 'abcdefghij'.repeat(220_000);
  log('MEM phase start', Date.now());
  await wait(2000);
  for (const [name, f] of [['in-place', x6N.x6Uppercase], ['copy', x6N.x6UppercaseCopy], ['js', x6J.x6Uppercase]] as [string, (s: string) => string][]) {
    const t = performance.now();
    let n = 0;
    for (let i = 0; i < 200; i++) n += f(g).length;
    const ms = performance.now() - t;
    log('MEM phase', name, Date.now(), n, JSON.stringify({ msPerCall: +(ms / 200).toFixed(3) }));
    await wait(2000);
  }
  // Worker threads: 20,000 async calls with non-ASCII text (Android: JNI from threads attached to the JVM).
  for (let round = 0; round < 10; round++) {
    for (let batch = 0; batch < 20; batch++) await Promise.all(Array.from({ length: 100 }, (_, i) => x6N.x6UpperThread('ñandú Σ ' + i, i)));
    log('MEM phase async', round, Date.now());
    await wait(1000);
  }
  log('MEM phase end', Date.now());
  area(A).ok++;
}

/** An exported class is native if its first member (method or getter) is a host function. */
function nativeClass(C: Any): boolean {
  const ds = Object.getOwnPropertyDescriptors(C.prototype);
  const k = Object.keys(ds).find((x) => x !== 'constructor');
  return k != null && /native code/.test(String(ds[k].value ?? ds[k].get));
}

/** Which exports of the fifth batch are native (for the test of a module that falls back to JS). */
function implementations5(): Record<string, string> {
  const xtr = (globalThis as Any).__xtr;
  const r: Record<string, string> = {};
  for (const [name, mod] of [['geo5', g5N], ['routes5', r5N], ['conveniences', cmN], ['state', stN]] as [string, Any][]) {
    let nat = 0;
    let tot = 0;
    for (const [k, f] of Object.entries(mod)) {
      if (typeof f !== 'function' || k === 'StNoRoute') continue;
      tot++; // an error class: always JS
      // An exported class is native if its methods are host functions.
      const isNative = /^[A-Z]/.test(k) ? nativeClass(f) : xtr != null && xtr[k] === f;
      if (isNative) nat++;
    }
    r[name] = `${nat}/${tot}`;
  }
  return r;
}

// ---- Ninth batch (checks/ninth.ts) ----
function pending(a: string, name: string, fN: () => Any, fJ: () => Any) {
  const n = descR(attempt(fN));
  const j = descR(attempt(fJ));
  if (n === j) return equal(a, name, n, j);
  const ar = area(a);
  ar.pending = (ar.pending ?? 0) + 1;
  ar.cases[name] = { native: shortFmt(n), js: shortFmt(j), pending: true };
  log('PENDING', a, name, 'native=' + shortFmt(n), 'js=' + shortFmt(j));
}
const H9: Tools = { desc, testCase, equal, nativeOnly, cost, log, pending };

/** How many exports of each file of the ninth batch are native (classes, by their methods). */
function implementations9(): Record<string, string> {
  const xtr = (globalThis as Any).__xtr;
  const r: Record<string, string> = {};
  for (const [name, mod] of MODULES9) {
    let nat = 0;
    let tot = 0;
    for (const [k, f] of Object.entries(mod)) {
      if (typeof f !== 'function' || k === 'Q9OutOfRange') continue;
      tot++;
      // An export with a rest parameter is a wrapper (it gathers the arguments) of xtr[k]; a renamed re-export is the same function.
      if (/^[A-Z]/.test(k) ? nativeClass(f) : xtr != null && (xtr[k] === f || typeof xtr[k] === 'function' || Object.values(xtr).includes(f))) nat++;
    }
    r[name] = `${nat}/${tot}`;
  }
  return r;
}

// ---- Which implementation is used ----
function implementations(): Record<string, string> {
  const xtr = (globalThis as Any).__xtr;
  const r: Record<string, string> = {};
  let natives = 0;
  let total = 0;
  for (const mod of [coN, caN, opN, vuN, asN, t4N, rsN, clN, feN, c3N, inN, r4N, g5N, r5N, cmN, stN, n6N, v6N, un6N, u6N, uf6N, tu6N, k6N, p6N, fc6N, j6N, ju6N, jc6N, x6N, ...MODULES9.map(([, m]) => m)] as Any[]) {
    for (const [k, f] of Object.entries(mod)) {
      // Exported classes (export class) come from the JS module, not from the native one.
      if (typeof f !== 'function' || /^[A-Z]/.test(k)) continue;
      total++;
      if (xtr != null && xtr[k] === f) natives++;
      else r[k] = 'js';
    }
  }
  r.summary = `${natives}/${total} native`;
  return r;
}

/**
 * `mode`: 'checks' (all areas), 'dates' (only the dates and the second batch of classes, to repeat in other time
 * zones) or 'updated' (only Intl and leftovers4, to repeat with another app locale).
 */
// Eighth batch (MODE=boundary8): copies at the boundary (docs/js-support.md, strings and typed arrays). First native
// against the JS of f8boundary (also strings kept by an instance, async, and what JS sees of a returned typed array);
// then the time per call of each case, native and JS, in phases separated by pauses, with the process memory
// sampled from outside: 'PHASE <case> <size> <N|J> start <ms>' and '… end <ms> <µs per call>'.
function f8Describe(a: Any): string {
  const b = a.buffer;
  const d: unknown[] = [Object.getPrototypeOf(a).constructor.name, a.byteOffset, a.length, a.byteLength, b.byteLength, Object.getPrototypeOf(b) === ArrayBuffer.prototype, Object.prototype.toString.call(b), Array.from(a.subarray(0, 4)).join(';'), a.length ? a[a.length - 1] : 'x'];
  const c = b.slice(0, Math.min(16, b.byteLength));
  d.push(c.byteLength, c !== b);
  if (typeof b.transfer === 'function') {
    const t = b.transfer();
    d.push('transfer', b.byteLength, a.length, a.byteLength, t.byteLength, b.detached);
  }
  return d.join('/');
}
function f8Show(x: Any): string {
  if (typeof x === 'string') return 's:' + Array.from({ length: x.length }, (_, i) => x.charCodeAt(i).toString(16)).join('.');
  if (x === undefined) return 'undefined';
  if (Array.isArray(x)) return '[' + x.map(f8Show).join(',') + ']';
  if (ArrayBuffer.isView(x)) return f8Describe(x);
  if (x !== null && typeof x === 'object') return '{' + Object.keys(x).map((k) => k + ':' + f8Show(x[k])).join(',') + '}';
  return typeof x + ':' + String(x);
}
async function areaBoundary8() {
  const A = 'boundary8';
  const c = (name: string, fN: () => Any, fJ: () => Any) => equal(A, name, (() => { try { return f8Show(fN()); } catch (e) { return 'throws ' + e; } })(), (() => { try { return f8Show(fJ()); } catch (e) { return 'throws ' + e; } })());
  const big = 'abcdefghi,'.repeat(10_000);
  const uni = 'añ€\u{1F600}x\uD800y\uDFFFz ß ǆ';
  const another = 'a different string';
  for (const [n, s] of [['big', big], ['uni', uni], ['empty', '']] as [string, string][]) {
    c('pass-' + n, () => f8N.f8Pass(s), () => f8J.f8Pass(s));
    c('length-' + n, () => f8N.f8Length(s), () => f8J.f8Length(s));
    c('upper-' + n, () => f8N.f8Upper(s), () => f8J.f8Upper(s));
    c('chunks-' + n, () => f8N.f8Pieces(s, ','), () => f8J.f8Pieces(s, ','));
    c('parts-' + n, () => f8N.f8Parts(s, 'ñ'), () => f8J.f8Parts(s, 'ñ'));
    c('first-' + n, () => f8N.f8First(s), () => f8J.f8First(s));
    c('pick-' + n, () => [f8N.f8Choose(s, another, true), f8N.f8Choose(s, another, false)], () => [f8J.f8Choose(s, another, true), f8J.f8Choose(s, another, false)]);
    c('concatenate-' + n, () => f8N.f8Concat(s, another), () => f8J.f8Concat(s, another));
    c('upperIf-' + n, () => [f8N.f8UpperIf(s, false), f8N.f8UpperIf(s, true)], () => [f8J.f8UpperIf(s, false), f8J.f8UpperIf(s, true)]);
    c('verify-' + n, () => [f8N.f8CheckAndPass(s, 'abc'), f8N.f8CheckAndPass(s, 'zz')], () => [f8J.f8CheckAndPass(s, 'abc'), f8J.f8CheckAndPass(s, 'zz')]);
    c('label-' + n, () => f8N.f8Label(s, 3), () => f8J.f8Label(s, 3));
    c('list-' + n, () => f8N.f8List(s, another), () => f8J.f8List(s, another));
    c('optional-' + n, () => [f8N.f8Optional(s, true), f8N.f8Optional(s, false)], () => [f8J.f8Optional(s, true), f8J.f8Optional(s, false)]);
    c('key-' + n, () => f8N.f8Key(s, another), () => f8J.f8Key(s, another));
    c('equal-' + n, () => [f8N.f8Equal(s, another), f8N.f8Equal(s, s.slice(0))], () => [f8J.f8Equal(s, another), f8J.f8Equal(s, s.slice(0))]);
    c('annotate-' + n, () => { const xs = ['a']; f8N.f8Annotate(xs, s); return xs; }, () => { const xs = ['a']; f8J.f8Annotate(xs, s); return xs; });
  }
  const keep = (C: Any) => {
    const g = new C(uni + '!');
    const out: Any[] = [g.value];
    for (let i = 0; i < 5; i++) {
      let garbage = '';
      for (let k = 0; k < 2000; k++) garbage += String(k);
      g.put('v' + i + garbage.slice(0, i) + uni);
      out.push(g.value);
    }
    g.putUpper(uni + big.slice(0, 50));
    out.push(g.value, g.all('|'), g.lengths());
    return out;
  };
  c('keep', () => keep(f8N.F8Keeper), () => keep(f8J.F8Keeper));
  for (const n of [0, 1, 7, 1000]) {
    c('fillF64-' + n, () => f8N.f8FillF64(n), () => f8J.f8FillF64(n));
    c('fillI32-' + n, () => f8N.f8FillI32(n), () => f8J.f8FillI32(n));
    c('series-' + n, () => f8N.f8Series(n), () => f8J.f8Series(n));
  }
  c('emptyF64', () => f8N.f8EmptyF64(), () => f8J.f8EmptyF64());
  const aN = await Promise.all([f8N.f8PassAsync(uni), f8N.f8UpperAsync(uni), f8N.f8PassAsync(big), f8N.f8FillAsync(5)]);
  const aJ = await Promise.all([f8J.f8PassAsync(uni), f8J.f8UpperAsync(uni), f8J.f8PassAsync(big), f8J.f8FillAsync(5)]);
  equal(A, 'async', f8Show(aN), f8Show(aJ));
  // Times and memory.
  const phases: [string, number, (m: Any) => unknown][] = [];
  for (const n of [1_000, 100_000, 2_200_000]) {
    const s = 'abcdefghi,'.repeat(n / 10);
    phases.push(['pass', n, (m) => m.f8Pass(s)], ['length', n, (m) => m.f8Length(s)], ['upper', n, (m) => m.f8Upper(s)], ['chunks', n, (m) => m.f8Pieces(s, ',')], ['parts', n, (m) => m.f8Parts(s, ',')]);
  }
  for (const n of [1_000, 100_000, 1_000_000]) phases.push(['fillF64', n, (m) => m.f8FillF64(n)], ['series', n, (m) => m.f8Series(n)]);
  await wait(2000);
  log('PHASE base', Date.now());
  for (const [name, n, f] of phases) {
    for (const [impl, m] of [['N', f8N], ['J', f8J]] as [string, Any][]) {
      f(m);
      // Batches of at least 50 ms for 1.5 s: the median time per call.
      let R = 1;
      for (;;) { const t = performance.now(); for (let i = 0; i < R; i++) f(m); if (performance.now() - t >= 50 || R >= 1 << 22) break; R *= 2; }
      const t0 = Date.now();
      log('PHASE', name, n, impl, 'start', t0);
      const batches: number[] = [];
      while (Date.now() - t0 < 1500 || batches.length < 3) {
        const t = performance.now();
        for (let i = 0; i < R; i++) f(m);
        batches.push(((performance.now() - t) * 1000) / R);
      }
      batches.sort((x, y) => x - y);
      log('PHASE', name, n, impl, 'end', Date.now(), batches[batches.length >> 1].toFixed(3));
      await wait(800);
    }
  }
  log('PHASE end', Date.now());
}

export async function runChecks(mode = 'checks'): Promise<Record<string, Any>> {
  const imp = implementations();
  log('implementations', JSON.stringify(imp));
  log('implementations5', JSON.stringify(implementations5()));
  log('implementations9', JSON.stringify(implementations9()));
  const platform = (globalThis as Any).nativeFabricUIManager ? 'fabric' : '?';
  const SIXTH = ['number6', 'unions6', 'closures6', 'platform6', 'json6'];
  const chosen = (n: string) => (mode === 'checks' && n !== 'memory' && n !== 'memory6' && n !== 'memory7' && n !== 'hours6' && n !== 'boundary8') || mode === n || (mode === 'sixth' && SIXTH.includes(n)) || (mode === 'dates' ? n === 'dates' || n === 'classes3' : mode === 'updated' ? n === 'intl' || n === 'leftovers4' : mode === 'state' ? n === 'state' || n === 'modules' || n === 'conveniences' : mode === 'crash' ? n === 'modules' : false);
  const syncAreas: [string, () => void][] = [['2', area2], ['3', area3], ['5', area5], ['6', area6], ['texts4', areaStrings4], ['leftovers', areaLeftovers], ['classes', areaClasses], ['dates', areaDates], ['classes3', areaClasses3], ['intl', areaIntl], ['leftovers4', areaLeftovers4], ['state', areaState], ['modules', areaModules], ['conveniences', areaConveniences], ['number6', areaNumber6], ['ninth', () => ninth(H9)]];
  for (const [n, f] of syncAreas.filter(([n]) => chosen(n))) {
    try {
      f();
    } catch (e) {
      log('AREA_ERROR', n, String((e as Error)?.stack ?? e));
      area(n).diff++;
    }
  }
  try {
    if (chosen('4')) await area4();
  } catch (e) {
    log('AREA_ERROR', '4', String((e as Error)?.stack ?? e));
    area('4').diff++;
  }
  const asyncOnes: [string, () => Promise<void>][] = [['texts4', areaStrings4Async], ['leftovers', areaLeftoversAsync], ['classes', areaClassesAsync], ['dates', areaDatesAsync], ['intl', areaIntlAsync], ['leftovers4', areaLeftovers4Async], ['memory', areaMemory], ['unions6', areaUnions6], ['closures6', areaClosures6], ['platform6', areaPlatform6], ['json6', areaJson6], ['hours6', areaHours6], ['memory6', areaMemory6], ['memory7', areaMemory7], ['boundary8', areaBoundary8], ['ninth', () => ninthAsync(H9)]];
  for (const [n, f] of asyncOnes.filter(([n]) => chosen(n))) {
    try {
      await f();
    } catch (e) {
      log('AREA_ERROR', n + ' async', String((e as Error)?.stack ?? e));
      area(n).diff++;
    }
  }
  for (const [n, a] of Object.entries(areas)) log('AREA', n, `ok=${a.ok} diff=${a.diff} documented=${a.only}${a.pending ? ` pending=${a.pending}` : ''}`);
  return { implementations: imp, platform, areas, costs };
}

// ---- Reload with async calls in flight (Debug with native, XTR_BUILD=always) ----
// Starts long calls (computation, waiting, console from the worker thread) and reloads the runtime with
// DevSettings.reload() before they finish, again and again until `upTo` (ms since 1970); then waits for
// the calls of that last load to finish and writes END. The app must not close at any point.
// `longMs` > 0 adds a native wait that long: on Android the development reload downloads the bundle first
// (tens of seconds on the emulator) and short calls finish before the runtime is destroyed.
export function reloads(upTo: number, doReload: () => void, longMs = 0) {
  const imp = implementations();
  const n = Math.floor(Math.random() * 1e9);
  log('RELOAD start', n, 'native', imp.summary);
  // Instances of exported classes alive at reload (20 × 4 MB): the destroyed runtime hands them to the queue and the
  // next runtime's first call frees them (docs/language.md#exported-classes-state-across-calls). If they were not freed, memory would grow by ~80 MB per reload.
  const alive: Any[] = [];
  for (let i = 0; i < 20; i++) alive.push(new stN.StBlock(500_000));
  const g = stGraph(stN);
  log('RELOAD instances', n, alive.reduce((s2, b) => s2 + b.total, 0), g.path(0, 2).length, g.calls());
  (globalThis as Any).__xtrLive = [alive, g];
  const inFlight = [
    asN.sleepFor(1500).then((v) => log('RELOAD done sleepFor', n, v)),
    asN.compute(40_000_000).then((v) => log('RELOAD done compute', n, v)),
    asN.parallel(10_000_000).then((v) => log('RELOAD done parallel', n, v)),
    asN.withLog(n % 1000).then((v) => log('RELOAD done withLog', n, v)),
  ];
  if (longMs > 0) inFlight.push(asN.sleepFor(longMs).then((v) => log('RELOAD done sleepFor length', n, v)));
  if (Date.now() < upTo) {
    setTimeout(doReload, 20 + Math.floor(Math.random() * 200));
    return;
  }
  Promise.all(inFlight).then(
    () => log('END'),
    (e) => log('ERROR', String(e)),
  );
}
