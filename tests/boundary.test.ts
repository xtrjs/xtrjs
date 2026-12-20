// Boundary copies (docs/js-support.md, *Strings* and *Typed arrays*; cpp/xtr_abi.h, XtrStringRef and
// take_output_array), through the real bridge in Hermes 0.5 and 0.9 (tests/bridge.ts, fixture tests/fixtures/boundary.ts).
//
// 1. A string parameter of a synchronous export is not copied on entry: native code copies its contents only when it
//    reads them (stringsRead() counts those reads). Returning it unchanged, storing it in the result, `length`, comparing
//    two strings of different length: no read. Every result is the one the same file gives as plain JavaScript in the same
//    Hermes, also for strings an instance keeps after the call (read before the call returns), for lone surrogates and
//    non-ASCII text, and for async exports (copied before leaving the JavaScript thread, as before).
// 2. A typed array inside a returned record is handed to JavaScript without a copy, and its size is reported to the
//    garbage collector (before: copied into a buffer Hermes did not count, and a loop of such results grew to gigabytes).
//    Returned typed arrays (also nested and from async exports) are real typed arrays over real ArrayBuffers, with the
//    same byteOffset, length, byteLength, prototype and detach behaviour as the ones JavaScript creates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';
import { run, runner } from './bridge.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/boundary.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

const SCENARIO = `
// A value as text that keeps every UTF-16 unit (lone surrogates included) and the shape of arrays and records.
function see(x) {
  if (typeof x === 'string') return 's:' + Array.from({ length: x.length }, (_, i) => x.charCodeAt(i).toString(16)).join('.');
  if (x === undefined) return 'undefined';
  if (Array.isArray(x)) return '[' + x.map(see).join(',') + ']';
  if (ArrayBuffer.isView(x)) return describeIt(x);
  if (x !== null && typeof x === 'object') return '{' + Object.keys(x).map((k) => k + ':' + see(x[k])).join(',') + '}';
  return typeof x + ':' + String(x);
}
// What JavaScript can see of a typed array and its buffer.
function describeIt(a) {
  const b = a.buffer;
  const d = [Object.getPrototypeOf(a).constructor.name, a.byteOffset, a.length, a.byteLength, b.byteLength, Object.getPrototypeOf(b) === ArrayBuffer.prototype, b instanceof ArrayBuffer, ArrayBuffer.isView(a), Object.prototype.toString.call(b), Array.from(a.subarray(0, 4)).join(';'), a.length ? a[a.length - 1] : 'x'];
  const c = b.slice(0, Math.min(16, b.byteLength));
  d.push(c.byteLength, c !== b);
  // Detach (ES2024 transfer), when this Hermes has it: the view sees length 0, as with a buffer JavaScript created.
  if (typeof b.transfer === 'function') {
    const t = b.transfer();
    d.push('transfer', b.byteLength, a.length, a.byteLength, t.byteLength, b.detached);
  }
  return d.join('/');
}
let failures = 0;
const bad = [];
function testCase(name, nat, js, reads) {
  const l0 = stringsRead();
  let a, b;
  try { a = see(nat()); } catch (e) { a = 'throws ' + e; }
  const readCount = stringsRead() - l0;
  try { b = see(js()); } catch (e) { b = 'throws ' + e; }
  const ok = a === b && (reads === undefined || readCount === reads);
  if (!ok) { failures++; bad.push(name + ' readCount=' + readCount + ' ' + (a === b ? '' : a.slice(0, 150) + ' <> ' + b.slice(0, 150))); }
}
const big = 'abcdefghi,'.repeat(10000);
const uni = 'añ€\\u{1F600}x\\uD800y\\uDFFFz ß ǆ';
const another = 'a different string';
for (const [n, s] of [['big', big], ['uni', uni], ['empty', '']]) {
  testCase('pass-' + n, () => N.pass(s), () => J.pass(s), 0);
  testCase('length-' + n, () => N.length(s), () => J.length(s), 0);
  testCase('upper-' + n, () => N.upper(s), () => J.upper(s), 1);
  testCase('chunks-' + n, () => N.chunks(s, ','), () => J.chunks(s, ','), 2);
  testCase('parts-' + n, () => N.parts(s, 'ñ'), () => J.parts(s, 'ñ'), 2);
  testCase('first-' + n, () => N.first(s), () => J.first(s), s.length ? 1 : 0);
  testCase('pick-' + n, () => N.pick(s, another, true), () => J.pick(s, another, true), 0);
  testCase('pick2-' + n, () => N.pick(s, another, false), () => J.pick(s, another, false), 0);
  testCase('concatenate-' + n, () => N.concatenate(s, another), () => J.concatenate(s, another), 2);
  testCase('upperIf-no-' + n, () => N.upperIf(s, false), () => J.upperIf(s, false), 0);
  testCase('upperIf-si-' + n, () => N.upperIf(s, true), () => J.upperIf(s, true), 1);
  testCase('verify-' + n, () => N.verifyAndPass(s, 'abc'), () => J.verifyAndPass(s, 'abc'), 2);
  testCase('verify2-' + n, () => N.verifyAndPass(s, 'zz'), () => J.verifyAndPass(s, 'zz'), 2);
  testCase('label-' + n, () => N.label(s, 3), () => J.label(s, 3), 0);
  testCase('list-' + n, () => N.list(s, another), () => J.list(s, another), 0);
  testCase('optional-' + n, () => N.optional(s, true), () => J.optional(s, true), 0);
  testCase('optional2-' + n, () => N.optional(s, false), () => J.optional(s, false), 0);
  testCase('key-' + n, () => N.key(s, another), () => J.key(s, another), 2);
  testCase('equal-another-' + n, () => N.equal(s, another), () => J.equal(s, another), s.length === another.length ? 2 : 0);
  testCase('equal-same-' + n, () => N.equal(s, s.slice(0)), () => J.equal(s, s.slice(0)), 2);
  // Calls that throw after receiving the string (by reference): the error and anything kept are copied before returning.
  testCase('throwsWith-' + n, () => N.throwsWith(s, 1), () => J.throwsWith(s, 1));
  testCase('throwsWith0-' + n, () => N.throwsWith(s, 0), () => J.throwsWith(s, 0));
  testCase('throwsAfterRead-' + n, () => N.throwsAfterRead(s, 1), () => J.throwsAfterRead(s, 1), 1);
  testCase('fails-' + n, () => N.fails(s, 1), () => J.fails(s, 1), 0);
  testCase('fails0-' + n, () => N.fails(s, 0), () => J.fails(s, 0), 0);
  testCase('outside-' + n, () => N.outside(s, 5), () => J.outside(s, 5));
  // A string parameter pushed into a changed (written-back) array: the array JavaScript sees afterwards.
  testCase('annotate-' + n, () => { const xs = ['a']; N.annotate(xs, s); return xs; }, () => { const xs = ['a']; J.annotate(xs, s); return xs; });
}
// Strings an instance keeps: read before the call that received them returns, so later calls (and other strings created
// and collected in between) see them unchanged.
{
  const ready = (C) => {
    const g = new C(uni + '!');
    const out = [g.value];
    for (let i = 0; i < 5; i++) {
      let garbage = '';
      for (let k = 0; k < 2000; k++) garbage += String(k);
      g.put('v' + i + garbage.slice(0, i) + uni);
      gc();
      out.push(g.value);
    }
    try { g.putAndThrow(big.slice(0, 7) + uni); } catch (e) { out.push(String(e)); }
    gc();
    out.push(g.value, g.lengths());
    g.putUpper(uni + big.slice(0, 50));
    out.push(g.value, g.all('|'), g.lengths());
    return out;
  };
  const l0 = stringsRead();
  const a = see(ready(N.Keeper));
  const reads = stringsRead() - l0;
  const b = see(ready(J.Keeper));
  // The constructor, each put and putAndThrow (which throws) keep one string (read once when the call returns); putUpper and all read their parameter.
  if (a !== b || reads !== 9) failures++;
  print('keep', a === b, reads, a === b ? '' : a.slice(0, 300) + ' <> ' + b.slice(0, 300));
}
// Throwing calls do not leak what they copied: 3000 calls that keep and throw a 200 KB string (a leak: 600 MB+).
{
  gc();
  const m0 = peakRss();
  for (let i = 0; i < 3000; i++) {
    try { N.throwsWith(big, 1); } catch (e) {}
    try { N.throwsAfterRead(big, 1); } catch (e) {}
    try { N.fails(big, 1); } catch (e) {}
  }
  gc();
  const grows = (peakRss() - m0) / 1048576;
  print('throws', grows < 100, Math.round(grows));
}
// Async exports: their string parameters are copied before leaving the JavaScript thread.
Promise.all([N.passAsync(uni), N.upperAsync(uni), N.passAsync(big), N.fillAsync(5)]).then((r) => {
  const expected = [J.passAsync(uni), J.upperAsync(uni), J.passAsync(big), J.fillAsync(5)];
  return Promise.all(expected).then((e) => {
    const ok = see(r) === see(e);
    if (!ok) failures++;
    print('async', ok);
  });
}).then(() => {
  // Typed arrays returned: what JavaScript sees is the same.
  for (const n of [0, 1, 7, 1000]) {
    testCase('fillF64-' + n, () => N.fillF64(n), () => J.fillF64(n));
    testCase('fillI32-' + n, () => N.fillI32(n), () => J.fillI32(n));
    testCase('series-' + n, () => N.series(n), () => J.series(n));
  }
  testCase('emptyF64', () => N.emptyF64(), () => J.emptyF64());
  testCase('sum', () => N.sum(N.fillF64(100)), () => J.sum(J.fillF64(100)));
  // The typed arrays of a returned record count for the collector, like a returned typed array.
  const e0 = heapInfo('hermes_externalBytes');
  const saved = [];
  for (let i = 0; i < 10; i++) saved.push(N.series(100000));
  const grows = heapInfo('hermes_externalBytes') - e0;
  print('external', grows >= 10 * 100000 * 8, grows);
  // Many big results dropped at once: the collector frees them (before: 2 GB for this loop on the host).
  const m0 = peakRss();
  for (let i = 0; i < 200; i++) N.series(1000000);
  const peak = (peakRss() - m0) / 1048576;
  print('peak', peak < 400, Math.round(peak), saved.length);
  print('failures', failures, JSON.stringify(bad));
  done();
});
`;

for (const v of VERSIONS) {
  test(`boundary (Hermes ${v}): strings read only when needed and typed arrays returned without a copy, with the JavaScript result`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const l = run(runner(FIXTURE, v, { defines: ['XTR_READS'] }), FIXTURE, SCENARIO);
    assert.deepEqual(l.failures, ['0', '[]']);
    assert.deepEqual(l.keep, ['true', '9', '']);
    assert.deepEqual(l.async, ['true']);
    assert.equal(l.throws[0], 'true', `throwing calls grew ${l.throws[1]} MB`);
    assert.equal(l.external[0], 'true', `external bytes ${l.external[1]}`);
    assert.equal(l.peak[0], 'true', `peak ${l.peak[1]} MB`);
  });
}

test('boundary: the bridge runs clean under AddressSanitizer', { skip: hermes(VERSIONS[1]) === undefined && 'no Hermes on the host' }, () => {
  const l = run(runner(FIXTURE, VERSIONS[1], { san: 'address', defines: ['XTR_READS'] }), FIXTURE, SCENARIO);
  assert.deepEqual(l.failures, ['0', '[]']);
  assert.deepEqual(l.keep, ['true', '9', '']);
});
