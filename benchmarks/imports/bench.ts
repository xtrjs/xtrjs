// Cost of imports between *.xtr.ts files on the host: `node benchmarks/imports/bench.ts`.
//
// 1. Call cost. The same two helpers (`dist`, a record and f64 math; `mix`, i32) called from a loop, with the helpers
//    in the same file, imported by name, through `import * as`, and through a barrel (`export … from`). Each variant is
//    compiled with release settings and timed over 1 M elements (best of 15 runs), as compiled and with the helpers kept
//    out of line (`#[inline(never)]`, a real call). It also checks that the Rust of each loop is the same text.
// 2. Build time. The same 48 functions in 1 file and split into 8 files (7 importing a shared one): TS→Rust, a clean
//    `cargo build --release`, and a rebuild after changing one function.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadProgram } from '../../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../../packages/xtrjs/src/compiler/emit.ts';
import { compileCrate } from '../../packages/xtrjs/src/compiler/project.ts';

const HELPERS = `export type P = { lat: f64; lon: f64 };
export function dist(a: P, b: P): f64 {
  const k = 0.017453292519943295;
  const dx = (b.lon - a.lon) * Math.cos((a.lat + b.lat) * 0.5 * k);
  const dy = b.lat - a.lat;
  return Math.sqrt(dx * dx + dy * dy) * 6371000 * k;
}
export function mix(x: i32, k: i32): i32 {
  return (Math.imul(x, 31) + k) ^ (x >>> 3);
}
`;
const loops = (q: string) => `export function total(lats: Float64Array, lons: Float64Array): f64 {
  let t: f64 = 0;
  for (let i: i32 = 1; i < lats.length && i < lons.length; i++) {
    const a: ${q}P = { lat: lats[(i - 1) | 0], lon: lons[(i - 1) | 0] };
    const b: ${q}P = { lat: lats[i], lon: lons[i] };
    t += ${q}dist(a, b);
  }
  return t;
}
export function hash(xs: Int32Array): i32 {
  let h: i32 = 0;
  for (const x of xs) h = ${q}mix(h, x);
  return h;
}
`;

const variants: [string, Record<string, string>][] = [
  ['same file', { 'one.xtr.ts': HELPERS.replace(/export function (dist|mix)/g, 'function $1').replace('export type P', 'type P') + loops('') }],
  ['named import', { 'geo.xtr.ts': HELPERS, 'paths.xtr.ts': `import { dist, mix, type P } from './geo.xtr';\n${loops('')}` }],
  ['import * as', { 'geo.xtr.ts': HELPERS, 'paths.xtr.ts': `import * as geo from './geo.xtr';\n${loops('geo.')}` }],
  ['barrel (export … from)', { 'geo.xtr.ts': HELPERS, 'everything.xtr.ts': "export { dist, mix, type P } from './geo.xtr';\n", 'paths.xtr.ts': `import { dist, mix, type P } from './everything.xtr';\n${loops('')}` }],
];

const MAIN = `
fn main() {
    let n = 1_000_000usize;
    let lats: Vec<f64> = (0..n).map(|i| 38.0 + ((i * 7919) % 1000) as f64 * 0.001).collect();
    let lons: Vec<f64> = (0..n).map(|i| -9.0 + ((i * 104729) % 1000) as f64 * 0.001).collect();
    let xs: Vec<i32> = (0..n as i32).map(|i| i.wrapping_mul(7919) % 100_000).collect();
    let mut best_t = f64::INFINITY; let mut best_h = f64::INFINITY; let mut ct = 0.0; let mut ch = 0;
    for _ in 0..15 {
        let t = std::time::Instant::now();
        ct = total(std::hint::black_box(&lats), std::hint::black_box(&lons));
        best_t = best_t.min(t.elapsed().as_secs_f64());
        let t = std::time::Instant::now();
        ch = hash(std::hint::black_box(&xs));
        best_h = best_h.min(t.elapsed().as_secs_f64());
    }
    println!("{:.3} {:.3} {} {}", best_t * 1e9 / n as f64, best_h * 1e9 / n as f64, ct, ch);
}
`;

function emit(fileMap: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), 'xtr-impbench-'));
  for (const [n, t] of Object.entries(fileMap)) writeFileSync(join(d, n), t);
  const r = emitRust(loadProgram(Object.keys(fileMap).map((n) => join(d, n))).program);
  if (r.diagnostics.length) throw new Error(JSON.stringify(r.diagnostics));
  rmSync(d, { recursive: true, force: true });
  return r.code;
}

function run(code: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-impbench-run-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "impbench"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n');
  writeFileSync(join(dir, 'src/main.rs'), code + MAIN);
  const run = spawnSync('cargo', ['run', '--release', '--quiet'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: join(dir, 'target') } });
  if (run.status !== 0) throw new Error(run.stderr);
  rmSync(dir, { recursive: true, force: true });
  return run.stdout.trim().split(' ');
}

const body = (code: string, f: string) => {
  const i = code.indexOf(`pub fn ${f}(`);
  return code.slice(i, code.indexOf('\n}\n', i));
};

console.log('## Call cost (ns per element, best of 15, 1 M elements)\n');
console.log('| variant | total (dist, f64) | hash (mix, i32) | total, helpers #[inline(never)] | hash, helpers #[inline(never)] | Rust of the loops |');
console.log('|---|---|---|---|---|---|');
let base: string | undefined;
for (const [name, fileMap] of variants) {
  const code = emit(fileMap);
  const loopsRs = body(code, 'total') + body(code, 'hash');
  base ??= loopsRs;
  const a = run(code);
  const b = run(code.replace(/^(pub )?fn (dist|mix)\(/gm, '#[inline(never)]\n$1fn $2('));
  if (a[2] !== b[2] || a[3] !== b[3]) throw new Error(`different results: ${a} ${b}`);
  console.log(`| ${name} | ${a[0]} | ${a[1]} | ${b[0]} | ${b[1]} | ${loopsRs === base ? 'same as same file' : 'DIFFERENT'} |`);
}

// ---- build time ----

const N = 48;
const PARTS = 8;
const func = (k: number, common: string) => `export function f${k}(xs: Float64Array, s: f64): f64 {
  let t: f64 = 0;
  for (let i: i32 = 0; i < xs.length; i++) {
    const x = xs[i] * s + ${k};
    t += ${common}(x) + Math.sqrt(Math.abs(x)) - (x > 0 ? x * ${k + 1} : -x);
  }
  return t;
}
`;
const COMMON = 'export function common(x: f64): f64 {\n  return x * x + 1;\n}\n';
const oneFile = { 'everything.xtr.ts': COMMON.replace('export function', 'function') + Array.from({ length: N }, (_, k) => func(k, 'common')).join('') };
const severalFiles: Record<string, string> = { 'common.xtr.ts': COMMON };
for (let p = 0; p < PARTS - 1; p++) {
  const ks = Array.from({ length: N }, (_, k) => k).filter((k) => k % (PARTS - 1) === p);
  severalFiles[`part${p}.xtr.ts`] = `import { common } from './common.xtr';\n${ks.map((k) => func(k, 'common')).join('')}`;
}

function measureBuild(fileMap: Record<string, string>, toChange: string) {
  const d = mkdtempSync(join(tmpdir(), 'xtr-impbuild-'));
  for (const [n, t] of Object.entries(fileMap)) writeFileSync(join(d, n), t);
  const files = Object.keys(fileMap).map((n) => join(d, n));
  const out = join(d, 'crate');
  const env = { ...process.env, CARGO_TARGET_DIR: join(out, 'target') };
  let t = performance.now();
  const r = compileCrate(files, out, { jsi: true });
  if (r.diagnostics.length) throw new Error(JSON.stringify(r.diagnostics));
  const ts2rs = performance.now() - t;
  t = performance.now();
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8', env });
  if (b.status !== 0) throw new Error(b.stderr);
  const clean = performance.now() - t;
  writeFileSync(join(d, toChange), fileMap[toChange].replace('return t;', 'return t + 1;'));
  t = performance.now();
  compileCrate(files, out, { jsi: true });
  const b2 = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8', env });
  if (b2.status !== 0) throw new Error(b2.stderr);
  const another = performance.now() - t;
  rmSync(d, { recursive: true, force: true });
  return { ts2rs, clean, another };
}

console.log(`\n## Build time, ${N} functions (--jsi, as \`xtr build\`; median of 3)\n`);
console.log('| layout | TS→Rust | clean cargo build --release | change one function: TS→Rust + cargo |');
console.log('|---|---|---|---|');
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[1];
for (const [name, fileMap, toChange] of [['1 file', oneFile, 'everything.xtr.ts'], [`${PARTS} files`, severalFiles, 'part3.xtr.ts']] as const) {
  const rs = [0, 1, 2].map(() => measureBuild(fileMap, toChange));
  console.log(`| ${name} | ${med(rs.map((r) => r.ts2rs)).toFixed(0)} ms | ${(med(rs.map((r) => r.clean)) / 1000).toFixed(2)} s | ${(med(rs.map((r) => r.another)) / 1000).toFixed(2)} s |`);
}
