// Cost of the no-error path of XTR errors on the host: `node benchmarks/errors/bench.ts`.
// Compiles kernel.ts twice (with the helper functions inlined, as LLVM leaves them, and with #[inline(never)], to see the
// cost of the call and of the Result) and times each variant over 10 M non-negative values (best of 15 runs).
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
    let mut out = vec![0.0_f64; n];
    for _ in 0..2 {
        for (name, plain) in [("fillChecked (Result, writes an array)", false), ("fillPlain (NaN, writes an array)", true)] {
            let mut best = f64::INFINITY;
            for _ in 0..15 {
                let t = std::time::Instant::now();
                if plain { fillPlain(std::hint::black_box(&a), &mut out) } else { fillChecked(std::hint::black_box(&a), &mut out).unwrap() }
                best = best.min(t.elapsed().as_secs_f64());
            }
            println!("| {} | {:.3} | {} |", name, best * 1e9 / n as f64, out[n - 1]);
        }
    }
    let fs: [(&str, fn(&[f64]) -> f64); 6] = [
        ("sumChecked (Result, no try)", |a| sumChecked(a).unwrap()),
        ("sumPlain (NaN, no Result)", |a| sumPlain(a)),
        ("sumChecked (Result, no try)", |a| sumChecked(a).unwrap()),
        ("sumTryOutside (try outside the loop)", |a| sumTryOutside(a)),
        ("sumTryInside (try on every iteration)", |a| sumTryInside(a)),
        ("sumFinally (finally on every iteration)", |a| sumFinally(a).unwrap()),
    ];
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
}
`;

for (const [title, code] of [
  ['helpers inlined (the default)', r.code],
  ['helpers with #[inline(never)]', r.code.replace(/^fn root/gm, '#[inline(never)]\nfn root')],
] as const) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-errbench-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "errbench"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n');
  writeFileSync(join(dir, 'src/main.rs'), code + MAIN);
  const b = spawnSync('cargo', ['run', '--release', '--quiet'], { cwd: dir, encoding: 'utf8' });
  if (b.status !== 0) throw new Error(b.stderr);
  console.log(`\n${title}\n\n| variant | ns per element | result |\n|---|---:|---|\n${b.stdout.trim()}`);
}
