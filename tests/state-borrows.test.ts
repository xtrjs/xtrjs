// Both branches together: an exported class (state.ts) with typed arrays as #private fields and borrows in its
// methods (borrows), with the real bridge in Hermes against the JavaScript version of the file; and TSN096 on the
// members of an exported class (the bridge writes back just as in an exported function).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { validate, sourceHash } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { hermes, scriptOf } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = join(root, 'tests/fixtures/state-borrows.ts');
const VERSION = '260318099.0.9';

function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-state-p-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, src);
  return validate([file], { jsi: true }).diagnostics;
}

test('state + borrows: the fixture compiles without diagnostics', () => {
  assert.deepEqual(validate([FIXTURE], { jsi: true }).diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
});

const BOXED = 'type Boxed = { v: Float64Array; n: i32 };\n';
for (const [what, src] of [
  ['a method', `${BOXED}export class A { #x: f64 = 1; touches(c: Boxed): void { c.v[0] = this.#x; c.n = 2; } }`],
  ['a setter', `${BOXED}export class A { #x: f64 = 1; set boxed(c: Boxed) { c.n = 3; } }`],
  ['the constructor', `${BOXED}export class A { #x: f64 = 1; constructor(c: Boxed) { c.n = 3; } }`],
]) {
  test(`state + borrows: ${what} of an exported class that changes a record with a typed array is TSN096`, () => {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === 'TSN096'), JSON.stringify(ds.map((d) => `${d.code} ${d.message}`)));
  });
}

test('state + borrows: reading a record with a typed array in a method is not TSN096', () => {
  assert.deepEqual(diagnosticsOf(`${BOXED}export class A { #x: f64 = 1; reads(c: Boxed): f64 { return c.v[0] + this.#x; } }`).map((d) => d.code), []);
});

test(`state + borrows (Hermes ${VERSION}): the native module gives the same as JavaScript`, { skip: hermes(VERSION) === undefined && `no Hermes ${VERSION} on the host (see tests/hermes.ts)` }, () => {
  const out = mkdtempSync(join(tmpdir(), 'xtr-state-p-jsi-'));
  const src = readFileSync(FIXTURE, 'utf8');
  const h = sourceHash(src);
  const exports = validate([FIXTURE], { jsi: true }).emitted!.exports;
  const r = compileCrate([FIXTURE], out, { jsi: true, hashes: Object.fromEntries(exports.map((e) => [e.name, h])) });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const he = hermes(VERSION)!;
  const d = join(he.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(out, 'state_jsi');
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', '-O2', join(root, 'tests/c/state_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  const js = ts.transpileModule(transformSource('/app/state-borrows.xtr.ts', src, { dev: false })!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const script = `const N = (function () { var exports = {}; var module = { exports }; ${js}\n return exports; })();
const J = (function () { ${scriptOf(FIXTURE)}\n return { Mesh, total }; })();
function scenario(m) {
  const out = [];
  const a = new m.Mesh(6);
  out.push(a.size, a.product(), a.weightOf(3), m.total(a));
  out.push(a.raise(3, 2.25), a.raise(3, 1), a.weightOf(3), a.product());
  const ys = new Float64Array(6);
  a.copyYs(ys);
  out.push(Array.from(ys).join());
  const b = new m.Mesh(2);
  out.push(b.product(), a.product(), m.total(b));
  return out.join('\\n');
}
const native = scenario(N);
const js = scenario(J);
print(native === js ? 'same' : 'distinct');
print(native);
print('---');
print(js);
const v0 = liveHandles();
const k = new N.Mesh(3);
print('native', liveHandles() - v0, k.size);
done();
`;
  const f = join(out, 'script.js');
  writeFileSync(f, script);
  const e = spawnSync(bin, [f], { encoding: 'utf8' });
  assert.equal(e.status, 0, e.stdout + e.stderr);
  const [first, rest] = e.stdout.trimEnd().split('\n---\n');
  const [verdict, ...native] = first.split('\n');
  const lines = rest.split('\n');
  assert.equal(native.join('\n'), lines.slice(0, -1).join('\n'));
  assert.equal(verdict, 'same');
  assert.equal(lines.at(-1), 'native 1 3');
});
