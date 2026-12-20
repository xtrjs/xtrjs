// `number` index loops against the same loops with `i32` counters, natively on the host: `node benchmarks/number/bench.ts`.
// Each kernel of kernel.ts runs 25 times on 10 M values (pairs: 20 000 values); the table shows the best run in ns
// per inner iteration. `number` counters bounded by `.length` are kept as integers by the compiler (see
// docs/language.md#numbers), so both columns should be within noise.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadProgram } from '../../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../../packages/xtrjs/src/compiler/emit.ts';

const kernel = fileURLToPath(new URL('./kernel.ts', import.meta.url));
const r = emitRust(loadProgram([kernel]).program);
if (r.diagnostics.length) throw new Error(JSON.stringify(r.diagnostics));

const MAIN = `
fn best(f: &mut dyn FnMut() -> f64, runs: usize) -> (f64, f64) {
    let mut b = f64::INFINITY;
    let mut check = 0.0;
    for _ in 0..runs {
        let t = std::time::Instant::now();
        check = std::hint::black_box(f());
        b = b.min(t.elapsed().as_secs_f64());
    }
    (b, check)
}
fn row(name: &str, it: f64, ts: &[(f64, f64)]) {
    let base = ts[0].0;
    let cols: Vec<String> = ts.iter().map(|(t, _)| format!("{:.3}", t * 1e9 / it)).collect();
    let same = ts.iter().all(|(_, c)| *c == ts[0].1);
    let delta = (ts[1].0 / base - 1.0) * 100.0;
    let other = if ts.len() > 2 { format!("{:.3}", ts[2].0 * 1e9 / it) } else { "—".to_string() };
    println!("| {} | {} | {} | {:+.1} % | {} | {} |", name, cols[0], cols[1], delta, other, same);
}
fn main() {
    let n = 10_000_000usize;
    let a: Vec<f64> = (0..n as u64).map(|i| ((i * 7919) % 1000) as f64 * 0.5).collect();
    let mut out = vec![0.0_f64; n];
    let m = 20_000usize;
    let p: Vec<f64> = (0..m as u64).map(|i| ((i * 7919) % 1009) as f64).collect();
    let sum_i32: fn(&[f64]) -> f64 = std::hint::black_box(sumI32);
    let sum_num: fn(&[f64]) -> f64 = std::hint::black_box(sumNumber);
    let sum_while: fn(&[f64]) -> f64 = std::hint::black_box(sumWhile);
    let list_i32: fn(&[f64]) -> f64 = std::hint::black_box(sumListI32);
    let list_num: fn(&[f64]) -> f64 = std::hint::black_box(sumListNumber);
    let sm_i32: fn(&[f64], &mut [f64]) = std::hint::black_box(smoothI32);
    let sm_num: fn(&[f64], &mut [f64]) = std::hint::black_box(smoothNumber);
    let sm_while: fn(&[f64], &mut [f64]) = std::hint::black_box(smoothWhile);
    let pr_i32: fn(&[f64]) -> f64 = std::hint::black_box(pairsI32);
    let pr_num: fn(&[f64]) -> f64 = std::hint::black_box(pairsNumber);
    for _round in 0..2 {
        row("sum, Float64Array", n as f64, &[best(&mut || sum_i32(&a), 25), best(&mut || sum_num(&a), 25), best(&mut || sum_while(&a), 25)]);
        row("sum, number[]", n as f64, &[best(&mut || list_i32(&a), 25), best(&mut || list_num(&a), 25)]);
        let mut o1 = out.clone();
        let mut o2 = out.clone();
        row("a[i - 1] + a[i] + a[i + 1], Float64Array", n as f64, &[
            best(&mut || { sm_i32(&a, &mut out); out[n / 2] }, 25),
            best(&mut || { sm_num(&a, &mut o1); o1[n / 2] }, 25),
            best(&mut || { sm_while(&a, &mut o2); o2[n / 2] }, 25),
        ]);
        let it = (m * (m - 1) / 2) as f64;
        row("nested j = i + 1 .. length, number[]", it, &[best(&mut || pr_i32(&p), 5), best(&mut || pr_num(&p), 5)]);
    }
}
`;

const dir = mkdtempSync(join(tmpdir(), 'xtr-numbench-'));
mkdirSync(join(dir, 'src'));
writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "numbench"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n');
writeFileSync(join(dir, 'src/main.rs'), r.code + MAIN);
const b = spawnSync('cargo', ['run', '--release', '--quiet'], { cwd: dir, encoding: 'utf8' });
if (b.status !== 0) throw new Error(b.stderr);
console.log(`| loop | i32 counter (ns/iter) | number counter (ns/iter) | difference | while loop, \`i++\` counter (ns/iter) | same result |\n|---|---:|---:|---:|---:|---|\n${b.stdout.trim()}`);
