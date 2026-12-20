// Top-level constants (`const R = 6371000;`): numbers (a Rust `const`), booleans and strings.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as k from './fixtures/constants.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/constants.ts', import.meta.url));

test('constants: a Rust const per number or boolean; a string, its literal at each use', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /const tsn_c_R: f64 = 6371000_f64;/);
  assert.match(code, /const tsn_c_D: f64 = \(2_f64 \* tsn_c_R\);/);
  assert.match(code, /const tsn_c_N: i32 = 4_i32;/);
  assert.doesNotMatch(code, /tsn_c_NAME/);
  // Each function declares the constants it uses as locals.
  // An integer local const with an exact value: an i64 read as f64 where needed (see number.test.ts).
  assert.match(code, /fn shadow\(mut x: f64\) -> f64 \{\n    \/\* xtr: shadow @ [^\n]* \*\/\n    let R: i64 = 1_i64;/);
  assert.match(code, /fn greeting\(mut n: i32\) -> TsnStr \{\n    let NAME: TsnStr = TsnStr::from_slice/);
});

test('constants: the same in Node and in Rust', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  for (const x of [0, 1.5, -2]) {
    cases.push({ rs: `scale(${rsF64(x)})`, js: k.scale(x), ty: 'f64' });
    cases.push({ rs: `shadow(${rsF64(x)})`, js: k.shadow(x), ty: 'f64' });
    cases.push({ rs: `measures(${rsF64(x)})`, js: k.measures(x), ty: 'f64' });
  }
  cases.push({ rs: 'count()', js: k.count(), ty: 'i32' });
  cases.push({ rs: 'table()', js: k.table(), ty: 'arr' });
  cases.push({ rs: `sum(&[${[1, 2.5].map(rsF64).join(', ')}])`, js: k.sum(new Float64Array([1, 2.5])), ty: 'f64' });
  cases.push({ rs: 'byDefault(None)', js: k.byDefault(), ty: 'f64' });
  cases.push({ rs: `byDefault(Some(${rsF64(7)}))`, js: k.byDefault(7), ty: 'f64' });
  cases.push({ rs: 'odds()', js: k.odds(), ty: 'f64' });
  for (const n of [4, -3, 0]) {
    cases.push({ rs: `(greeting(${n}).to_string() == ${JSON.stringify(k.greeting(n))})`, js: true, ty: 'bool' });
    cases.push({ rs: `(classify(${n}).to_string() == ${JSON.stringify(k.classify(n))})`, js: true, ty: 'bool' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN102', 'const K = Math.sqrt(2);\nexport function f(): f64 { return K; }', 'Math.sqrt'],
  ['TSN102', 'const K = 2 ** 10;\nexport function f(): f64 { return K; }', '2 ** 10'],
  ['TSN102', 'const K = f();\nexport function f(): f64 { return 1; }', 'f()'],
  ['TSN102', "const S = 'a' + 'b';\nexport function f(): string { return S; }", "'a' + 'b'"],
  ['TSN102', 'const K: i32 = 1 + 2;\nexport function f(): i32 { return K; }', '1 + 2'],
  ['TSN014', 'const K: i32 = 1.5;\nexport function f(): i32 { return K; }', '1.5'],
  ['TSN013', 'const A: i32 = 1;\nconst B: f64 = A;\nexport function f(): f64 { return B; }', 'A;'],
  ['TSN064', 'const XS = [1, 2];\nexport function f(): f64 { return XS[0]; }', 'const XS'],
  ['TSN064', 'const X: string | undefined = undefined;\nexport function f(): f64 { return X === undefined ? 0 : 1; }', 'string | undefined'],
  ['TSN064', 'let K = 1;\nexport function f(): f64 { return K; }', 'let K'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 90)}»`, () => {
    const all = emit(body).diagnostics;
    const d = all.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(all)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1]);
  });
}
