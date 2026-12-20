// Crossings between imports (modules.ts), exported classes (state.ts) and borrows: per-file Rust names inside
// methods, the Release wrapper with imports and classes at once, and a consistent fallback across files (a module
// with classes uses either native code or JavaScript entirely, and its importers follow its hash). See docs/language.md#exported-classes-state-across-calls and
// docs/language.md#imports-between-files.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import ts from 'typescript';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { hashesWithImports, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import * as count from './fixtures/modules-state/count.xtr.ts';
import * as uses from './fixtures/modules-state/uses.xtr.ts';
import { compareWithRust, type Case } from './support.ts';
import { hermes } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = fileURLToPath(new URL('./fixtures/modules-state/', import.meta.url));
const BASE = join(dir, 'base.xtr.ts');
const COUNT = join(dir, 'count.xtr.ts');
const USES = join(dir, 'uses.xtr.ts');
const ALL = [BASE, COUNT, USES];

function emit() {
  const { program, diagnostics } = loadProgram(ALL);
  const out = emitRust(program);
  return { program, code: out.code, exports: out.exports, diagnostics: [...diagnostics, ...out.diagnostics] };
}

test('imports + exported classes + borrows: per-file names inside methods too; the same in Node and in Rust', () => {
  const { code, diagnostics } = emit();
  assert.deepEqual(diagnostics, []);
  // Three `rad` and two `Row`, each with its file's name; the class keeps its own (shared across the app).
  assert.equal((code.match(/fn tsn_m\d+_rad\(/g) ?? []).length, 3);
  assert.equal((code.match(/pub struct tsn_m\d+_Row /g) ?? []).length, 2);
  assert.match(code, /pub struct Account /);
  // The borrows in the methods carry the renamed record of their file.
  assert.match(code, /let f: &mut tsn_m\d+_Row = /);
  const row = /pub struct (tsn_m\d+_Row) \{ pub v/.exec(code)![1];
  const rows = (xs: [number, number][]) => `vec![${xs.map(([v, n]) => `${row} { v: ${v.toFixed(1)}_f64, n: ${n} }`).join(', ')}]`;
  const data: [number, number][] = [[1.5, 2], [-3, 7]];
  const cases: Case[] = [
    { rs: 'test(2.5)', js: count.test(2.5), ty: 'f64' },
    { rs: 'free(4.0)', js: count.free(4), ty: 'f64' },
    ...[0, 1].map((i): Case => ({ rs: `uses(&${rows(data)}, ${i})`, js: uses.uses(data.map(([v, n]) => ({ v, n })), i), ty: 'f64' })),
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('`import type` of an exported class: an instance from another module as a parameter (the importer wrapper follows the class wrapper)', () => {
  const d = mkdtempSync(join(tmpdir(), 'xtr-mod-state-'));
  writeFileSync(join(d, 'a.xtr.ts'), 'export class C { #n: f64 = 1; get n(): f64 { return this.#n; } }\nexport function f(c: C): f64 { return c.n; }\n');
  writeFileSync(join(d, 'b.xtr.ts'), "import type { C } from './a.xtr';\nexport function g(c: C): f64 { return c.n; }\n");
  const ds = validate([join(d, 'a.xtr.ts'), join(d, 'b.xtr.ts')], { jsi: true }).diagnostics;
  assert.deepEqual(ds, []);
});

// ---- the Release wrapper: imports and classes at once ----

type Mods = Record<string, Record<string, any>>;

/** Loads the Release wrapper (CommonJS, as Babel leaves it) of the three files with a fake global.__xtr. */
function loadBundle(sources: Record<string, string>, xtr: Record<string, unknown>): { mods: Mods; warnings: string[] } {
  const warnings: string[] = [];
  const ctx: Record<string, unknown> = { console: { warn: (m: string) => warnings.push(m), log() {} } };
  vm.createContext(ctx);
  vm.runInContext('globalThis.f64 = (x) => x;', ctx);
  (vm.runInContext('globalThis', ctx) as Record<string, unknown>).__xtr = xtr;
  const mods: Mods = {};
  const load = (file: string): Record<string, unknown> => {
    if (mods[file]) return mods[file];
    const code = transformSource(file, sources[file], { dev: false })!;
    const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} as Record<string, unknown> };
    mods[file] = module.exports;
    const req = (spec: string) => load(join(dir, spec.replace(/^\.\//, '').replace(/\.xtr$/, '.xtr.ts')));
    vm.runInContext(`(function (module, exports, require) {${js}\n})`, ctx)(module, module.exports, req);
    return module.exports;
  };
  for (const f of Object.keys(sources)) load(f);
  return { mods, warnings };
}

/** A fake global.__xtr with each export's hash: functions return 'native <name>'; the class keeps its state. */
function fakeNative(sin: string[] = []): Record<string, unknown> {
  const { program, exports } = emit();
  const hashOf = hashesWithImports(program);
  const n: Record<string, any> = { __hashes: Object.fromEntries(exports.map((f) => [f.name, hashOf.get(f.loc.file)])) };
  for (const f of exports) n[f.name] = () => `native ${f.name}`;
  n.Account__constructor = (self: any) => {
    self.__native = true;
  };
  n.Account__sum = function (this: any) {
    return this.__native === true ? 'native sum' : 'a JS instance in a native method';
  };
  for (const s of sin) delete n[s];
  return n;
}

const sources = (changes: Record<string, string> = {}) => Object.fromEntries(ALL.map((f) => [f, readFileSync(f, 'utf8') + (changes[f] ?? '')]));

test('Release wrapper: with a build of the same version, the three modules use native code (the class too)', () => {
  const n = fakeNative();
  const { mods, warnings } = loadBundle(sources(), n);
  assert.deepEqual(warnings, []);
  assert.equal(mods[BASE].twice, n.twice);
  assert.equal(mods[COUNT].free, n.free);
  assert.equal(mods[USES].uses, n.uses);
  const c = new mods[COUNT].Account();
  assert.equal(c.sum(1), 'native sum');
  assert.equal(c.total, 'native Account__get__total');
});

test('Release wrapper: if what the module with classes imports changed, that whole module (class included) and its importers use JavaScript', () => {
  const { mods, warnings } = loadBundle(sources({ [BASE]: '// change\n' }), fakeNative());
  // The class is the JavaScript one: its state is JS from start to finish.
  const c = new mods[COUNT].Account();
  assert.equal(c.sum(1), 5);
  assert.equal(c.mark(0), 3);
  assert.equal(mods[COUNT].free(4), count.free(4));
  assert.equal(mods[USES].uses([{ v: 1, n: 2 }], 0), uses.uses([{ v: 1, n: 2 }], 0));
  assert.equal(mods[BASE].twice(2), 4);
  assert.ok(warnings.some((a) => a.includes('count.xtr.ts') && a.includes('or of a file it imports')), warnings.join('\n'));
  assert.ok(warnings.some((a) => a.includes('uses.xtr.ts')), warnings.join('\n'));
});

test('Release wrapper: if only the importer of the module with classes changed, the importer uses JavaScript and the class module stays native', () => {
  const n = fakeNative();
  const { mods } = loadBundle(sources({ [USES]: '// change\n' }), n);
  assert.equal(new mods[COUNT].Account().sum(1), 'native sum');
  assert.equal(mods[COUNT].free, n.free);
  assert.notEqual(mods[USES].uses, n.uses);
  // uses in JS calls the module's `free` (the native one): only numbers cross, no instance.
  assert.equal(mods[USES].uses([{ v: 1, n: 2 }], 0), 'native free0native withRad');
});

test('Release wrapper: if the native side lacks a class member, its whole module uses JavaScript; the others do not change', () => {
  const n = fakeNative(['Account__mark']);
  const { mods } = loadBundle(sources(), n);
  // The JavaScript class (its methods call base's `twice`, which is native: here the fake one).
  const p = mods[COUNT].Account.prototype;
  assert.notEqual(p.sum, n.Account__sum);
  assert.notEqual(Object.getOwnPropertyDescriptor(p, 'total')!.get, n.Account__get__total);
  assert.equal(new mods[COUNT].Account().sum(1), '0native twice3');
  assert.notEqual(mods[COUNT].free, n.free);
  // The hashes of base and uses match: native (uses's native code calls count's Rust, without instances).
  assert.equal(mods[BASE].twice, n.twice);
  assert.equal(mods[USES].uses, n.uses);
});

// ---- the real bridge in Hermes: the crate of the three files and its Release wrapper ----

const VERSION = '260318099.0.9';

test(`Hermes ${VERSION}: imports and an exported class through the JSI bridge give the same as Node`, { skip: hermes(VERSION) === undefined && `no Hermes ${VERSION} on the host (see tests/hermes.ts)` }, () => {
  const { program, exports } = emit();
  const hashOf = hashesWithImports(program);
  const out = mkdtempSync(join(tmpdir(), 'xtr-mod-state-jsi-'));
  const r = compileCrate(ALL, out, { jsi: true, hashes: Object.fromEntries(exports.map((f) => [f.name, hashOf.get(f.loc.file) ?? ''])) });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const h = hermes(VERSION)!;
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(out, 'state_jsi');
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', '-O1', join(root, 'tests/c/state_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  // The three modules as in the bundle: each one with its require.
  const modulo = (f: string) => {
    const js = ts.transpileModule(transformSource(f, readFileSync(f, 'utf8'), { dev: false })!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    return `${JSON.stringify(f.split('/').pop()!.replace('.xtr.ts', ''))}: function (module, exports, require) {${js}\n}`;
  };
  const script = `
globalThis.f64 = (x) => x;
const warnings = [];
console = { warn: (m) => warnings.push(m), log: print };
const defs = { ${ALL.map(modulo).join(',\n')} };
const cache = {};
function req(spec) {
  const k = spec.replace(/^\\.\\//, '').replace(/\\.xtr(\\.ts)?$/, '');
  if (cache[k]) return cache[k];
  const module = { exports: {} };
  cache[k] = module.exports;
  defs[k](module, module.exports, req);
  return module.exports;
}
const C = req('./count.xtr'), U = req('./uses.xtr');
const alive0 = liveHandles();
const c = new C.Account();
const out = [liveHandles() - alive0, c.sum(2.5), c.sum(1), c.mark(1), c.mark(0), c.total, C.test(2.5), C.free(4), U.uses([{ v: 1.5, n: 2 }, { v: -3, n: 7 }], 1), warnings.length];
print(JSON.stringify(out));
done();
`;
  const f = join(out, 'script.js');
  writeFileSync(f, script);
  const x = spawnSync(bin, [f], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stdout + x.stderr);
  const c = new count.Account();
  const expected = [1, c.sum(2.5), c.sum(1), c.mark(1), c.mark(0), c.total, count.test(2.5), count.free(4), uses.uses([{ v: 1.5, n: 2 }, { v: -3, n: 7 }], 1), 0];
  assert.equal(x.stdout.trim(), JSON.stringify(expected));
});
