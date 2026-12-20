// The ESLint plugin (xtrjs/eslint): the compiler's diagnostics in the editor, with ESLint 10, 9 and 8
// (flat config) and ESLint 8 with .eslintrc (the React Native 0.89 template).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { Linter as Linter10 } from 'eslint';
import { analyze } from '../packages/xtrjs/src/compiler/index.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { VALID as PRELUDE_VALID, VALUES as PRELUDE_VALUES, EXPECTED_VALUES as PRELUDE_EXPECTED } from './prelude-cases.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const plugin = require('../packages/xtrjs/src/eslint/index.cjs');
const tsParser = require('@typescript-eslint/parser');
const { Linter: Linter9 } = require('eslint9');
const { Linter: Linter8, ESLint: ESLint8 } = require('eslint8');

type Msg = { ruleId: string | null; message: string; line: number; column: number; endLine?: number; endColumn?: number; fatal?: boolean };

function app(fileMap: Record<string, string>): string {
  const p = mkdtempSync(join(tmpdir(), 'xtr-eslint-'));
  for (const [f, t] of Object.entries({ 'package.json': '{"name":"app"}', ...fileMap })) {
    mkdirSync(dirname(join(p, f)), { recursive: true });
    writeFileSync(join(p, f), t);
  }
  return p;
}

const CONFIG = [{ files: ['**/*.ts', '**/*.tsx'], languageOptions: { parser: tsParser } }, ...plugin.configs.recommended];

function lint(file: string, text = readFileSync(file, 'utf8'), L: typeof Linter10 = Linter10): Msg[] {
  const linter = new L({ configType: 'flat', cwd: '/' } as never);
  return (linter.verify(text, CONFIG as never, file) as Msg[]).map((m) => {
    assert.ok(!m.fatal, m.message);
    return m;
  });
}

const CENTER = `type Coordinate = { lat: f64; lng: f64 };

export function center(xs: Array<f64>, ys: Array<f64>): Coordinate {
  let lat: f64 = 0;
  let lng: f64 = 0;
  for (let i: i32 = 0; i < xs.length; i++) {
    lat += xs[i];
    lng += ys[i];
  }
  return { lat: lat / f64(xs.length), lng: lng / f64(ys.length) };
}
`;

// The same case with `bigint` (a type XTR does not have) instead of `f64`: TSN011. The bigint sums are also
// TypeScript errors; the tests look at the TSN011s.
const CENTER_BAD = CENTER.replace(/Array<f64>/g, 'Array<bigint>');

test('xtrjs/subset: the `center(xs: Array<f64>, …)` case reports nothing (Array<T>)', () => {
  const p = app({ 'calc/center.xtr.ts': CENTER });
  assert.deepEqual(lint(join(p, 'calc/center.xtr.ts')), []);
});

test('xtrjs/subset: `center(xs: Array<bigint>, …)` reports TSN011 at the column of `Array<bigint>`, with its range and the page', () => {
  const p = app({ 'calc/center.xtr.ts': CENTER_BAD });
  const ms = lint(join(p, 'calc/center.xtr.ts'));
  const tsn011 = ms.filter((m) => m.message.startsWith('TSN011 '));
  assert.equal(tsn011.length, 2, JSON.stringify(ms, null, 2));
  const [a, b] = tsn011;
  assert.equal(a.ruleId, 'xtrjs/subset');
  assert.deepEqual([a.line, a.column, a.endLine, a.endColumn], [3, 28, 3, 41]); // ESLint: 1-based columns
  assert.equal(CENTER_BAD.split('\n')[2].slice(a.column - 1, a.endColumn! - 1), 'Array<bigint>');
  assert.deepEqual([b.line, b.column], [3, 47]);
  assert.match(a.message, /unsupported type "Array<bigint>": use number \(or i32, f64\), boolean, string, a typed array \(Float64Array, .*Array<T>, Map<K, V>, Set<T>/);
  assert.match(a.message, /see file:\/\/.*\/docs\/errors\/TSN011\.md\)$/);
  // The same as the compiler, at the same place.
  const c = analyze(join(p, 'calc/center.xtr.ts'), CENTER_BAD).diagnostics.filter((d) => d.code === 'TSN011');
  assert.deepEqual(c.map((d) => [d.line, d.col]), tsn011.map((m) => [m.line, m.column]));
});

test('xtrjs/subset: a valid file reports nothing; the rule ignores plain .ts files', () => {
  const p = app({
    'calc/center.xtr.ts': CENTER.replace(/Array<f64>/g, 'Float64Array'),
    'App.ts': 'export const x: number = 1 == 1 ? 1 : 2;\n',
  });
  assert.deepEqual(lint(join(p, 'calc/center.xtr.ts')), []);
  assert.deepEqual(lint(join(p, 'App.ts')), []);
});

test('xtrjs/subset: the editor text (unsaved) takes precedence over the one on disk', () => {
  const p = app({ 'a.xtr.ts': 'export function f(x: f64): f64 { return x; }\n' });
  assert.deepEqual(lint(join(p, 'a.xtr.ts')), []);
  const ms = lint(join(p, 'a.xtr.ts'), 'export function f(x: bigint): f64 { return 1; }\n');
  assert.deepEqual(ms.map((m) => [m.message.split(' ')[0], m.line, m.column]), [['TSN011', 1, 22]]);
});

// ---- Parity with the build ----

/** The build diagnostics of an app: `xtr build` (all files) plus Babel/Metro (one by one). */
function fromBuild(p: string, files: string[]): string[] {
  const out = mkdtempSync(join(tmpdir(), 'xtr-crate-'));
  const all = [...compileCrate(files, out, { jsi: true }).diagnostics, ...files.flatMap((f) => analyze(f, readFileSync(f, 'utf8')).diagnostics)];
  return [...new Set(all.map((d) => `${d.file.slice(p.length + 1)}:${d.line}:${d.col} ${d.code} ${d.message}`))].sort();
}

function fromEslint(p: string, files: string[], L: typeof Linter10 = Linter10): string[] {
  return files
    .flatMap((f) =>
      // Only the compiler errors (the xtrjs/prefer-nullish and xtrjs/boundary-cost warnings have their own tests).
      lint(f, undefined, L).filter((m) => m.ruleId !== 'xtrjs/prefer-nullish' && m.ruleId !== 'xtrjs/boundary-cost').map((m) => {
        assert.equal(m.ruleId, 'xtrjs/subset');
        return `${f.slice(p.length + 1)}:${m.line}:${m.column} ${m.message.replace(/ \((not supported yet — contributions welcome, )?see [^ ]+\)$/, '')}`;
      }),
    )
    .sort();
}

const fixtures = join(root, 'tests/fixtures');
const VALID = readdirSync(fixtures).filter((f) => f.endsWith('.ts'));

const BAD_ONES: Record<string, string> = {
  // A TypeScript error.
  'ts.xtr.ts': 'export function f(x: f64): f64 { const y: boolean = x; return x; }\n',
  // What TypeScript accepts and XTR does not (toSorted: Hermes lacks it).
  'sorted.xtr.ts': 'export function s(a: Float64Array): Float64Array { return a.toSorted(); }\n',
  // The subset: several at once.
  'subset.xtr.ts': 'export function g(x: bigint, s: any): f64 {\n  var y = 1;\n  if (x == 2) return 1;\n  return y;\n}\n',
  // Rust generation (TSN102 a computed constant at top level, TSN045 a record with a method).
  'emit.xtr.ts': 'type R = { a: f64; m(): f64 };\nconst k = Math.sqrt(2);\nexport function h(r: R): f64 { return 0; }\n',
  // The C/JSI boundary (TSN041) and export default (TSN044, Babel/Metro only).
  'ffi.xtr.ts': 'export function install(x: f64): f64 { return x; }\nexport default function z(): f64 { return 1; }\n',
};

test('parity: on the valid fixtures and on files with errors from each phase, ESLint reports exactly what the compiler does', () => {
  // Each valid fixture in its own app (in a single one their names would clash), with the fixtures it imports.
  for (const f of VALID) {
    const text = readFileSync(join(fixtures, f), 'utf8');
    const imported = [...text.matchAll(/from '\.\/([\w-]+\.xtr)'/g)].map((m) => `${m[1]}.ts`);
    const q = app({ [f.replace(/\.ts$/, '.xtr.ts')]: text, ...Object.fromEntries(imported.map((g) => [g, readFileSync(join(fixtures, g), 'utf8')])) });
    const file = join(q, f.replace(/\.ts$/, '.xtr.ts'));
    assert.deepEqual(fromBuild(q, [file]), [], f);
    assert.deepEqual(fromEslint(q, [file]), [], f);
  }
  for (const [f, t] of Object.entries(BAD_ONES)) {
    const q = app({ [f]: t });
    const file = join(q, f);
    const build = fromBuild(q, [file]);
    assert.ok(build.length > 0, f);
    assert.deepEqual(fromEslint(q, [file]), build, f);
  }
});

test('cross-file parity: TSN042 (the same export in two files), as in `xtr build`; the same record in two files is no longer an error', () => {
  const p = app({
    'a/one.xtr.ts': 'type P = { x: f64 };\nexport function sum(a: f64, b: f64): f64 { return a + b; }\nexport function px(p: P): f64 { return p.x; }\n',
    'b/two.xtr.ts': 'export function sum(a: f64, b: f64): f64 { return a - b; }\n',
    'c/three.xtr.ts': 'type P = { x: f64 };\nexport function py(p: P): f64 { return p.x; }\n',
  });
  const files = ['a/one.xtr.ts', 'b/two.xtr.ts', 'c/three.xtr.ts'].map((f) => join(p, f));
  const build = fromBuild(p, files);
  assert.ok(build.some((l) => l.includes('TSN042')), build.join('\n'));
  assert.ok(!build.some((l) => l.includes('TSN045')), build.join('\n'));
  assert.deepEqual(fromEslint(p, files), build);

  const q = app({
    'a/one.xtr.ts': 'export function sum(a: f64, b: f64): f64 { return a + b; }\n',
    'b/two.xtr.ts': 'export function sum(a: f64, b: f64): f64 { return a - b; }\n',
  });
  const qf = ['a/one.xtr.ts', 'b/two.xtr.ts'].map((f) => join(q, f));
  const qb = fromBuild(q, qf);
  assert.deepEqual(qb, [`b/two.xtr.ts:1:17 TSN042 "sum" is already exported in ${qf[0]}:1: exports share the namespace of C and of global.__xtr`]);
  assert.deepEqual(fromEslint(q, qf), qb);
  // With ESLint 9 and 8 (flat config), the same.
  assert.deepEqual(fromEslint(q, qf, Linter9), qb);
  assert.deepEqual(fromEslint(q, qf, Linter8), qb);
});

test('parity with imports: import * as, re-exports and imported classes report nothing; their errors show up in place, as in `xtr build`', () => {
  const fx = join(fixtures, 'imports');
  const names = ['shapes.xtr.ts', 'extra.xtr.ts', 'barrel.xtr.ts', 'uses.xtr.ts'];
  const p = app(Object.fromEntries(names.map((n) => [`src/${n}`, readFileSync(join(fx, n), 'utf8')])));
  const files = names.map((n) => join(p, 'src', n));
  assert.deepEqual(fromBuild(p, files), []);
  assert.deepEqual(fromEslint(p, files), []);
  const q = app({
    'src/geo.xtr.ts': 'export type P = { x: f64 };\nexport function g(x: f64): f64 { return x + 1; }\n',
    'src/a.xtr.ts': "import * as geo from './geo.xtr';\nexport { type P } from './geo.xtr';\nfunction h(x: f64): f64 { return geo.g(x); }\nexport { h };\nexport function f(m: geo.P): f64 { const k = geo; return k.g(m.x); }\n",
  });
  const qf = ['src/geo.xtr.ts', 'src/a.xtr.ts'].map((f) => join(q, f));
  const qb = fromBuild(q, qf);
  assert.ok(qb.some((l) => l.includes('TSN101') && l.startsWith('src/a.xtr.ts:5:')), qb.join('\n'));
  assert.deepEqual(fromEslint(q, qf), qb);
});

test('xtrjs/subset with { project: false } ignores the other files; with { typescript: false } it silences the TSxxxx', () => {
  const p = app({
    'a.xtr.ts': 'export function sum(a: f64, b: f64): f64 { return a + b; }\n',
    'b.xtr.ts': 'export function sum(a: f64, b: f64): f64 { return a - b; }\n',
  });
  // Another app: with a file with errors, the build (and the rule) never get to compare the exports.
  const q = app({ 'c.xtr.ts': BAD_ONES['ts.xtr.ts'] });
  const verify = (file: string, opts: object) =>
    new Linter10({ cwd: '/' }).verify(readFileSync(file, 'utf8'), [{ files: ['**/*.ts'], languageOptions: { parser: tsParser }, plugins: { xtrjs: plugin }, rules: { 'xtrjs/subset': ['error', opts] } }] as never, file);
  assert.equal(verify(join(p, 'b.xtr.ts'), {}).length, 1);
  assert.equal(verify(join(p, 'b.xtr.ts'), { project: false }).length, 0);
  assert.match(verify(join(q, 'c.xtr.ts'), {})[0].message, /^TS2322 /);
  assert.equal(verify(join(q, 'c.xtr.ts'), { typescript: false }).length, 0);
});

test('xtrjs/subset: a not-yet-supported code says so in the help', () => {
  const p = app({ 'a.xtr.ts': 'export function f(): f64 { const s = /x/; return 1; }\n' });
  const [m] = lint(join(p, 'a.xtr.ts')).filter((x) => x.message.startsWith('TSN008'));
  assert.match(m.message, /\(not supported yet — contributions welcome, see file:\/\/.*TSN008\.md\)$/);
});

// ---- xtrjs/no-prelude-outside ----

test('xtrjs/no-prelude-outside: i32()/f64() as a value outside *.xtr.ts (TSN150); as a type they are fine; unless the file declares them', () => {
  const p = app({
    'App.ts': 'export function f(x: number): f64 {\n  return i32(x) + f64(1);\n}\n',
    'local.ts': 'type f64 = number;\nfunction i32(x: number): number { return x | 0; }\nexport const y: f64 = i32(2);\n',
    'types.d.ts': 'declare const k: f64;\n',
    'plain.js': 'export const z = i32(3);\n',
    'calc/ok.xtr.ts': 'export function g(x: f64): i32 { return i32(x); }\n',
  });
  const ms = lint(join(p, 'App.ts'));
  assert.deepEqual(ms.map((m) => [m.ruleId, m.line, m.column, m.message.slice(0, 38)]), [
    ['xtrjs/no-prelude-outside', 2, 10, 'TSN150 `i32()` exists only in *.xtr.ts'],
    ['xtrjs/no-prelude-outside', 2, 19, 'TSN150 `f64()` exists only in *.xtr.ts'],
  ]);
  assert.match(ms[0].message, /ReferenceError: i32 is not defined/);
  assert.match(ms[0].message, /Math\.trunc\(x\) or `x \| 0`, import \{ i32 \} from 'xtrjs\/runtime'/);
  assert.match(ms[0].message, /\(see file:\/\/.*\/docs\/errors\/TSN150\.md\)$/);
  assert.deepEqual(lint(join(p, 'local.ts')), []);
  assert.deepEqual(lint(join(p, 'types.d.ts')), []);
  assert.deepEqual(lint(join(p, 'calc/ok.xtr.ts')), []);
  assert.deepEqual(lint(join(p, 'plain.js')).map((m) => [m.ruleId, m.line, m.column]), [['xtrjs/no-prelude-outside', 1, 18]]);
});

test('xtrjs/no-prelude-outside: also if the config declares them as globals', () => {
  const linter = new Linter10({ cwd: '/' });
  const ms = linter.verify('export const z = i32(3);\n', [{ languageOptions: { globals: { i32: 'readonly' } } }, ...plugin.configs.recommended] as never, '/x/a.js');
  assert.equal(ms.length, 1);
});

test('xtrjs/no-prelude-outside: the same places as xtrjs/babel and xtrjs/vitest (values yes; types, own names, imports and node_modules no)', () => {
  const sites = (f: string, t: string) => lint(f, t).map((m) => {
    assert.equal(m.ruleId, 'xtrjs/no-prelude-outside');
    return [m.line, m.column, /`(\w+)/.exec(m.message)![1]];
  });
  for (const f of ['/app/src/App.tsx', '/app/src/util.ts']) {
    assert.deepEqual(sites(f, PRELUDE_VALUES), PRELUDE_EXPECTED, f);
    assert.deepEqual(sites(f, PRELUDE_VALID), [], f);
  }
  assert.deepEqual(sites('/app/src/a.ts', "import { f64, i32 } from 'xtrjs/runtime';\nexport const a = i32(2.5) + f64(1);\n"), []);
  assert.deepEqual(sites('/app/src/a.ts', 'declare function i32(x: number): number;\nexport const a = i32(2.5);\n'), [[2, 18, 'i32']]);
  // node_modules: ESLint no longer looks at it by default; neither does the rule, even if applied to it (cwd inside the package).
  const inNm = new Linter10({ configType: 'flat', cwd: '/app/node_modules/lib' } as never).verify('export const z = i32(3);\n', [{ files: ['**/*.js'], ignores: [], plugins: { xtrjs: plugin }, rules: { 'xtrjs/no-prelude-outside': 'error' } }] as never, '/app/node_modules/lib/index.js') as Msg[];
  assert.deepEqual(inNm, []);
});

// ---- .eslintrc (ESLint 8, the React Native 0.89 template) ----

test('.eslintrc.js with require.resolve("xtrjs/eslint/legacy"): ESLint 8 loads the plugin from the xtr package and reports TSN011 and no-prelude-outside', async () => {
  const p = app({
    '.eslintrc.js': `module.exports = {\n  root: true,\n  parser: ${JSON.stringify(require.resolve('@typescript-eslint/parser'))},\n  extends: [require.resolve('xtrjs/eslint/legacy')],\n};\n`,
    'calc/center.xtr.ts': CENTER_BAD,
    'App.ts': 'export const n = i32(2.5);\n',
  });
  mkdirSync(join(p, 'node_modules'));
  symlinkSync(join(root, 'packages/xtrjs'), join(p, 'node_modules/xtrjs'), 'dir');
  const eslint = new ESLint8({ cwd: p, useEslintrc: true, extensions: ['.ts'] } as never);
  const r = await eslint.lintFiles(['.']);
  const byFile = Object.fromEntries(r.map((x: { filePath: string; messages: Msg[] }) => [x.filePath.slice(p.length + 1), x.messages.map((m) => [m.ruleId, m.line, m.column, m.message.split(' ')[0]])]));
  assert.deepEqual(byFile['calc/center.xtr.ts'].filter((m: unknown[]) => m[3] === 'TSN011'), [
    ['xtrjs/subset', 3, 28, 'TSN011'],
    ['xtrjs/subset', 3, 47, 'TSN011'],
  ]);
  assert.deepEqual(byFile['App.ts'], [['xtrjs/no-prelude-outside', 1, 18, 'TSN150']]);
  // What an editor does: lintText with the unsaved text and the file path.
  const [t] = await eslint.lintText(CENTER.replace(/Array<f64>/g, 'Float64Array').replace('let lat: f64 = 0;', 'var lat: f64 = 0;'), { filePath: join(p, 'calc/center.xtr.ts') });
  assert.deepEqual(t.messages.map((m: Msg) => [m.ruleId, m.line, m.column, m.message.split(' ')[0]]), [['xtrjs/subset', 4, 3, 'TSN019']]);
});

test('flat config with ESLint 8.57 and 9: the `center` case with `bigint` reports the same TSN011s', () => {
  const p = app({ 'calc/center.xtr.ts': CENTER_BAD });
  const f = join(p, 'calc/center.xtr.ts');
  const codes = (L: typeof Linter10) => lint(f, undefined, L).map((m) => [m.line, m.column, m.message.split(' ')[0]]).filter((m) => m[2] === 'TSN011');
  assert.deepEqual(codes(Linter9), [[3, 28, 'TSN011'], [3, 47, 'TSN011']]);
  assert.deepEqual(codes(Linter8), codes(Linter9));
});

// ---- TSN090 fix: the field of an exported class becomes #private ----

type WithFix = Msg & { fix?: { range: [number, number]; text: string }; suggestions?: { desc: string; fix: { range: [number, number]; text: string } }[] };

const applyFix = (text: string, f: { range: [number, number]; text: string }) => text.slice(0, f.range[0]) + f.text + text.slice(f.range[1]);

/** The class in JavaScript (what Metro runs in Debug): the transpiled module, with its exports. */
function modulo(src: string): Record<string, any> {
  const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function('exports', js)(exports);
  return exports;
}

/** The fix applied: no TSN090 (nor any other compiler diagnostic) and the same behavior in JavaScript. */
function verifyFix(file: string, before: string, after: string, test: (m: Record<string, any>) => unknown) {
  assert.deepEqual(analyze(file, after).diagnostics.map((d) => `${d.code} ${d.line}:${d.col} ${d.message}`), []);
  assert.deepEqual(lint(file, after), []);
  assert.deepEqual(test(modulo(after)), test(modulo(before)));
}

const COUNT = `export class Account {
  private balance: f64 = 0;
  private readonly cap: f64;
  constructor(private owner: string, cap: f64) {
    this.cap = cap;
  }
  put(x: f64): boolean {
    if (this.balance + x > this.cap) return false;
    this.balance += x;
    return true;
  }
  transfer(another: Account, x: f64): void {
    if (another.put(x)) this.balance -= x;
  }
  equal(another: Account): boolean {
    return another.balance === this.balance && another.owner === this.owner;
  }
  get summary(): string {
    return \`\${this.owner}: \${this.balance}/\${this.cap}\`;
  }
}

class Local {
  private n: f64 = 1;
  get twice(): f64 {
    return this.n * 2;
  }
}

export function twice(): f64 {
  return new Local().twice;
}
`;

const ACCOUNT_FIXED = `export class Account {
  #balance: f64 = 0;
  readonly #cap: f64;
  #owner: string;
  constructor(owner: string, cap: f64) {
    this.#owner = owner;
    this.#cap = cap;
  }
  put(x: f64): boolean {
    if (this.#balance + x > this.#cap) return false;
    this.#balance += x;
    return true;
  }
  transfer(another: Account, x: f64): void {
    if (another.put(x)) this.#balance -= x;
  }
  equal(another: Account): boolean {
    return another.#balance === this.#balance && another.#owner === this.#owner;
  }
  get summary(): string {
    return \`\${this.#owner}: \${this.#balance}/\${this.#cap}\`;
  }
}

class Local {
  private n: f64 = 1;
  get twice(): f64 {
    return this.n * 2;
  }
}

export function twice(): f64 {
  return new Local().twice;
}
`;

const usesCount = (m: Record<string, any>) => {
  const a = new m.Account('ana', 100);
  const b = new m.Account('bea', 50);
  const r = [a.put(30), a.put(80), b.put(10)];
  a.transfer(b, 20);
  return [...r, a.summary, b.summary, a.equal(b), a.equal(new m.Account('ana', 1)), m.twice()];
};

test('TSN090 fix: `private` (also in the constructor) becomes #private with `eslint --fix`, with all its uses in the class', () => {
  const p = app({ 'count.xtr.ts': COUNT });
  const file = join(p, 'count.xtr.ts');
  // First the `private` parameter (TSN061), then each field (TSN090): the compiler reports one at a time.
  const [m] = lint(file) as WithFix[];
  assert.match(m.message, /^TSN061 parameter properties/);
  assert.ok(m.fix, 'a `private` is fixed automatically');
  assert.deepEqual(m.suggestions!.map((s) => s.desc), ['Make `owner` a #private field']);
  const [n] = lint(file, applyFix(COUNT, m.fix!)) as WithFix[];
  assert.match(n.message, /^TSN090 the exported class "Account" keeps its state natively, so JavaScript must not see its fields: "balance"/);
  assert.ok(n.fix);
  assert.deepEqual(n.suggestions!.map((s) => s.desc), ['Make `balance` a #private field']);
  // `eslint --fix` (several passes: the compiler reports one field at a time) with ESLint 10, 9 and 8.
  for (const L of [Linter10, Linter9, Linter8]) {
    const r = new L({ configType: 'flat', cwd: '/' } as never).verifyAndFix(COUNT, CONFIG as never, file);
    assert.deepEqual(r.messages, []);
    assert.equal(r.output, ACCOUNT_FIXED);
  }
  verifyFix(file, COUNT, ACCOUNT_FIXED, usesCount);
  // The non-exported class (Local) keeps its `private`: there is no TSN090 there.
  assert.match(ACCOUNT_FIXED, /private n: f64/);
});

test('TSN090 fix: a public or `protected` field is a suggestion (the editor offers it), not an automatic fix', () => {
  const src = `export class Point {
  x: f64;
  protected y?: f64;
  constructor(x: f64, public readonly z: f64) {
    this.x = x + z - z;
  }
  moves(o: Point): void {
    this.x += o.x;
    this.y = (this.y ?? 0) + 1;
  }
  get text(): string {
    return \`\${this.x},\${this.y ?? -1},\${this.z}\`;
  }
}
`;
  const p = app({ 'point.xtr.ts': src });
  const file = join(p, 'point.xtr.ts');
  // `eslint --fix` does not touch it.
  assert.equal(new Linter10({ configType: 'flat', cwd: '/' } as never).verifyAndFix(src, CONFIG as never, file).output, src);
  // Each suggestion, applied as in the editor, until none is left.
  let t = src;
  const titles: string[] = [];
  for (;;) {
    const ms = lint(file, t) as WithFix[];
    if (ms.length === 0) break;
    assert.equal(ms.length, 1, JSON.stringify(ms));
    assert.equal(ms[0].fix, undefined);
    assert.ok(ms[0].suggestions?.length, ms[0].message);
    titles.push(ms[0].suggestions![0].desc);
    t = applyFix(t, ms[0].suggestions![0].fix);
  }
  assert.deepEqual(titles, ['Make `z` a #private field', 'Make `x` a #private field', 'Make `y` a #private field']);
  assert.equal(t, `export class Point {
  #x: f64;
  #y: f64 | undefined;
  readonly #z: f64;
  constructor(x: f64, z: f64) {
    this.#z = z;
    this.#x = x + z - z;
  }
  moves(o: Point): void {
    this.#x += o.#x;
    this.#y = (this.#y ?? 0) + 1;
  }
  get text(): string {
    return \`\${this.#x},\${this.#y ?? -1},\${this.#z}\`;
  }
}
`);
  verifyFix(file, src, t, (m) => {
    const a = new m.Point(1, 5);
    a.moves(new m.Point(2, 0));
    a.moves(a);
    return a.text;
  });
});

test('TSN090 fix: no fix if it cannot be complete (use outside the class, `obj["x"]`, destructuring, `obj?.x`, an #x that already exists)', () => {
  const cases: Record<string, string> = {
    'outside.xtr.ts': 'export class A {\n  x: f64 = 1;\n  get v(): f64 { return this.x; }\n}\nexport function read(a: A): f64 { return a.x; }\n',
    'brackets.xtr.ts': 'export class A {\n  private x: f64 = 1;\n  get v(): f64 { return this["x"]; }\n}\n',
    'destructure.xtr.ts': 'export class A {\n  private x: f64 = 1;\n  get v(): f64 { const { x } = this; return x; }\n}\n',
    'optional.xtr.ts': 'export class A {\n  private x: f64 = 1;\n  equal(o: A): boolean { return o?.x === this.x; }\n}\n',
    'collision.xtr.ts': 'export class A {\n  private x: f64 = 1;\n  #x: f64 = 2;\n  get v(): f64 { return this.x + this.#x; }\n}\n',
  };
  const p = app(cases);
  for (const f of Object.keys(cases)) {
    const ms = lint(join(p, f)) as WithFix[];
    const m = ms.find((x) => x.message.startsWith('TSN090'));
    assert.ok(m, `${f}: ${JSON.stringify(ms)}`);
    assert.equal(m.fix, undefined, f);
    assert.equal(m.suggestions, undefined, f);
  }
});

test('TSN090 fix with .eslintrc (ESLint 8): `eslint --fix` applies it', async () => {
  const p = app({
    '.eslintrc.js': `module.exports = {\n  root: true,\n  parser: ${JSON.stringify(require.resolve('@typescript-eslint/parser'))},\n  extends: [require.resolve('xtrjs/eslint/legacy')],\n};\n`,
    'count.xtr.ts': COUNT,
  });
  mkdirSync(join(p, 'node_modules'));
  symlinkSync(join(root, 'packages/xtrjs'), join(p, 'node_modules/xtrjs'), 'dir');
  const [r] = await new ESLint8({ cwd: p, useEslintrc: true, fix: true } as never).lintFiles(['count.xtr.ts']);
  assert.deepEqual(r.messages, []);
  assert.equal(r.output, ACCOUNT_FIXED);
});

// ---- xtrjs/prefer-nullish: `||` with an optional number or string on the left ----

test('xtrjs/prefer-nullish: warning with a `??` suggestion when the left of `||` is an optional number or string', () => {
  const src = `export function count(ws: string[]): number {
  const m = new Map<string, number>();
  for (const w of ws) m.set(w, (m.get(w) || 0) + 1);
  return m.get('a') || 0;
}
export function name(s: string | undefined, n: number): string {
  const a = s || 'x';
  const b = n || 1;
  const c = s && s.length > 0 || false;
  return a + b + c;
}
`;
  const p = app({ 'a.xtr.ts': src });
  const linter = new Linter10({ configType: 'flat', cwd: '/' } as never);
  const ms = (linter.verify(src, CONFIG as never, join(p, 'a.xtr.ts')) as WithFix[]).filter((m) => m.ruleId === 'xtrjs/prefer-nullish');
  // `n || 1` (a number that is not optional) does not warn: `??` would do nothing; nor does `s && … || false` (the left is boolean).
  assert.deepEqual(ms.map((m) => [m.line, m.column]), [[3, 42], [4, 21], [7, 15]]);
  const lines = src.split('\n');
  assert.equal(lines[2].slice(ms[0].column - 1, ms[0].endColumn! - 1), '||');
  for (const m of ms) {
    assert.equal((m as unknown as { severity: number }).severity, 1); // warning
    assert.match(m.message, /`\?\?`/);
    assert.equal(m.fix, undefined); // no automatic --fix: it changes the result with 0, NaN and ''
    assert.equal(m.suggestions?.length, 1);
  }
  let fixed = src;
  for (const m of [...ms].reverse()) fixed = applyFix(fixed, m.suggestions![0].fix);
  assert.match(fixed, /\(m\.get\(w\) \?\? 0\) \+ 1/);
  assert.match(fixed, /return m\.get\('a'\) \?\? 0;/);
  assert.match(fixed, /const a = s \?\? 'x';/);
  assert.match(fixed, /const b = n \|\| 1;/);
  assert.deepEqual(analyze(join(p, 'a.xtr.ts'), fixed).diagnostics, []);
  // The compiler accepts both forms (both are exact).
  assert.deepEqual(analyze(join(p, 'a.xtr.ts'), src).diagnostics, []);
  // With ESLint 8 (.eslintrc), the legacy config also enables it as a warning.
  assert.deepEqual(plugin.configs['recommended-legacy'].overrides[0].rules['xtrjs/prefer-nullish'], 'warn');
});

// ---- xtrjs/boundary-cost (TSN140): an export whose copied collections cost more to cross than the work it does ----
// The threshold comes from the boundary matrix (benchmarks/boundary/bench.ts, MODE=boundary in examples/rn-bench,
// docs/boundary.md): records and strings in an Array cost 100–200 ns per element to cross, and one cheap pass over
// them (a sum, up to two transcendental calls per element) costs Hermes less; `number[]`, `Map`, `Set`, `string` and
// typed arrays do not warn (cheap copy, or native still wins).

function boundary(src: string): WithFix[] {
  const p = app({ 'a.xtr.ts': src });
  const linter = new Linter10({ configType: 'flat', cwd: '/' } as never);
  return (linter.verify(src, CONFIG as never, join(p, 'a.xtr.ts')) as WithFix[]).filter((m) => m.ruleId === 'xtrjs/boundary-cost');
}

/** [line, column, text under the report] of each warning. */
function marks(src: string): [number, number, string][] {
  const lines = src.split('\n');
  return boundary(src).map((m) => [m.line, m.column, lines[m.line - 1].slice(m.column - 1, m.endColumn! - 1)]);
}

const P = 'type P = { x: f64; y: f64 };\n';

const warns: [string, string, string][] = [
  ['records, one cheap pass (for … of)', `${P}export function center(ps: P[]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) s += p.x + p.y;\n  return s / ps.length;\n}\n`, 'ps'],
  ['records, one pass with reduce', `type Item = { price: f64; qty: i32 };\nexport function total(items: Array<Item>): f64 {\n  return items.reduce((s, it) => s + it.price * it.qty, 0);\n}\n`, 'items'],
  ['records read without a loop (all of it copied to read one)', `${P}export function first(ps: readonly P[]): f64 {\n  return ps.length > 0 ? ps[0].x : 0;\n}\n`, 'ps'],
  ['strings in an Array, one cheap pass', 'export function length(ws: string[]): f64 {\n  let n: f64 = 0;\n  for (const w of ws) n += w.length;\n  return n;\n}\n', 'ws'],
  ['nearest point: records and two numbers, one pass with arithmetic', `${P}export function nearest(ps: P[], x: f64, y: f64): i32 {\n  let best = Infinity;\n  let at: i32 = -1;\n  for (let i: i32 = 0; i < ps.length; i++) {\n    const dx = ps[i].x - x;\n    const dy = ps[i].y - y;\n    if (dx * dx + dy * dy < best) {\n      best = dx * dx + dy * dy;\n      at = i;\n    }\n  }\n  return at;\n}\n`, 'ps'],
  ['one square root and a sine per element', `${P}export function f(ps: P[]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) s += Math.sqrt(p.x * p.x + p.y * p.y) + Math.sin(p.x);\n  return s;\n}\n`, 'ps'],
  ['a helper without loops called in the pass', `${P}function norm(p: P): f64 {\n  return Math.sqrt(p.x * p.x + p.y * p.y);\n}\nexport function f(ps: P[]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) s += norm(p);\n  return s;\n}\n`, 'ps'],
  ['a record that holds an Array of records', `${P}type Line = { name: string; ps: P[] };\nexport function f(l: Line): f64 {\n  let s: f64 = 0;\n  for (const p of l.ps) s += p.x;\n  return s;\n}\n`, 'l'],
  ['tuples in an Array', 'export function f(ps: [f64, f64][]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) s += p[0];\n  return s;\n}\n', 'ps'],
  ['a method of an exported class', `${P}export class Mapping {\n  #n: f64 = 0;\n  sum(ps: P[]): f64 {\n    let s: f64 = this.#n;\n    for (const p of ps) s += p.x;\n    return s;\n  }\n}\n`, 'ps'],
  ['records built and returned in one cheap pass', `${P}export function points(xs: Float64Array, ys: Float64Array): P[] {\n  const out: P[] = [];\n  for (let i: i32 = 0; i < xs.length; i++) out.push({ x: xs[i], y: ys[i]! });\n  return out;\n}\n`, 'P[]'],
  ['async export, one cheap pass', `${P}export async function f(ps: P[]): Promise<f64> {\n  let s: f64 = 0;\n  for (const p of ps) s += p.x;\n  return s;\n}\n`, 'ps'],
];

for (const [what, src, marked] of warns) {
  test(`xtrjs/boundary-cost warns: ${what}`, () => {
    const ms = boundary(src);
    assert.equal(ms.length, 1, JSON.stringify(ms));
    const [[, , text]] = marks(src);
    assert.equal(text, marked);
    const m = ms[0];
    assert.equal((m as unknown as { severity: number }).severity, 1); // warning, not an error
    assert.match(m.message, /^TSN140 /);
    assert.match(m.message, /boundary\.md/);
    // The compiler accepts the file: this is a hint about speed, not a diagnostic.
    assert.deepEqual(lint(join(app({ 'a.xtr.ts': src }), 'a.xtr.ts'), src).filter((x) => x.ruleId !== 'xtrjs/boundary-cost'), []);
  });
}

const quiet: [string, string][] = [
  ['number[] with one cheap pass (decided out: the break-even falls inside ordinary single-pass kernels)', CENTER],
  ['typed arrays', 'export function f(xs: Float64Array, ys: Float64Array): f64 {\n  let s: f64 = 0;\n  for (let i: i32 = 0; i < xs.length; i++) s += xs[i] + ys[i];\n  return s;\n}\n'],
  ['records, O(n²)', `${P}export function f(ps: P[]): f64 {\n  let best = Infinity;\n  for (let i: i32 = 0; i < ps.length; i++) {\n    for (let j: i32 = (i + 1) | 0; j < ps.length; j++) best = Math.min(best, ps[i].x - ps[j].x);\n  }\n  return best;\n}\n`],
  ['records, a sort', `${P}export function f(ps: P[]): f64 {\n  const b = ps.map((p): P => ({ x: p.x, y: p.y }));\n  b.sort((p, q) => p.x - q.x);\n  return b[0].x;\n}\n`],
  ['records, three transcendental calls per element', `${P}export function f(ps: P[]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) s += Math.sin(p.x) * Math.cos(p.y) + Math.log(1 + Math.abs(p.x));\n  return s;\n}\n`],
  ['records, the three transcendental calls in a helper called in the pass', `${P}function expensive(v: f64): f64 {\n  return Math.sin(v) * Math.cos(v) + Math.log(1 + Math.abs(v));\n}\nexport function f(ps: P[]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) s += expensive(p.x);\n  return s;\n}\n`],
  ['records, a helper that loops (a nested pass)', `${P}function near(ps: P[], q: P): f64 {\n  let best = Infinity;\n  for (const p of ps) best = Math.min(best, Math.abs(p.x - q.x));\n  return best;\n}\nexport function f(ps: P[]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) s += near(ps, p);\n  return s;\n}\n`],
  ['records, a while loop (work that does not follow the size)', `${P}export function f(ps: P[], tol: f64): f64 {\n  let x: f64 = ps[0].x;\n  while (Math.abs(x * x - 2) > tol) x = (x + 2 / x) / 2;\n  return x;\n}\n`],
  ['records, recursion', `${P}function count(ps: P[], i: i32): f64 {\n  return i >= ps.length ? 0 : ps[i].x + count(ps, (i + 1) | 0);\n}\nexport function f(ps: P[]): f64 {\n  return count(ps, 0);\n}\n`],
  ['strings, Map operations per element (hashing: not measured as cheap)', 'export function count(ws: string[]): i32 {\n  const m = new Map<string, i32>();\n  for (const w of ws) m.set(w, ((m.get(w) ?? 0) + 1) | 0);\n  return m.size;\n}\n'],
  ['a Map with one cheap pass (Hermes iterates a Map slowly: native still wins)', 'export function f(m: Map<f64, f64>): f64 {\n  let s: f64 = 0;\n  for (const [k, v] of m) s += k + v;\n  return s;\n}\n'],
  ['a Set with one cheap pass', 'export function f(s: Set<i32>): f64 {\n  let n: f64 = 0;\n  for (const v of s) n += v;\n  return n;\n}\n'],
  ['a string with one cheap pass (copied as UTF-16, about 1 ns per code unit)', 'export function f(t: string): f64 {\n  let s: f64 = 0;\n  for (let i: i32 = 0; i < t.length; i++) s += t.charCodeAt(i);\n  return s;\n}\n'],
  ['one record (not a collection) with a pass over a typed array', `${P}export function f(o: P, xs: Float64Array): f64 {\n  let s: f64 = 0;\n  for (let i: i32 = 0; i < xs.length; i++) s += xs[i] * o.x + o.y;\n  return s;\n}\n`],
  ['the constructor of an exported class (the data crosses once and stays)', `${P}export class Index {\n  #xs: Float64Array;\n  constructor(ps: P[]) {\n    this.#xs = new Float64Array(ps.length);\n    for (let i: i32 = 0; i < ps.length; i++) this.#xs[i] = ps[i].x;\n  }\n  get size(): i32 {\n    return this.#xs.length;\n  }\n}\n`],
  ['a function that is not exported', `${P}function f(ps: P[]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) s += p.x;\n  return s;\n}\nexport function g(n: f64): f64 {\n  return f([{ x: n, y: n }]);\n}\n`],
  ['a private method of an exported class', `${P}export class A {\n  #sum(ps: P[]): f64 {\n    let s: f64 = 0;\n    for (const p of ps) s += p.x;\n    return s;\n  }\n  one(n: f64): f64 {\n    return this.#sum([{ x: n, y: n }]);\n  }\n}\n`],
  ['records with a pass per record over another collection (snapStops in a transit app: stops × segments)', `${P}export function f(xs: Float64Array, ps: P[]): f64 {\n  let s: f64 = 0;\n  for (const p of ps) {\n    for (let j: i32 = 0; j < xs.length; j++) s += Math.abs(xs[j] - p.x);\n  }\n  return s;\n}\n`],
  ['a record result with a small Array in it, built without a pass (fixed size)', 'type N = { id: i32; tags: string[] | undefined };\nexport function note(id: i32): N {\n  return { id, tags: id > 0 ? [\'a\', \'b\'] : undefined };\n}\n'],
  ['records built with string work per element', `type E = { name: string; n: f64 };\nexport function f(xs: Float64Array): E[] {\n  const out: E[] = [];\n  for (let i: i32 = 0; i < xs.length; i++) out.push({ name: \`n\${xs[i]}\`, n: xs[i] });\n  return out;\n}\n`],
];

for (const [what, src] of quiet) {
  test(`xtrjs/boundary-cost does not warn: ${what}`, () => {
    assert.deepEqual(boundary(src).map((m) => m.message), []);
  });
}

test('xtrjs/boundary-cost: warning (warn) in both recommended configs, only in *.xtr.ts', () => {
  assert.equal(plugin.configs.recommended[0].rules['xtrjs/boundary-cost'], 'warn');
  assert.equal(plugin.configs['recommended-legacy'].overrides[0].rules['xtrjs/boundary-cost'], 'warn');
  // Outside a *.xtr.ts there is no boundary.
  const linter = new Linter10({ configType: 'flat', cwd: '/' } as never);
  const src = `${P}export function center(ps: P[]): number {\n  let s = 0;\n  for (const p of ps) s += p.x;\n  return s;\n}\n`;
  const p = app({ 'a.ts': src });
  assert.deepEqual((linter.verify(src, [{ files: ['**/*.ts'], languageOptions: { parser: tsParser }, plugins: { xtrjs: plugin }, rules: { 'xtrjs/boundary-cost': 'warn' } }] as never, join(p, 'a.ts')) as Msg[]).map((m) => m.message), []);
});

test('xtrjs/boundary-cost: the message says what crosses, what it costs and what to do', () => {
  const [m] = boundary(warns[0][1]);
  assert.match(m.message, /`ps` \(P\[\]\)/);
  assert.match(m.message, /class/);
  assert.match(m.message, /Float64Array/);
  const [r] = boundary(warns[10][1]);
  assert.match(r.message, /result/);
  assert.match(r.message, /Float64Array/);
});

// ---- TSN141: records as parameters of an export without loops (each call copies them; called in a loop from JS) ----
// Measured (batching in docs/boundary.md): a distance between two {lat, lon} records, 10,000 calls from JS, was about
// 2× slower natively than in Hermes on the iOS simulator; with four numbers instead, native won; one call for all the
// pairs (columns), several times faster.

const warns141: [string, string, string][] = [
  ['two records, arithmetic', `${P}export function dist(a: P, b: P): f64 {\n  return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);\n}\n`, 'dist'],
  ['haversine on two records (seven transcendental calls: still slower than Hermes per call)', `type G = { lat: f64; lon: f64 };\nfunction rad(d: f64): f64 {\n  return (d * Math.PI) / 180;\n}\nexport function hav(a: G, b: G): f64 {\n  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;\n  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));\n}\n`, 'hav'],
  ['a public method of an exported class', `${P}export class Mapping {\n  #k: f64 = 2;\n  scale(p: P): f64 {\n    return (p.x + p.y) * this.#k;\n  }\n}\n`, 'scale'],
];

for (const [what, src, marked] of warns141) {
  test(`xtrjs/boundary-cost TSN141 warns: ${what}`, () => {
    const ms = boundary(src);
    assert.equal(ms.length, 1, JSON.stringify(ms));
    assert.equal(marks(src)[0][2], marked);
    assert.match(ms[0].message, /^TSN141 /);
    assert.match(ms[0].message, /boundary\.md/);
    assert.match(ms[0].message, /Float64Array/);
    assert.deepEqual(lint(join(app({ 'a.xtr.ts': src }), 'a.xtr.ts'), src).filter((x) => x.ruleId !== 'xtrjs/boundary-cost'), []);
  });
}

test('xtrjs/boundary-cost TSN140 does not warn: an export that another *.xtr.ts imports (native code calls it)', () => {
  const geo = `export type G = { lat: f64; lon: f64 };\nexport function moves(ps: G[], d: f64): void {\n  for (let i: i32 = 0; i < ps.length; i++) ps[i].lat += d;\n}\n`;
  const uses = `import { moves, type G } from './geo.xtr';\nexport function f(n: f64): f64 {\n  const ps: G[] = [{ lat: n, lon: 0 }];\n  moves(ps, 1);\n  return ps[0].lat;\n}\n`;
  const linter = new Linter10({ configType: 'flat', cwd: '/' } as never);
  const p = app({ 'geo.xtr.ts': geo, 'uses.xtr.ts': uses });
  assert.deepEqual((linter.verify(geo, CONFIG as never, join(p, 'geo.xtr.ts')) as Msg[]).filter((m) => m.ruleId === 'xtrjs/boundary-cost').map((m) => m.message), []);
  const q = app({ 'geo.xtr.ts': geo });
  assert.equal((linter.verify(geo, CONFIG as never, join(q, 'geo.xtr.ts')) as Msg[]).filter((m) => m.ruleId === 'xtrjs/boundary-cost').length, 1);
});

test('xtrjs/boundary-cost TSN141 does not warn: an export that another *.xtr.ts imports (native code uses it, like haversineMeters in a transit app)', () => {
  const geo = `export type G = { lat: f64; lon: f64 };\nexport function d(a: G, b: G): f64 {\n  return Math.abs(a.lat - b.lat) + Math.abs(a.lon - b.lon);\n}\n`;
  const uses = `import { d, type G } from './geo.xtr';\nexport function total(xs: Float64Array): f64 {\n  let s: f64 = 0;\n  for (let i: i32 = 1; i < xs.length; i++) s += d({ lat: xs[i - 1], lon: 0 }, { lat: xs[i], lon: 0 });\n  return s;\n}\n`;
  const p = app({ 'src/geo.xtr.ts': geo, 'src/uses.xtr.ts': uses });
  const linter = new Linter10({ configType: 'flat', cwd: '/' } as never);
  assert.deepEqual((linter.verify(geo, CONFIG as never, join(p, 'src/geo.xtr.ts')) as Msg[]).filter((m) => m.ruleId === 'xtrjs/boundary-cost').map((m) => m.message), []);
  // Without the file that imports it, it does.
  const q = app({ 'src/geo.xtr.ts': geo });
  assert.equal((linter.verify(geo, CONFIG as never, join(q, 'src/geo.xtr.ts')) as Msg[]).filter((m) => m.ruleId === 'xtrjs/boundary-cost').length, 1);
});

const quiet141: [string, string][] = [
  ['only numbers (the call itself is the cost; not a copy)', 'export function d(a: f64, b: f64, c: f64, e: f64): f64 {\n  return Math.sqrt((a - c) ** 2 + (b - e) ** 2);\n}\n'],
  ['an instance of an exported class (it crosses as a handle, not copied)', 'export class A {\n  #x: f64 = 1;\n  get x(): f64 {\n    return this.#x;\n  }\n}\nexport function f(a: A): f64 {\n  return a.x + 1;\n}\n'],
  ['a record in the constructor of an exported class', `${P}export class A {\n  #x: f64;\n  constructor(p: P) {\n    this.#x = p.x;\n  }\n  get x(): f64 {\n    return this.#x;\n  }\n}\n`],
  ['a record with a recursion (the work does not follow the call)', `${P}function fib(n: i32): f64 {\n  return n < 2 ? n : fib((n - 1) | 0) + fib((n - 2) | 0);\n}\nexport function f(p: P): f64 {\n  return fib(i32(p.x)) + p.y;\n}\n`],
];

for (const [what, src] of quiet141) {
  test(`xtrjs/boundary-cost TSN141 does not warn: ${what}`, () => {
    assert.deepEqual(boundary(src).map((m) => m.message), []);
  });
}
