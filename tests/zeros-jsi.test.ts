// -0 in the Sets and Maps that cross the real bridge (packages/xtrjs/cpp/xtr_jsi.cpp) in Hermes 0.5 and 0.9 (tests/bridge.ts),
// compared with the same file as JavaScript in the same Hermes. Hermes keeps -0 as is in new Set(array) and when
// copying a Set; a result Set must keep it (before, the bridge filled it with add, which stores 0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';
import { run, runner } from './bridge.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/zeros-jsi.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

const SCENARIO = `
function z(x) { return Object.is(x, -0) ? '-0' : String(x); }
function see(x) {
  if (x instanceof Set) return 'Set[' + Array.from(x).map(z).join(',') + ']' + x.size + (x.has(0) ? 'h' : '');
  if (x instanceof Map) return 'Map[' + Array.from(x).map((e) => z(e[0]) + ':' + see(e[1])).join(',') + ']';
  if (Array.isArray(x)) return '[' + x.map(see).join(',') + ']';
  if (x !== null && typeof x === 'object') return '{' + Object.keys(x).map((k) => k + ':' + see(x[k])).join(',') + '}';
  return typeof x === 'number' ? z(x) : String(x);
}
let failures = 0;
const bad = [];
function testCase(name, nat, js) {
  let a, b;
  try { a = see(nat()); } catch (e) { a = 'throws ' + e; }
  try { b = see(js()); } catch (e) { b = 'throws ' + e; }
  if (a !== b) { failures++; bad.push(name + ': ' + a + ' <> ' + b); }
}
const lists = [[], [-0], [0, -0], [-0, 0, 1], [1, -0, NaN, 2, -0], [3, 3, -0, -1.5]];
let seen = 0;
for (let i = 0; i < lists.length; i++) {
  const xs = lists[i];
  testCase('fromArray' + i, () => N.fromArray(xs), () => J.fromArray(xs));
  testCase('withAdd' + i, () => N.withAdd(xs), () => J.withAdd(xs));
  testCase('union' + i, () => N.union(xs, [0, 5]), () => J.union(xs, [0, 5]));
  testCase('union-b' + i, () => N.union([7], xs), () => J.union([7], xs));
  testCase('copy' + i, () => N.copy(new Set(xs)), () => J.copy(new Set(xs)));
  testCase('inBox' + i, () => N.inBox(xs), () => J.inBox(xs));
  testCase('map' + i, () => N.map(xs), () => J.map(xs));
  testCase('groups' + i, () => N.groups(xs), () => J.groups(xs));
  if (see(J.fromArray(xs)).indexOf('-0') >= 0) seen++;
}
print('seen', seen);
Promise.all(lists.map((xs) => N.fromArrayAsync(xs))).then((r) => Promise.all(lists.map((xs) => J.fromArrayAsync(xs))).then((e) => {
  if (see(r) !== see(e)) { failures++; bad.push('async: ' + see(r) + ' <> ' + see(e)); }
  print('failures', failures, JSON.stringify(bad));
  done();
}));
`;

for (const v of VERSIONS) {
  test(`-0 in Sets and Maps returned by the bridge (Hermes ${v}): the same as the file's JavaScript`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const l = run(runner(FIXTURE, v), FIXTURE, SCENARIO);
    // The scenario has cases where Hermes keeps -0 (otherwise the test would test nothing).
    assert.ok(Number(l.seen[0]) >= 4, `seen ${l.seen}`);
    assert.deepEqual(l.failures, ['0', '[]']);
  });
}
