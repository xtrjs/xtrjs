// Three compiler bugs that predated the stores: the same results and errors as JavaScript (with Hermes's messages).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/old_bugs.ts';
import { compareWithRust, emitFile, type Case } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';

const filePath = fileURLToPath(new URL('./fixtures/old_bugs.ts', import.meta.url));
// V8's messages translated into Hermes's (the app's engine), as in element-write.test.ts.
const fromHermes = (s: string): string =>
  s
    .replace(/Cannot read properties of undefined \(reading '(-?\d+)'\)/, 'Cannot convert undefined value to object')
    .replace(/Cannot read properties of undefined \(reading '(.*)'\)/, "Cannot read property '$1' of undefined")
    .replace(/Cannot set properties of undefined \(setting '(.*)'\)/, "Cannot set property '$1' of undefined");

test('old compiler bugs: the fixture compiles without diagnostics', () => {
  assert.deepEqual(emitFile(filePath).diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), []);
});

test('old compiler bugs: element of an array in a Map, both indices out of range, ++ through an index of the same field', () => {
  const calls: [string, string][] = [];
  const add = (rs: string, js: string) => calls.push([rs, fromHermes(js)]);
  for (const op of [0, 1, 2, 3]) for (const [k, i] of [[1, 0], [1, 2], [2, 0]]) add(`inMap(${op}, ${k}, ${i})`, f.inMap(op, k, i));
  for (const i of [0, 2]) for (const j of [0, 2]) add(`bothOut(${i}, ${j})`, f.bothOut(i, j));
  for (const what of [0, 1, 2, 3, 4, 5]) for (const back of [1, 2]) add(`increment(${what}, ${back})`, f.increment(what, back));
  const cases: Case[] = calls.map(([rs, js]) => ({ rs: `(${rs} == ${rsStrLit(js)})`, js: true, ty: 'bool' }));
  // At length it appends NaN, as in JavaScript.
  for (const i of [0, 2, 3]) cases.push({ rs: `inMapNoTry(${i}, 0.5).unwrap()`, js: f.inMapNoTry(i, 0.5), ty: 'f64' });
  assert.deepEqual(compareWithRust(emitFile(filePath).code, cases), []);
});
