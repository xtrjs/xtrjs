// ES2025 Set methods on the host: `node benchmarks/sets/bench.ts`. kernel.ts compiled by XTR (release), the same file
// as JavaScript in Node (V8, JIT) and in the Hermes of React Native (the hermesvm.framework of the React Native cache,
// tests/hermes.ts; source evaluated by the runtime, no JIT). Sets of i32: a = 0..n, b = n/2..3n/2 (half shared), c a
// copy of a, d = 2n..3n (disjoint). Each cell is ns per element of the receiver (best of 7 runs), the time for one call
// divided by n; the native time is the call inside Rust (no JSI crossing: the sets are built in Rust).
import '../../packages/xtrjs/types/runtime.ts';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadProgram } from '../../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../../packages/xtrjs/src/compiler/emit.ts';
import { inHermes, hermes, scriptOf } from '../../tests/hermes.ts';
import * as K from './kernel.ts';

const kernel = fileURLToPath(new URL('./kernel.ts', import.meta.url));
const r = emitRust(loadProgram([kernel]).program);
if (r.diagnostics.length) throw new Error(JSON.stringify(r.diagnostics));

const OPS = ['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'] as const;
const SIZES = [10, 1000, 100_000];
const RUNS = 7;
/** Calls per run: about 2 M receiver elements per run. */
const reps = (n: number) => Math.max(1, Math.round(2_000_000 / n));
const second = (op: string) => (op === 'isSubsetOf' || op === 'isSupersetOf' ? 'c' : op === 'isDisjointFrom' ? 'd' : 'b');

const MAIN = `
fn conj(a: i32, b: i32) -> TsnSet<i32> { let mut s = TsnSet::new(); for i in a..b { s.add(i); } s }
fn main() {
    for &n in [${SIZES.join(', ')}].iter() {
        let reps = std::cmp::max(1, (2_000_000.0 / n as f64).round() as i32);
        let (a, b, c, d) = (conj(0, n), conj(n / 2, n + n / 2), conj(0, n), conj(2 * n, 3 * n));
        let fs: [(&str, &TsnSet<i32>, fn(&TsnSet<i32>, &TsnSet<i32>, i32) -> i32); 7] = [
            ("union", &b, |x, y, r| union(x, y, r)), ("intersection", &b, |x, y, r| intersection(x, y, r)),
            ("difference", &b, |x, y, r| difference(x, y, r)), ("symmetricDifference", &b, |x, y, r| symmetricDifference(x, y, r)),
            ("isSubsetOf", &c, |x, y, r| isSubsetOf(x, y, r)), ("isSupersetOf", &c, |x, y, r| isSupersetOf(x, y, r)),
            ("isDisjointFrom", &d, |x, y, r| isDisjointFrom(x, y, r)),
        ];
        for (name, y, f) in fs.iter() {
            let mut best = f64::INFINITY;
            let mut check = 0;
            for _ in 0..${RUNS} {
                let t = std::time::Instant::now();
                check = f(std::hint::black_box(&a), std::hint::black_box(y), reps);
                best = best.min(t.elapsed().as_secs_f64());
            }
            println!("{} {} {} {}", n, name, best * 1e9 / (reps as f64 * n as f64), check);
        }
    }
}
`;

const dir = mkdtempSync(join(tmpdir(), 'xtr-setbench-'));
mkdirSync(join(dir, 'src'));
writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "setbench"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n');
writeFileSync(join(dir, 'src/main.rs'), r.code + MAIN);
const run = spawnSync('cargo', ['run', '--release', '--quiet'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: join(tmpdir(), 'xtr-setbench-target') } });
if (run.status !== 0) throw new Error(run.stderr);
const xtr = new Map<string, [number, string]>();
for (const l of run.stdout.trim().split('\n')) {
  const [n, op, ns, check] = l.split(' ');
  xtr.set(`${n} ${op}`, [Number(ns), check]);
}

// The same loop in JavaScript: in Node here, and as a script in Hermes.
const MEASURE = `
function conj(a, b) { var s = new Set(); for (var i = a; i < b; i++) s.add(i); return s; }
function measure(out) {
  var ns = [${SIZES.join(', ')}], ops = ${JSON.stringify(OPS)};
  for (var j = 0; j < ns.length; j++) {
    var n = ns[j], reps = Math.max(1, Math.round(2000000 / n));
    var sets = { a: conj(0, n), b: conj(n / 2, n + n / 2), c: conj(0, n), d: conj(2 * n, 3 * n) };
    for (var k = 0; k < ops.length; k++) {
      var op = ops[k], y = sets[op === 'isSubsetOf' || op === 'isSupersetOf' ? 'c' : op === 'isDisjointFrom' ? 'd' : 'b'];
      var best = Infinity, check = 0;
      for (var r = 0; r < ${RUNS}; r++) {
        var t = Date.now();
        check = KERNEL[op](sets.a, y, reps);
        best = Math.min(best, Date.now() - t);
      }
      out(n + ' ' + op + ' ' + (best * 1e6 / (reps * n)) + ' ' + check);
    }
  }
}
`;
const parseResults = (text: string) => new Map(text.trim().split('\n').map((l) => { const [n, op, ns, check] = l.split(' '); return [`${n} ${op}`, [Number(ns), check]] as const; }));
const lines: string[] = [];
new Function('KERNEL', `${MEASURE}; measure(arguments[1]);`)(K, (l: string) => lines.push(l));
const node = parseResults(lines.join('\n'));
const h = hermes('260318099.0.5') ?? hermes();
const inH = h ? parseResults(inHermes(`${scriptOf(kernel)}\nvar KERNEL = { ${OPS.map((o) => `${o}: ${o}`).join(', ')} };\n${MEASURE}\nmeasure(print);\n`, {}, h === hermes('260318099.0.5') ? '260318099.0.5' : undefined)) : undefined;

console.log(`| n | method | XTR (ns/elem) | Node (ns/elem) | Hermes (ns/elem) | Hermes / XTR |\n|---:|---|---:|---:|---:|---:|`);
for (const n of SIZES) {
  for (const op of OPS) {
    const k = `${n} ${op}`;
    const [t, ct] = xtr.get(k)!;
    const [v, cv] = node.get(k)!;
    const hh = inH?.get(k);
    if (ct !== cv || (hh && hh[1] !== ct)) throw new Error(`${k}: different checksums (xtr ${ct}, node ${cv}, hermes ${hh?.[1]})`);
    console.log(`| ${n} | ${op} | ${t.toFixed(2)} | ${v.toFixed(2)} | ${hh ? hh[0].toFixed(1) : '—'} | ${hh ? `${(hh[0] / t).toFixed(1)}×` : '—'} |`);
  }
}
void second;
void reps;
