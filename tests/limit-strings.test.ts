// Hermes's string length limit (StringPrimitive::MAX_STRING_LENGTH = 256 * 1024 * 1024 units; a string of exactly
// that length can be created): every native operation that lengthens a string throws the same RangeError as Hermes 0.5
// and 0.9 (with each operation's message) at the same moment (a `+` two operands at a time, before evaluating what
// follows; a template and concat, after evaluating all their pieces), and a try sees it just as in JavaScript even when
// it comes up from a function without Result (direct, method, function value, comparator). With Hermes in the host
// cache, the same cases are checked in both.
//
// Memory: the shapes are cheap (repeat of a 1-unit string, long separators and replacements over few pieces); the
// operations that can be measured before writing (repeat, padStart, replace, encodeURI, a string in JSON.stringify,
// the join separator) throw without allocating the result. Each native case runs in its own process, with about
// 512 MB at most (a native string of 2^28 UTF-16 units). In Hermes each case runs in its own process; replace, JSON.stringify and encodeURI
// write the whole result there before throwing (close to 1 GB each), so those were checked against Hermes by
// hand (the same texts, which come from StringPrimitive::create at the end) and here only natively (`nativeOnly`). toUpperCase/toLowerCase and normalize are not tested here: with 2^28 units
// CoreFoundation takes minutes (so does Hermes); they use the same check (tsn_fits/length) when creating the result.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emit, runRustWith } from './support.ts';
import { fileURLToPath } from 'node:url';
import { inHermes, hermes, scriptOf } from './hermes.ts';
import { run, runner } from './bridge.ts';

const VERSIONS = ['260318099.0.5', '260318099.0.9'];
const L = 268435456;
const h32 = (op: string) => Array(32).fill('h').join(op);

const SOURCE = `
function side(k: Float64Array): string { k[0] = 1; return 'x'; }
export function repeats(n: i32, k: Float64Array): i32 { return 'a'.repeat(n).length; }
export function fillStart(n: i32, k: Float64Array): i32 { return 'a'.padStart(n, 'b').length; }
export function fillEnd(n: i32, k: Float64Array): i32 { return 'ab'.padEnd(n).length; }
export function fillEmpty(n: i32, k: Float64Array): i32 { return 'a'.padStart(n, '').length; }
export function sum(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return (h + h).length; }
export function addTo(n: i32, k: Float64Array): i32 { let t = 'a'.repeat(n); t += t; return t.length; }
export function sumSide(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return (h + h + side(k)).length; }
export function templateSide(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return \`\${h}\${h}\${side(k)}\`.length; }
export function concatSide(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return h.concat(h, side(k)).length; }
export function templateSumSide(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return \`\${h + h}\${side(k)}\`.length; }
export function tmpl32(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return \`${Array(32).fill('${h}').join('')}\`.length; }
export function concat32(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return h.concat(${Array(31).fill('h').join(', ')}).length; }
export function sum32(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return (${h32(' + ')}).length; }
export function unite(n: i32, k: Float64Array): i32 { const h = 'a'.repeat(n); return [h, h].join('x').length; }
export function joinNumbers(n: i32, k: Float64Array): i32 { const a = new Float64Array(n); a.fill(1.2345678901234567); return a.join('x'.repeat(i32(${L} / n))).length; }
export function joinSeparator(n: i32, k: Float64Array): i32 { const a = new Int8Array(3); return a.join('x'.repeat(n)).length; }
export function replaces(n: i32, k: Float64Array): i32 { return 'a'.repeat(n).replaceAll('a', 'b'.repeat(1000)).length; }
export function replacePattern(n: i32, k: Float64Array): i32 { return 'a'.repeat(n).replaceAll('a', '$&'.repeat(1000)).length; }
export function json(n: i32, k: Float64Array): i32 { return JSON.stringify('\\u0001'.repeat(n)).length; }
export function encode(n: i32, k: Float64Array): i32 { return encodeURI('\\u4e00'.repeat(n)).length; }
export function encodeLone(n: i32, k: Float64Array): i32 { return encodeURI('\\u4e00'.repeat(n) + '\\ud800').length; }
// Without repeat: they can only fail on the limit, so they do not return Result (the error goes up via tsn_limit).
export function fillWithout(n: i32, k: Float64Array): i32 { return 'a'.padStart(n, 'b').length; }
export function sumWithout(n: i32, k: Float64Array): i32 { const h = ''.padStart(n, 'a'); return (h + h + side(k)).length; }
export function templateWithout(n: i32, k: Float64Array): i32 { const h = ''.padStart(n, 'a'); return \`\${h}\${h}\${side(k)}\`.length; }
export function joinWithout(n: i32, k: Float64Array): i32 { const h = ''.padStart(n, 'a'); return [h, h].join('x').length; }
export function catchBare(n: i32, k: Float64Array): i32 { try { const h = ''.padStart(n, 'a'); return (h + h).length; } catch (e) { k[0] = 2; return e instanceof RangeError ? -1 : -2; } }
// A try around a call to a function without Result: the catch and the finally see the error coming up from it.
function doubleUp(s: string): string { return s + s; }
function twoTimes(s: string): string { return doubleUp(s); }
function count(n: i32): string { if (n < 0) throw new RangeError('negative'); return ''.padStart(n, 'a'); }
class Doubler { doubleUp(s: string): string { return s + s; } }
export function callsCapture(n: i32, k: Float64Array): i32 { try { return sumWithout(n, k); } catch (e) { k[0] = k[0] + 3; return e instanceof RangeError ? -1 : -2; } }
export function callsFinally(n: i32, k: Float64Array): i32 { try { return templateWithout(n, k); } finally { k[0] = k[0] + 10; } }
export function deepCatch(n: i32, k: Float64Array): i32 { try { return twoTimes(''.padStart(n, 'a')).length; } catch (e) { k[0] = 4; return e instanceof RangeError ? -1 : -2; } }
export function captureValue(n: i32, k: Float64Array): i32 { const f: (s: string) => string = doubleUp; try { return f(''.padStart(n, 'a')).length; } catch (e) { k[0] = 5; return e instanceof RangeError ? -1 : -2; } }
export function methodCapture(n: i32, k: Float64Array): i32 { const d = new Doubler(); try { return d.doubleUp(''.padStart(n, 'a')).length; } catch (e) { k[0] = 6; return e instanceof RangeError ? -1 : -2; } }
export function argThrows(n: i32, k: Float64Array): i32 { try { return doubleUp(count(n)).length; } catch (e) { k[0] = 7; return e instanceof RangeError ? -1 : -2; } }
export function sortsCapture(n: i32, k: Float64Array): i32 { const h = ''.padStart(n, 'a'); const a = ['x', 'y']; try { a.sort((p: string, q: string): number => doubleUp(h).length + p.length - q.length); return 0; } catch (e) { k[0] = 8; return e instanceof RangeError ? -1 : -2; } }
export function noError(n: i32, k: Float64Array): i32 { try { return twoTimes(''.padStart(n, 'a')).length; } catch (e) { k[0] = 9; return -1; } }
`;

const length = 'RangeError: String length exceeds limit';
// [function, argument, what Hermes gives: `ok <length>` or `name: message`, and `k=<k[0]>` if the piece with side effects
// was evaluated, nativeOnly]
const CASES: [string, number, string, boolean?][] = [
  ['repeats', L, `ok ${L} k=0`],
  ['repeats', L + 1, 'RangeError: String.prototype.repeat result exceeds limit k=0'],
  ['fillStart', L + 1, `${length} k=0`],
  ['fillStart', L + 2, 'RangeError: String pad result exceeds limit k=0'],
  ['fillEnd', L + 1, `${length} k=0`],
  ['fillEmpty', L + 5, 'ok 1 k=0'],
  ['sum', L / 2 + 1, `${length} k=0`],
  ['addTo', L / 2 + 1, `${length} k=0`],
  ['sumSide', L / 2 + 1, `${length} k=0`],
  ['templateSide', L / 2 + 1, `${length} k=1`],
  ['concatSide', L / 2 + 1, `${length} k=1`],
  ['templateSumSide', L / 2 + 1, `${length} k=0`],
  ['tmpl32', L / 2 + 1, 'RangeError: resulting string length exceeds limit k=0'],
  ['concat32', L / 2 + 1, 'RangeError: resulting string length exceeds limit k=0'],
  ['sum32', L / 2 + 1, `${length} k=0`],
  ['unite', L / 2, 'RangeError: String is too long k=0'],
  ['joinNumbers', 20000, `${length} k=0`],
  ['joinSeparator', L / 3 + 1, 'RangeError: String.prototype.repeat result exceeds limit k=0'],
  ['replaces', L / 1000 + 1, `${length} k=0`, true],
  ['replacePattern', L / 1000 + 1, `${length} k=0`, true],
  ['json', Math.floor(L / 6) + 1, `${length} k=0`, true],
  ['encode', Math.floor(L / 9) + 1, `${length} k=0`, true],
  ['encodeLone', Math.floor(L / 9) + 1, 'URIError: Malformed encodeURI input k=0', true],
  ['fillWithout', L + 1, `${length} k=0`],
  ['sumWithout', L / 2 + 1, `${length} k=0`],
  ['templateWithout', L / 2 + 1, `${length} k=1`],
  ['joinWithout', L / 2, 'RangeError: String is too long k=0'],
  ['catchBare', L / 2 + 1, 'ok -1 k=2'],
  ['callsCapture', L / 2 + 1, 'ok -1 k=3'],
  ['callsFinally', L / 2 + 1, `${length} k=11`],
  ['deepCatch', L / 2 + 1, 'ok -1 k=4'],
  ['captureValue', L / 2 + 1, 'ok -1 k=5'],
  ['methodCapture', L / 2 + 1, 'ok -1 k=6'],
  ['argThrows', L / 2 + 1, 'ok -1 k=7'],
  ['argThrows', -1, 'ok -1 k=7'],
  ['sortsCapture', L / 2 + 1, 'ok -1 k=8'],
  ['noError', 3, 'ok 6 k=0'],
].map(([f, n, m, only]) => [f as string, Math.floor(n as number), m as string, only as boolean | undefined]);

const key = (f: string, n: number) => `${f}(${n})`;

function byCase(output: string): Record<string, string> {
  return Object.fromEntries(output.trim().split('\n').map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]));
}

test('native operations that lengthen a string have the Hermes limit, with its error and at the right moment', () => {
  const { code, diagnostics } = emit(SOURCE);
  assert.deepEqual(diagnostics, []);
  // Those that only fail on the limit do not return Result (they do not become throwing: they can be values, TSN118).
  for (const f of ['fillWithout', 'sumWithout', 'templateWithout', 'joinWithout', 'catchBare', 'callsCapture', 'deepCatch', 'captureValue', 'methodCapture', 'noError']) assert.match(code, new RegExp(`fn ${f}\\([^)]*\\) -> i32 \\{`), f);
  for (const f of ['doubleUp', 'twoTimes']) assert.match(code, new RegExp(`fn ${f}\\([^)]*\\) -> TsnStr \\{`), f);
  const flat = `trait Flat { fn flat(self) -> Result<i32, TsnErr>; }
impl Flat for i32 { fn flat(self) -> Result<i32, TsnErr> { Ok(self) } }
impl Flat for Result<i32, TsnErr> { fn flat(self) -> Result<i32, TsnErr> { self } }`;
  // One process per case: the system malloc keeps the large blocks that are freed, and one after another they would add up.
  const main = `match ::std::env::args().nth(1).unwrap().parse::<usize>().unwrap() {\n${CASES.map(([f, n], i) => `${i} => { let mut k = vec![0.0_f64]; let r = tsn_catch(|| ${f}(${n}, &mut k[..])).and_then(|r| r.flat()); match r { Ok(v) => println!("${key(f, n)} ok {} k={}", v, k[0]), Err(e) => println!("${key(f, n)} {}: {} k={}", e.name(), e.message().unwrap(), k[0]) } }`).join('\n')}\n_ => {} }`;
  const native = byCase(runRustWith(`${code}\n${flat}`, main, CASES.map((_, i) => [String(i)])).join(''));
  for (const [f, n, m] of CASES) assert.equal(native[key(f, n)], m, key(f, n));
});

for (const v of VERSIONS) {
  test(`the expected results are those of Hermes ${v}`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const f = join(mkdtempSync(join(tmpdir(), 'xtr-limit-')), 'prog.ts');
    writeFileSync(f, SOURCE);
    const js = scriptOf(f);
    for (const [g, n, m, only] of CASES) {
      if (only) continue;
      const callCode = `const k = new Float64Array(1); try { const r = ${g}(${n}, k); print('ok ' + r + ' k=' + k[0]); } catch (e) { print(e.name + ': ' + e.message + ' k=' + k[0]); }`;
      assert.equal(inHermes(`${js}\n${callCode}\n`, {}, v).trim(), m, `${v} ${key(g, n)}`);
    }
  });
}

const FIXTURE = fileURLToPath(new URL('./fixtures/limit.ts', import.meta.url));
const SCENARIO = `
function testCase(name, nat, js) {
  let a, b;
  try { a = 'ok ' + nat(); } catch (e) { a = e.name + ': ' + e.message + ' ' + (e instanceof RangeError); }
  try { b = 'ok ' + js(); } catch (e) { b = e.name + ': ' + e.message + ' ' + (e instanceof RangeError); }
  print(name, JSON.stringify(a === b), JSON.stringify(a));
}
const h = 'a'.repeat(${L / 2 + 1});
testCase('twice', () => N.twice(h), () => J.twice(h));
testCase('byValue', () => N.twiceByValue(h), () => J.twiceByValue(h));
testCase('pad', () => N.pad(${L + 1}), () => J.pad(${L + 1}));
testCase('padFill', () => N.pad(${L + 2}), () => J.pad(${L + 2}));
testCase('captured', () => N.padCaught(${L + 1}), () => J.padCaught(${L + 1}));
testCase('repeats', () => N.repeated(${L + 1}), () => J.repeated(${L + 1}));
testCase('short', () => N.twice('ab'), () => J.twice('ab'));
testCase('capturedCall', () => N.twiceCaught(h), () => J.twiceCaught(h));
function writeback(f) {
  const xs = [];
  try { return 'ok ' + f(xs); } catch (e) { return e.message + ' ' + JSON.stringify(xs); }
}
testCase('writeback', () => writeback((xs) => N.pushThenTwice(xs, h)), () => writeback((xs) => J.pushThenTwice(xs, h)));
testCase('writebackFinally', () => writeback((xs) => N.pushThenTwiceFinally(xs, h)), () => writeback((xs) => J.pushThenTwiceFinally(xs, h)));
done();
`;

for (const v of VERSIONS) {
  test(`through the bridge in Hermes ${v}: the same RangeError as the file\'s JavaScript, also without Result and from a function value`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const r = run(runner(FIXTURE, v), FIXTURE, SCENARIO);
    const expected: Record<string, string> = {
      twice: `"${length} true"`,
      byValue: `"${length} true"`,
      pad: `"${length} true"`,
      padFill: '"RangeError: String pad result exceeds limit true"',
      captured: '"ok caught"',
      repeats: '"RangeError: String.prototype.repeat result exceeds limit true"',
      short: '"ok abab"',
      capturedCall: '"ok caught String length exceeds limit"',
      writeback: '"ok String length exceeds limit [1]"',
      writebackFinally: '"ok String length exceeds limit [1,2]"',
    };
    for (const [c, m] of Object.entries(expected)) {
      assert.equal(r[c]?.[0], 'true', `${v} ${c}: ${r[c]?.join(' ')}`);
      assert.equal(r[c]?.slice(1).join(' '), m, `${v} ${c}`);
    }
  });
}
