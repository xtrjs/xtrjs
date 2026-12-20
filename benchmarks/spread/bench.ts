// Cost of object spread, rest parameters, spread calls and enums on the host: `node benchmarks/spread/bench.ts`.
// The spreads check Hermes's argument limit (they return a Result). Compiles kernel.ts in release mode and times each export over 10 M values (best of 15 runs), next to its plain form.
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
    let a: Vec<f64> = (0..n as u64).map(|i| ((i * 7919) % 1000) as f64 * 1.0).collect();
    let fs: [(&str, fn(&[f64]) -> f64); 8] = [
        ("spreadRec: p = { ...p, x: … }", |a| spreadRec(a)),
        ("manualRec: p = { x: …, y: p.y, z: p.z, w: p.w }", |a| manualRec(a)),
        ("restCall: sum3(a[i], 1, s) with ...xs", |a| restCall(a)),
        ("plainCall: flat3(a[i], 1, s)", |a| plainCall(a)),
        ("spreadCall: sum3(a[i], ...three)", |a| spreadCall(a).unwrap()),
        ("maxSpread: Math.max(...xs), 100,000 per call", |a| a.chunks(100_000).map(|c| maxSpread(c).unwrap()).fold(f64::NEG_INFINITY, f64::max)),
        ("maxLoop: for (const x of xs) m = Math.max(m, x), 100,000 per call", |a| a.chunks(100_000).map(|c| maxLoop(c)).fold(f64::NEG_INFINITY, f64::max)),
        ("withEnum: switch over an enum", |a| withEnum(a)),
    ];
    let gs: [(&str, fn(&[f64]) -> f64); 1] = [("withConstants: switch over constants", |a| withConstants(a))];
    for _ in 0..2 {
        for (name, f) in fs.iter().chain(gs.iter()) {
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
}
`;

const dir = mkdtempSync(join(tmpdir(), 'xtr-spreadbench-'));
mkdirSync(join(dir, 'src'));
writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "spreadbench"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n');
writeFileSync(join(dir, 'src/main.rs'), r.code + MAIN);
const run = spawnSync('cargo', ['run', '--release', '--quiet'], { cwd: dir, encoding: 'utf8' });
if (run.status !== 0) throw new Error(run.stderr);
console.log('| variant | ns per element | check |\n|---|---|---|');
const lines = run.stdout.trim().split('\n');
console.log(lines.slice(lines.length / 2).join('\n'));
