// Typed arrays as fields of records and classes (tests/fixtures/typed_fields.ts): same results in Node and in Rust.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as M from './fixtures/typed_fields.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/typed_fields.ts', import.meta.url));

test('typed arrays in record and class fields: same as in Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const n of [0, 1, 3, 6]) {
    for (const f of ['records', 'localBorrow', 'nested'] as const) cases.push({ rs: `${f}(${n})`, js: M[f](n), ty: 'arr' });
  }
  for (const xs of [[], [1.5], [3, -7.25, 2, 9, 4.5, 0, -1]]) cases.push({ rs: `cls(&vec![${xs.map(rsF64).join(', ')}])`, js: M.cls(new Float64Array(xs)), ty: 'arr' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

const B = 'type B = { n: i32; xs: Float64Array };\n';
const rejections: [string, string, string][] = [
  // A parameter is not stored: in JS the record and the caller would share the buffer.
  ['TSN017', `${B}export function f(a: Float64Array): f64 { const b: B = { n: 1, xs: a }; return b.xs[0]; }`, 'a }'],
  // A view is not stored.
  ['TSN017', `${B}export function f(): f64 { const a = new Float64Array(4); const b: B = { n: 1, xs: a.subarray(1) }; return b.xs[0]; }`, 'a.subarray'],
  // A stored local is moved.
  ['TSN017', `${B}export function f(): f64 { const a = new Float64Array(4); const b: B = { n: 1, xs: a }; return a[0]; }`, 'a[0]'],
  // The same array twice.
  ['TSN017', `${B}type C = { p: Float64Array; q: Float64Array };\nexport function f(): f64 { const a = new Float64Array(4); const c: C = { p: a, q: a }; return 0; }`, 'a }'],
  // An export that changes a typed array inside a parameter: across the bridge it would be a copy.
  ['TSN096', `${B}export function f(b: B): void { b.xs[0] = 1; }`, 'b: B'],
  // Typed arrays as Array elements or Map values: still unsupported.
  ['TSN011', 'export function f(a: Float64Array[]): f64 { return 0; }', 'Float64Array'],
  // An optional typed array in a record: not yet.
  ['TSN099', 'type O = { xs?: Float64Array };\nexport function f(): f64 { return 0; }', 'xs?'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 120)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}

// ---- at the boundary, with the real bridge (xtr_jsi.cpp) in Hermes ----
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { hermes, scriptOf } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FFI = join(root, 'tests/fixtures/ffi_typed_fields.ts');

const SCENARIO = `
function scenario(m) {
  const out = [];
  const xs = new Float64Array([1.5, -2, 3, NaN]);
  const s = { name: 'ab', xs, marks: new Uint8Array([1, 2, 255]) };
  out.push(m.summary(s), s.xs === xs, xs.join());
  // A view over another buffer as a field: it reads the same.
  const base = new Float64Array([9, 8, 7, 6, 5]);
  out.push(m.summary({ name: '', xs: base.subarray(1, 4), marks: new Uint8Array(1) }));
  const c = m.create(4);
  out.push(c.name, c.xs instanceof Float64Array, c.marks instanceof Uint8Array, c.xs.join(), c.marks.join(), c.xs.length);
  const e = m.scaled(s, 2);
  out.push(e.xs !== s.xs, e.marks !== s.marks, e.xs.join(), e.marks.join(), s.xs.join());
  const cs = m.layers(3);
  out.push(cs.length, cs.map((k) => k.weight.join() + '|' + k.ids.join()).join(';'), cs[1].weight instanceof Float32Array, m.weights(cs));
  out.push(m.summary({ name: 'x', xs: new Float64Array(base.buffer, 8, 2), marks: new Uint8Array([3]) }));
  return out.join('\\n');
}
const native = scenario(__xtr);
const js = scenario(globalThis);
print(native === js ? 'same' : 'distinct');
print(native);
print('---');
print(js);
`;

const V = '260318099.0.9';
test(`typed arrays in record fields at the boundary (Hermes ${V}): the bridge gives the same as JavaScript`, { skip: hermes(V) === undefined && `no Hermes ${V} on the host (see tests/hermes.ts)` }, () => {
  const out = mkdtempSync(join(tmpdir(), 'xtr-typed-jsi-'));
  const r = compileCrate([FFI], out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const h = hermes(V)!;
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(h.dir, 'typed_fields_jsi');
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', '-O1', join(root, 'tests/c/dates_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'xtr-typed-js-'));
  const f = join(dir, 'script.js');
  writeFileSync(f, scriptOf(FFI) + SCENARIO);
  const x = spawnSync(bin, [f], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stdout + x.stderr);
  const [verdict, ...rest] = x.stdout.trimEnd().split('\n');
  const [native, js] = rest.join('\n').split('\n---\n');
  assert.equal(native, js);
  assert.equal(verdict, 'same');
});
