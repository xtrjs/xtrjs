// Dates at the boundary (XTR_DATE): the real bridge (cpp/xtr_jsi.cpp) in Hermes, with the Rust generated from
// tests/fixtures/ffi_dates.ts, gives the same as the file's JavaScript version in the same Hermes: the same object
// (=== and returning a received date), its changes (also inside an Array or a record, and before an error), new
// dates and local time with the rule of the running Hermes version (XtrRegistry.set_engine).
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
const FIXTURE = join(root, 'tests/fixtures/ffi_dates.ts');
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

/** The diagnostics of compiling `src` with the FFI layer (without cargo). */
function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-dates-ffi-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, src);
  return compileCrate([file], join(dir, 'out'), { jsi: true }).diagnostics;
}

let lib: string | undefined;
function crate(): string {
  if (lib) return lib;
  const out = mkdtempSync(join(tmpdir(), 'xtr-dates-jsi-'));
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
  const bin = join(h.dir, 'dates_jsi');
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', '-O1', join(root, 'tests/c/dates_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, crate(), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}

const SCENARIO = `
function scenario(m) {
  const out = [];
  const d = new Date(86400000);
  m.moves(d, 1000);
  out.push(d.getTime(), m.same(d, d), m.same(d, new Date(86401000)), m.returns(d) === d);
  const n = m.fresh(5);
  out.push(n instanceof Date, n.getTime());
  const ns = m.freshOnes(7);
  out.push(ns.length, ns[0] === ns[1], ns[0] !== ns[2], ns[2].getTime());
  const ds = [new Date(10), d, new Date(20)];
  out.push(m.firstAtStart(ds), ds[0].getTime(), ds[1] === d, ds[2].getTime());
  const e = new Date(30);
  m.firstAtStart([e, e]);
  out.push(e.getTime());
  const ev = m.event('x', 1e12);
  out.push(ev.name, ev.when instanceof Date, ev.when.getTime());
  const ev2 = { name: 'y', when: new Date(Date.UTC(2020, 5, 15)) };
  out.push(m.when(ev2), ev2.when.getTime());
  out.push(m.optional(), m.optional(undefined), m.optional(new Date(3)));
  const f = new Date(0);
  try { m.throwsAfter(f); } catch (x) { out.push(x.name, x.message); }
  out.push(f.getTime());
  for (const t of [0, -62135596800000, 1710054000000, 1730613600000, -2208988800000]) out.push(m.local(new Date(t)));
  const g = new Date(4);
  out.push(m.invalid(g), g.getTime());
  // Parameters written back with dates inside.
  const d1 = new Date(100);
  const es = [{ name: 'a', when: new Date(50) }, { name: 'b', when: d1 }];
  const c0 = es[0].when;
  out.push(m.agenda(es, d1), es.length, es[0].when === c0, c0.getTime(), es[2].when.getTime(), es[3].when === d1, es[1].when === c0, d1.getTime());
  const fs = [new Date(1), new Date(2), new Date(3)];
  const a0 = fs[0], a2 = fs[2];
  const nn = m.rotate(fs);
  out.push(fs.length, fs[0] === a2, fs[2] === a0, fs[3] === nn, fs[4] === nn, nn.getTime());
  const mp = new Map([['a', new Date(7)], ['b', new Date(6)]]);
  const ma = mp.get('a');
  const d2 = new Date(8);
  m.enMap(mp, d2);
  out.push(mp.get('a') === ma, ma.getTime(), mp.get('d') === d2, mp.get('n').getTime(), [...mp.keys()].join());
  try { m.moves({}, 1); out.push('no error'); } catch (x) { out.push('error'); }
  return out.join('\\n');
}
const native = scenario(__xtr);
const js = scenario(globalThis);
print(native === js ? 'same' : 'distinct');
print(native);
print('---');
print(js);
`;

for (const v of VERSIONS) {
  test(`Date at the boundary (Hermes ${v}): the bridge gives the same as JavaScript`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const bin = runner(v);
    const dir = mkdtempSync(join(tmpdir(), 'xtr-dates-js-'));
    const f = join(dir, 'script.js');
    writeFileSync(f, scriptOf(FIXTURE) + SCENARIO);
    for (const tz of ['UTC', 'America/New_York', 'Australia/Lord_Howe']) {
      const r = spawnSync(bin, [f], { encoding: 'utf8', env: { ...process.env, TZ: tz } });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const [verdict, ...rest] = r.stdout.trimEnd().split('\n');
      const [native, js] = rest.join('\n').split('\n---\n');
      assert.equal(native, js, tz);
      assert.equal(verdict, 'same');
    }
  });
}

const SCENARIO_ASYNC = `
async function scenarioAsync(m) {
  const out = [];
  const d = new Date(Date.UTC(2020, 0, 1, 5));
  const p = m.insideOf(d, 1000);
  d.setTime(0);
  const r = await p;
  out.push(r instanceof Date, r.getTime(), r === d, d.getTime());
  out.push(await m.optionalAsync(), await m.optionalAsync(new Date(4)));
  return out.join('\\n');
}
globalThis.__wait = true;
Promise.all([scenarioAsync(__xtr), scenarioAsync(globalThis)]).then(([native, js]) => {
  print(native === js ? 'same' : 'distinct');
  print(native);
  print('---');
  print(js);
  globalThis.__done = true;
}, (e) => { print('error ' + e); globalThis.__done = true; });
`;

test('async with a Date parameter read before the first await (Hermes 0.9): the bridge gives the same as JavaScript', { skip: hermes('260318099.0.9') === undefined && 'no Hermes on the host' }, () => {
  const bin = runner('260318099.0.9');
  const dir = mkdtempSync(join(tmpdir(), 'xtr-dates-js-'));
  const f = join(dir, 'script.js');
  writeFileSync(f, scriptOf(FIXTURE) + SCENARIO_ASYNC);
  const r = spawnSync(bin, [f], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [verdict, ...rest] = r.stdout.trimEnd().split('\n');
  const [native, js] = rest.join('\n').split('\n---\n');
  assert.equal(native, js);
  assert.equal(verdict, 'same');
  assert.equal(native.split('\n')[1], String(Date.UTC(2020, 0, 1, 5) + 1005));
});

test('Date at the boundary: what does not cross (TSN072) and what does', () => {
  const cases = [
    // Changed, read after the first await, returned or stored: JS would see another instant or another object.
    'export async function f(d: Date): Promise<f64> { d.setTime(0); return 1; }',
    'async function g(): Promise<f64> { return 0; }\nexport async function f(d: Date): Promise<f64> { const z = await g(); return d.getTime() + z; }',
    'export async function f(d: Date): Promise<Date> { return d; }',
    'type E = { when: Date };\nexport async function f(e: E): Promise<f64> { return e.when.getTime(); }',
    'export async function f(ds: Date[]): Promise<f64> { return f64(ds.length); }',
  ];
  for (const src of cases) {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === 'TSN072'), `${src}\n→ ${JSON.stringify(ds)}`);
  }
  for (const src of [
    'export async function f(ms: f64): Promise<Date> { return new Date(ms); }',
    'export async function f(d: Date | null): Promise<f64> { return d === null ? -1 : d.getTime(); }',
    'async function g(): Promise<f64> { return 0; }\nexport async function f(d?: Date): Promise<f64> { const t = d?.getTime() ?? 0; return t + (await g()); }',
    'type E = { when: Date };\nexport function f(es: E[]): void { es.push({ when: new Date(0) }); }',
  ]) {
    assert.deepEqual(diagnosticsOf(src), [], src);
  }
});
