// Intl and the locale-dependent methods: the real bridge (cpp/xtr_jsi.cpp) in Hermes, with the Rust
// generated from tests/fixtures/ffi_intl.ts, gives the same as the JavaScript version of the file in the same Hermes: the native
// code asks the runtime for each operation (XtrHost.intl), also from the worker threads of async functions (the
// operation goes to the JS thread and the worker waits), with the JS errors (class and message) that Intl throws.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { hermes, scriptOf } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = join(root, 'tests/fixtures/ffi_intl.ts');
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

/** The diagnostics of compiling `src` with the FFI layer (without cargo). */
function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-intl-ffi-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, src);
  return compileCrate([file], join(dir, 'out'), { jsi: true }).diagnostics;
}

let lib: string | undefined;
function crate(): string {
  if (lib) return lib;
  const out = mkdtempSync(join(tmpdir(), 'xtr-intl-jsi-'));
  const r = compileCrate([FIXTURE], out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  lib = join(out, 'target/release/libxtr_out.a');
  return lib;
}

function runner(version: string): string {
  const h = hermes(version);
  assert.ok(h);
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(h.dir, 'intl_jsi');
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', '-O1', join(root, 'tests/c/intl_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, crate(), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}

const SCENARIO = `
function scenario(m) {
  const out = [];
  for (const [x, c, d] of [[1234.567, 'EUR', 2], [-0.005, 'USD', 0], [1e21, 'JPY', 3], [NaN, 'GBP', 1], [-0, 'BRL', 2]]) out.push(m.numbers(x, c, d));
  for (const t of [0, 1.7e12, -1e13, 951782400000]) for (const z of ['UTC', 'Asia/Kolkata', 'America/St_Johns']) out.push(m.dates(t, z));
  for (const [a, b] of [['a', 'B'], ['ä', 'z'], ['résumé', 'resume'], ['item10', 'item9'], ['', 'a'], ['Å', 'Z'], ['\\ud800', 'a']]) out.push(m.compareCases(a, b).join());
  for (const s of ['istanbul ÇİĞ', 'IXJ\\u0303', 'straße ǅ', 'ﬃ']) out.push(m.uppercase(s));
  out.push(m.sortItems(['b', 'a', 'C', 'á', 'ñ', 'n', 'o', 'ä', 'z', 'Ö', 'co', 'ch']).join());
  out.push(m.errors().join('|'));
  for (const d of [1, 200]) { try { out.push(m.throws(d)); } catch (e) { out.push(e.constructor === RangeError, e.name, e.message); } }
  out.push(m.prices([1, 1234.5, -7]));
  out.push(m.nonNullLocale(1), m.nonNullLocale(2));
  return out.join('\\n');
}
const native = scenario(__xtr);
const js = scenario(globalThis);
print(native === js ? 'same' : 'distinct');
print(native);
print('---');
print(js);
print('---');
// A date the caller changes right after the call: both versions format it with the time of the call.
const datesA = [new Date(1.7e12), new Date(1.7e12)];
const pf = [__xtr.dateAsync(datesA[0], 'Asia/Kolkata'), dateAsync(datesA[1], 'Asia/Kolkata')];
for (const d of datesA) d.setTime(0);
Promise.all([__xtr.asyncFn(1234567.5, 'é'), asyncFn(1234567.5, 'é'), __xtr.inParallel(0.5), inParallel(0.5), ...pf]).then((v) => {
  print(v[0] === v[1] && v[2] === v[3] && v[4] === v[5] && datesA[0].getTime() === 0 ? 'same' : 'distinct');
  print(v.join('\\n'));
  done();
}, (e) => { print('rejected', e); done(); });
`;

for (const v of VERSIONS) {
  test(`Intl (Hermes ${v}): native code gives the same as JavaScript, also from an async function`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const bin = runner(v);
    const dir = mkdtempSync(join(tmpdir(), 'xtr-intl-js-'));
    const f = join(dir, 'script.js');
    writeFileSync(f, scriptOf(FIXTURE) + SCENARIO);
    for (const tz of ['UTC', 'Europe/Lisbon', 'America/New_York']) {
      const r = spawnSync(bin, [f], { encoding: 'utf8', env: { ...process.env, TZ: tz } });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const [sync, , asyncs] = r.stdout.trimEnd().split('\n---\n');
      const [verdict, ...native] = sync.split('\n');
      const js = r.stdout.split('\n---\n')[1];
      assert.equal(native.join('\n'), js, tz);
      assert.equal(verdict, 'same');
      assert.equal(asyncs.split('\n')[0], 'same', asyncs);
    }
  });
}

// Hermes on Android writes the sign of NaN when formatting with Intl ("-NaN"; checked on the emulator). Here we see the
// number each operation receives: the method and the class are replaced by ones that return its bits.
const NAN_SIGN = `
const bits = (x) => { const f = new Float64Array([x]); const u = new Uint32Array(f.buffer); return u[1].toString(16) + u[0].toString(16).padStart(8, '0'); };
Number.prototype.toLocaleString = function () { 'use strict'; return bits(this); };
Intl.NumberFormat = function () { return { get format() { return (x) => bits(x); } }; };
const out = [];
for (const x of [NaN, Math.sqrt(-1), -Math.sqrt(-1), 1]) {
  out.push(__xtr.nanLocale(x).join() + ' / ' + nanLocale(x).join());
  // A result does lose the sign: Hermes canonicalizes the number a HostFunction returns (documented difference).
  out.push('result ' + bits(__xtr.nanSame(x)));
  out.push(Array.from(__xtr.nanInArray(x), bits).join() + ' / ' + Array.from(nanInArray(x), bits).join());
  out.push(__xtr.nanOps(x).join() + ' / ' + nanOps(x).join());
}
print(out.join('\\n'));
`;

for (const v of VERSIONS) {
  test(`Intl (Hermes ${v}): a NaN keeps its sign in Intl operations, as in Hermes`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const bin = runner(v);
    const dir = mkdtempSync(join(tmpdir(), 'xtr-intl-nan-'));
    const f = join(dir, 'script.js');
    writeFileSync(f, scriptOf(FIXTURE) + NAN_SIGN + '\ndone();\n');
    const r = spawnSync(bin, [f], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.trimEnd().split('\n');
    assert.equal(lines.length, 16, r.stdout);
    // Hermes's NaN constant carries the sign (not a detail of this Hermes: what is compared is native versus JS).
    assert.match(lines[0], /^fff8000000000000,/);
    for (const l of lines) {
      if (l.startsWith('result ')) {
        assert.match(l, /^result (7ff8000000000000|3ff0000000000000)$/, l);
        continue;
      }
      const [n, j] = l.split(' / ');
      assert.equal(n, j, l);
    }
  });
}

test('Intl: what is not in Hermes (TSN080) or not yet in native code (TSN081)', () => {
  const cases: [string, string][] = [
    ["export function f(): string { return new Intl.PluralRules('en').select(1); }", 'TSN080'],
    ['function g(r: Intl.RelativeTimeFormat): void {}\nexport function f(): void {}', 'TSN080'],
    ["export function f(): string { return new Intl.ListFormat('en').format(['a']); }", 'TSN080'],
    ["export function f(): i32 { return Intl.supportedValuesOf('currency').length; }", 'TSN080'],
    ['export function f(): string { return new Intl.NumberFormat().resolvedOptions().locale; }', 'TSN081'],
    ['export function f(): i32 { return new Intl.DateTimeFormat().formatToParts(0).length; }', 'TSN081'],
    ["export function f(): i32 { return Intl.getCanonicalLocales('en').length; }", 'TSN081'],
    ["export function f(): i32 { return Intl.NumberFormat.supportedLocalesOf('en').length; }", 'TSN081'],
    ["export function f(): string { return (1).toLocaleString(['en', 'es']); }", 'TSN081'],
    ["export function f(): string { return Intl.NumberFormat('en').format(1); }", 'TSN081'],
    ['export function f(): i32 { const a: Intl.Collator[] = []; return a.length; }', 'TSN081'],
    ['type R = { c: Intl.Collator };\nexport function f(): void {}', 'TSN081'],
    ['function g(c: Intl.Collator | undefined): void {}\nexport function f(): void {}', 'TSN081'],
    ["export function f(x: f64): string { return x.toLocaleString('en', { maximumFractionDigits: undefined }); }", 'TSN081'],
    ['export function f(c: Intl.Collator): f64 { return c.compare("a", "b"); }', 'TSN043'],
    ['export function f(): void { const nf = new Intl.NumberFormat(); console.log(nf); }', 'TSN050'],
    ['export function f(): string { const nf = new Intl.NumberFormat(); const g = nf.format; return g(1); }', 'TSN033'],
    ['export function f(xs: string[]): void { const c = new Intl.Collator(); xs.sort(c.compare); }', 'TSN013'],
    // With written-back parameters, x! and the Dates of async functions.
    ["export function f(cs: Intl.Collator[]): void { cs.push(new Intl.Collator('es')); }", 'TSN081'],
    ["type R = { n: f64; c: Intl.Collator };\nexport function f(r: R): void { r.n = 1; }", 'TSN081'],
    ["export function f(k: i32): string { const m = new Map<i32, Intl.NumberFormat>(); return m.get(k)!.format(1); }", 'TSN081'],
    ["export function f(k: i32): f64 { const c: Intl.Collator | undefined = k > 0 ? new Intl.Collator() : undefined; return c!.compare('a', 'b'); }", 'TSN081'],
    ["async function z(): Promise<f64> { return 0; }\nexport async function f(d: Date): Promise<string> { await z(); return new Intl.DateTimeFormat('en').format(d); }", 'TSN072'],
    ["async function z(): Promise<f64> { return 0; }\nexport async function f(d: Date): Promise<string> { await z(); return d.toLocaleString(); }", 'TSN072'],
    ["function g(d: Date): string { return d.toLocaleString(); }\nexport async function f(d: Date): Promise<string> { return g(d); }", 'TSN072'],
    ["type R = { d: Date };\nexport async function f(r: R): Promise<string> { return new Intl.DateTimeFormat('en').format(r.d); }", 'TSN072'],
  ];
  for (const [src, code] of cases) {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === code), `${src}\n→ ${JSON.stringify(ds)}`);
  }
});

test('Intl: a Date parameter of an async function can be formatted before the first await (its time crosses, like getTime())', () => {
  const src = "async function z(): Promise<f64> { return 0; }\nexport async function f(d: Date, e?: Date): Promise<string> { const s = new Intl.DateTimeFormat('en', { timeZone: 'UTC' }).format(d) + (e === undefined ? '' : new Intl.DateTimeFormat().format(e!)) + d.toLocaleTimeString('es'); await z(); return s; }";
  assert.deepEqual(diagnosticsOf(src), []);
});
