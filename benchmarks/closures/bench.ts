// Cost of closures on the host: `node benchmarks/closures/bench.ts`. Compiles kernel.ts in release mode twice (as LLVM
// leaves it, and with `applyAll` kept out of line so that the call through `Rc<dyn Fn>` cannot be devirtualized) and
// times each export over 10 M values (best of 15 runs). The f64 loops are bound by the latency of the f64 add (about
// 1 ns); the i32 loops show the cost of the call itself.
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
fn main() {
    let n = 10_000_000;
    let a: Vec<f64> = (0..n as u64).map(|i| ((i * 7919) % 1000) as f64 * 0.5).collect();
    let b: Vec<i32> = (0..n as i32).map(|i| (i.wrapping_mul(7919)) % 1000).collect();
    let fs: [(&str, fn(&[f64]) -> f64); 6] = [
        ("flat: top-level function, direct call", |a| flat(a)),
        ("local: local arrow reading 2 captures (lifted)", |a| local(a, std::hint::black_box(1.5), std::hint::black_box(0.25))),
        ("localWrites: local arrow writing a capture (&mut)", |a| localWrites(a)),
        ("value: top-level function as a value (Rc<dyn Fn>)", |a| value(a)),
        ("closureValue: closure with 2 copies as a value", |a| closureValue(a, std::hint::black_box(1.5), std::hint::black_box(0.25))),
        ("inlined: inline reduce callback", |a| inlined(a)),
    ];
    for _ in 0..2 {
        for (name, f) in fs.iter() {
            let mut best = f64::INFINITY;
            let mut check = 0.0;
            for _ in 0..15 {
                let t = std::time::Instant::now();
                check = f(std::hint::black_box(&a));
                best = best.min(t.elapsed().as_secs_f64());
            }
            println!("| {} | {:.3} | {} |", name, best * 1e9 / n as f64, check);
        }
        let gs: [(&str, fn(&[i32]) -> i32); 5] = [
            ("flat32: i32, direct call", |b| flat32(b)),
            ("local32: i32, local arrow reading 1 capture", |b| local32(b, std::hint::black_box(3))),
            ("value32: i32, function as a value", |b| value32(b)),
            ("closureValue32: i32, closure with 1 copy as a value", |b| closureValue32(b, std::hint::black_box(3))),
            ("cellValue32: i32, closure as a value writing a shared cell", |b| cellValue32(b, std::hint::black_box(3))),
        ];
        for (name, g) in gs.iter() {
            let mut best = f64::INFINITY;
            let mut check = 0;
            for _ in 0..15 {
                let t = std::time::Instant::now();
                check = g(std::hint::black_box(&b));
                best = best.min(t.elapsed().as_secs_f64());
            }
            println!("| {} | {:.3} | {} |", name, best * 1e9 / n as f64, check);
        }
    }
}
`;

for (const [title, code] of [
  ['as compiled (LLVM may inline and devirtualize)', r.code],
  ['applyAll/walk32 with #[inline(never)] (a real indirect call)', r.code.replace(/^fn (applyAll|walk)/gm, '#[inline(never)]\nfn $1')],
] as const) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-closurebench-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "closurebench"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n');
  writeFileSync(join(dir, 'src/main.rs'), code + MAIN);
  const run = spawnSync('cargo', ['run', '--release', '--quiet'], { cwd: dir, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr);
  console.log(`\n${title}\n\n| variant | ns per element | check |\n|---|---|---|`);
  const lines = run.stdout.trim().split('\n');
  console.log(lines.slice(lines.length / 2).join('\n'));
}
