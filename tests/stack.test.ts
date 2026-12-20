// Errors thrown by native code point at the *.xtr.ts file (docs/crash-reporting.md): through the real bridge in Hermes
// (tests/bridge.ts, fixture tests/fixtures/stack.ts), the error that reaches JavaScript has the same class, name and
// message as the one the same file throws as plain JavaScript, and its `stack` starts with the XTR frames, innermost
// first, in the format Hermes and V8 use (`    at name (file:line:col)`), so error reporters (Sentry, Crashlytics,
// Bugsnag) parse them like any other frame; the frames Hermes adds (`at areaOf (native)` and the JavaScript callers)
// follow unchanged. A rethrown error keeps the frames of where it was created; an error that native code catches costs
// nothing at the boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';
import { run, runner } from './bridge.ts';
import { validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/stack.ts', import.meta.url));
const SRC = readFileSync(FIXTURE, 'utf8');
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

/** `stack.ts:line:col` of the n-th occurrence (from 0) of `fragment` in the fixture. */
function frameAt(fragment: string, n = 0): string {
  let i = -1;
  for (let k = 0; k <= n; k++) i = SRC.indexOf(fragment, i + 1);
  assert.ok(i >= 0, fragment);
  const before = SRC.slice(0, i).split('\n');
  return `stack.ts:${before.length}:${before[before.length - 1].length + 1}`;
}

const SCENARIO = `
// The frames of a stack that point at the fixture (the XTR frames), and whether Hermes's own frame of the call follows.
function frames(e) {
  return String(e.stack).split('\\n').filter((l) => /\\(stack\\.ts:\\d+:\\d+\\)$/.test(l)).map((l) => l.trim().slice(3)).join('|');
}
function testCase(name, nat, js, native) {
  let a, b;
  try { a = 'ok ' + nat(); } catch (e) {
    const s = String(e.stack);
    const header = s.slice(0, s.indexOf('\\n    at '));
    a = 'throws ' + e.name + ': ' + e.message + ' ' + (e instanceof Error) + ' ' + Object.getPrototypeOf(e).constructor.name;
    print(name + '.frames', frames(e));
    print(name + '.header', JSON.stringify(header === String(e)));
    print(name + '.native', JSON.stringify(s.includes('\\n    at ' + native + ' (native)')));
  }
  try { b = 'ok ' + js(); } catch (e) { b = 'throws ' + e.name + ': ' + e.message + ' ' + (e instanceof Error) + ' ' + Object.getPrototypeOf(e).constructor.name; }
  print(name + '.equal', JSON.stringify(a === b), JSON.stringify(a), JSON.stringify(b));
}
testCase('area', () => N.areaOf(-1), () => J.areaOf(-1), 'areaOf');
testCase('areaOk', () => N.areaOf(1), () => J.areaOf(1), 'areaOf');
testCase('sum', () => N.sumAll([]), () => J.sumAll([]), 'sumAll');
testCase('stop', () => N.stopIndex(''), () => J.stopIndex(''), 'stopIndex');
testCase('rethrows', () => N.rethrows(-2), () => J.rethrows(-2), 'rethrows');
testCase('recovers', () => N.recovers(-2), () => J.recovers(-2), 'recovers');
testCase('counter', () => new N.Counter().add(11), () => new J.Counter().add(11), 'add');
testCase('generic', () => N.firstName([]), () => J.firstName([]), 'firstName');
testCase('digits', () => N.digits(1, 101), () => J.digits(1, 101), 'digits');
testCase('deep', () => N.deep(3), () => J.deep(3), 'deep');
testCase('tooDeep', () => N.deep(500), () => J.deep(500), 'deep');
// An async export rejects with the same frames (the error is created on the JavaScript thread when the call returns).
N.areaLater(-1).then(
  (v) => { print('async.frames', 'resolved ' + v); done(); },
  (e) => { print('async.frames', frames(e)); print('async.message', JSON.stringify(e.name + ': ' + e.message)); done(); },
);
`;

test('errors thrown by native code carry the XTR frames in their stack', { skip: !VERSIONS.some((v) => hermes(v)) && 'no Hermes in the React Native cache' }, () => {
  const area = [`checkRadius (${frameAt('new RangeError')})`, `areaOf (${frameAt('checkRadius(r);')})`];
  const expected: Record<string, string> = {
    area: area.join('|'),
    sum: `sumAll (${frameAt('xs.reduce')})`,
    stop: `stopIndex (${frameAt('new InvalidStop')})`,
    // The frames of where the error was created and the call that caught it; `throw e` adds none.
    rethrows: [...area, `rethrows (${frameAt('areaOf(r)', 0)})`].join('|'),
    counter: `Counter.add (${frameAt("new Error('too much')")})`,
    generic: [`first (${frameAt("new TypeError('empty list')")})`, `firstName (${frameAt('first(xs)')})`].join('|'),
    digits: `digits (${frameAt('x.toFixed(d)')})`,
    deep: [`deep (${frameAt("new Error('bottom')")})`, ...Array(3).fill(`deep (${frameAt('deep(n - 1)')})`)].join('|'),
  };
  for (const v of VERSIONS) {
    if (!hermes(v)) continue;
    const r = run(runner(FIXTURE, v), FIXTURE, SCENARIO);
    for (const c of ['area', 'areaOk', 'sum', 'stop', 'rethrows', 'recovers', 'counter', 'generic', 'digits', 'deep', 'tooDeep']) {
      assert.equal(r[`${c}.equal`]?.[0], 'true', `${v} ${c}: ${r[`${c}.equal`]?.join(' ')}`);
    }
    for (const [c, m] of Object.entries(expected)) {
      assert.equal(r[`${c}.frames`]?.join(' '), m, `${v} ${c}`);
      assert.equal(r[`${c}.header`]?.[0], 'true', `${v} ${c}: the stack starts with String(e)`);
      assert.equal(r[`${c}.native`]?.[0], 'true', `${v} ${c}: Hermes's frame of the call is kept`);
    }
    assert.equal(r['async.frames']?.join(' '), [...area, `areaLater (${frameAt('areaOf(r)', 2)})`].join('|'), v);
    assert.equal(r['async.message']?.join(' '), JSON.stringify('RangeError: radius must be positive'));
    // No error, no frames; a deep recursion keeps only the innermost frames.
    assert.equal(r['areaOk.frames'], undefined);
    assert.equal(r['recovers.frames'], undefined);
    const deep = r['tooDeep.frames'].join(' ').split('|');
    assert.equal(deep.length, 64, `${v}: ${deep.length} frames`);
    assert.equal(deep[0], `deep (${frameAt("new Error('bottom')")})`);
  }
});

test('the generated Rust names each site after the *.xtr.ts function, file and line', () => {
  const v = validate([FIXTURE], { jsi: true });
  assert.deepEqual(v.diagnostics, []);
  const code = v.emitted!.code;
  // One static table of sites; the success path only references an entry.
  assert.match(code, /static TSN_SITES: \[TsnSite; \d+\] = \[/);
  assert.match(code, /TsnSite \{ f: "checkRadius", a: "stack\.ts", l: 5, c: 20 \}/);
  assert.match(code, /TsnSite \{ f: "first", a: "stack\.ts", l: 57, c: 30 \}/);
});
