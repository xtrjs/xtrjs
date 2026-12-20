// `this.#f[i]!.push(v)` and the like with an unproven index: in range it changes the element and out of range it is
// the Hermes TypeError, as in JavaScript; never the "RefCell already mutably borrowed" panic the index check gave
// by asking for the field again while its mutable borrow was taken (tests/fixtures/guard.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/guard.ts';
import { compareWithRust, emitFile, type Case } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const filePath = fileURLToPath(new URL('./fixtures/guard.ts', import.meta.url));
// V8's messages translated into Hermes's (the app's engine); the last test checks this with real Hermes.
const fromHermes = (s: string): string =>
  s
    .replace(/Cannot read properties of undefined \(reading '(-?\d+)'\)/, 'Cannot convert undefined value to object')
    .replace(/Cannot read properties of undefined \(reading '(.*)'\)/, "Cannot read property '$1' of undefined")
    .replace(/Cannot set properties of undefined \(setting '(.*)'\)/, "Cannot set property '$1' of undefined");
const equalStr = (rs: string, js: string): Case => ({ rs: `(${rs} == ${rsStrLit(js)})`, js: true, ty: 'bool' });
const IDX = [0, 1, 2, -1, 5];
// testCase(what, …): 0 push, 1 pop, 2 splice, 3 write a[i]![0], 4 a[i]![0] = (a[i]![0] + 1) | 0 (in range), 5 a[i]![0]++,
// 8 a[i]![0] += 1.5, 6 a[i]![j]!.push, 7 m.get(k)!.push, 9 through an alias of this, 10 a[i]!.length = 0,
// 11 records[i]!.tags.push, 12 this.#other.lists[i]!.push, 13 m.get(k)![i]!.push, 14 m.get(k)![i]![0] = v.
const WHICH = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

const calls = (): [string, string][] => {
  const r: [string, string][] = [];
  for (const what of WHICH) for (const i of IDX) for (const j of what === 6 || what >= 13 ? [0, 1, 2] : [0]) if (what !== 4 || (i >= 0 && i < 2)) r.push([`testCase(${what}, ${i}, ${j})`, fromHermes(f.testCase(what, i, j))]);
  for (const i of IDX) {
    r.push([`inherited(${i})`, fromHermes(f.inherited(i))]);
    r.push([`outside(${i})`, fromHermes(f.outside(i))]);
  }
  return r;
};

test('guard: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), []);
});

test('guard: this.#f[i]!.push(v) with an unproven index, in and out of range: the same as JavaScript, no panic', () => {
  const { code } = emitFile(filePath);
  // The app's repro: in range, the new length; out of range, the Hermes TypeError for `x!.push`.
  const typeError = (rs: string, msg: string): Case => ({ rs: `(match ${rs} { Err(e) => e.name() == "TypeError" && e.message_utf8().unwrap_or_default() == ${JSON.stringify(msg)}, Ok(_) => false })`, js: true, ty: 'bool' });
  const cases: Case[] = [
    { rs: 'tsn_val(repro(0))', js: f.repro(0), ty: 'i32' },
    { rs: 'tsn_val(repro(1))', js: f.repro(1), ty: 'i32' },
    typeError('repro(2)', "Cannot read property 'push' of undefined"),
    typeError('repro(-1)', "Cannot read property 'push' of undefined"),
  ];
  assert.throws(() => f.repro(2), (e: unknown) => e instanceof TypeError && /reading 'push'/.test(e.message));
  for (const [rs, js] of calls()) cases.push(equalStr(rs, js));
  // `a[i]![0] = (a[i]![0] + 1) | 0` out of range: JS throws when evaluating the value (after the left-hand index),
  // and native code checks the left side first: XTR's TypeError (`x!` failed), also catchable.
  const line = readFileSync(filePath, 'utf8').split('\n').findIndex((l) => l.includes('this.#lists[i]![0] = (')) + 1;
  for (const i of [2, -1, 5]) cases.push(equalStr(`testCase(4, ${i}, 0)`, `TypeError: XTR: non-null assertion failed: this.#lists[i]! is undefined (guard.ts:${line})`));
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('guard: the translated TypeErrors are the Hermes ones', { skip: !hermes() && 'Hermes is not in the React Native cache' }, () => {
  const ls = calls();
  const output = inHermes(`${scriptOf(filePath)}\n${ls.map(([rs]) => `print(${rs});`).join('\n')}\n`).trim().split('\n');
  assert.deepEqual(output, ls.map(([, js]) => js));
});
