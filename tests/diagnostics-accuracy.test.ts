// Diagnostics that must say what is actually wrong: the right code for the right case, and messages that match the rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emit } from './support.ts';

const messages = (src: string) => emit(src).diagnostics.map((d) => `${d.code} ${d.message}`);

test('a record field named push that holds a function is reported like any other such field, not as a typed array', () => {
  const src = (name: string) => `type R = { ${name}: (x: f64) => void };\nexport function f(r: R): void { r.${name}(1); }\n`;
  assert.deepEqual(messages(src('push')), messages(src('add')).map((m) => m.replaceAll('add', 'push')));
});

test('`export default function` is TSN044 in the compiler too, not only in Babel/Metro', () => {
  const src = 'export default function f(x: f64): f64 { return x; }\n';
  const d = emit(src).diagnostics.filter((x) => x.code === 'TSN044');
  assert.equal(d.length, 1, JSON.stringify(emit(src).diagnostics));
  assert.deepEqual([d[0].line, d[0].col], [1, 1]);
});

test('`export default <value>` is TSN044 in the compiler', () => {
  const src = 'export function f(x: f64): f64 { return x; }\nexport default f;\n';
  assert.ok(emit(src).diagnostics.some((d) => d.code === 'TSN044'), JSON.stringify(emit(src).diagnostics));
});

test('TSN048 does not claim that only caught errors accept instanceof', () => {
  const m = messages('export function f(x: f64): boolean { return x instanceof Error; }').find((x) => x.startsWith('TSN048'));
  assert.ok(m);
  assert.match(m, /instance of a class/);
});

test('TSN010 for a default object parameter of an async function states a rule, without "yet"', () => {
  const m = messages('export async function f(xs: Float64Array = new Float64Array(1)): Promise<f64> { return xs[0] ?? 0; }').find((x) => x.startsWith('TSN010'));
  assert.ok(m, 'expected TSN010');
  assert.doesNotMatch(m, /\byet\b/);
});
