// What the stack check of recursive functions costs (packages/xtrjs/src/compiler/recursion.ts), on the host:
// `node benchmarks/recursion/bench.ts [<another checkout>]`. Compiles kernel.ts with this compiler and, if given, with the
// compiler of another checkout (for example one without the check), in release, and prints ns per recursive call
// (best of 15 runs).
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const kernel = fileURLToPath(new URL('./kernel.ts', import.meta.url));
const root = fileURLToPath(new URL('../..', import.meta.url));

// The results may or may not be Results (an older compiler: no check): `tsn_v` takes both.
const MAIN = `
trait TsnV<T> { fn v(self) -> T; }
impl<T> TsnV<T> for Result<T, TsnErr> { fn v(self) -> T { match self { Ok(v) => v, Err(_) => panic!("error") } } }
impl TsnV<f64> for f64 { fn v(self) -> f64 { self } }
impl TsnV<()> for () { fn v(self) {} }
fn pickBest(calls: f64, mut f: impl FnMut() -> f64) -> (f64, f64) {
    let mut best = f64::INFINITY;
    let mut r = 0.0;
    for _ in 0..15 {
        let t = std::time::Instant::now();
        r = f();
        best = best.min(t.elapsed().as_secs_f64());
    }
    (best * 1e9 / calls, r)
}
fn main() {
    let fib_n = 30.0;
    let calls_fib = 2.0 * 1346269.0 - 1.0;
    let (ns, r) = pickBest(calls_fib, || fib(std::hint::black_box(fib_n)).v());
    println!("| fib(30), direct recursion | {:.3} | {} |", ns, r);
    let (ns, r) = pickBest(1000.0 * 1000.0, || parity(std::hint::black_box(1000), 1000).v());
    println!("| isEven/isOdd 1000 deep, mutual recursion | {:.3} | {} |", ns, r);
    let (ns, r) = pickBest(((1u64 << 19) - 1) as f64 * 20.0, || treeSum(std::hint::black_box(18), 20).v());
    println!("| tree of 2^19 instances, recursive method (building included) | {:.3} | {} |", ns, r);
    let mut a: Vec<f64> = (0..(1u64 << 20) - 1).map(|i| (i % 7) as f64).collect();
    let (ns, r) = pickBest(((1u64 << 21) - 1) as f64 * 10.0, || heap(std::hint::black_box(&mut a), 10).v());
    println!("| implicit binary tree in a Float64Array (2^20), recursive walk | {:.3} | {} |", ns, r);
    let (ns, r) = pickBest(10_000_000.0, || values(std::hint::black_box(10_000_000)).v());
    println!("| call of a function value whose type a recursive function shares (in a loop) | {:.3} | {} |", ns, r);
    let n = 1_000_000u64;
    let (ns, r) = pickBest(n as f64, || { let mut b: Vec<f64> = (0..n).map(|i| ((i * 7919) % 1_000_003) as f64).collect(); sorts(&mut b).v() });
    println!("| quicksort of 1M numbers (per element, copy included) | {:.3} | {} |", ns, r);
}
`;

async function measure(checkout: string): Promise<string> {
  const { loadProgram } = await import(pathToFileURL(join(checkout, 'packages/xtrjs/src/compiler/frontend.ts')).href);
  const { emitRust } = await import(pathToFileURL(join(checkout, 'packages/xtrjs/src/compiler/emit.ts')).href);
  const r = emitRust(loadProgram([kernel]).program);
  if (r.diagnostics.length) throw new Error(JSON.stringify(r.diagnostics));
  const dir = mkdtempSync(join(tmpdir(), 'xtr-bench-rec-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "bench_rec"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\npanic = "unwind"\n');
  writeFileSync(join(dir, 'src/main.rs'), `${r.code}\n${MAIN}`);
  const b = spawnSync('cargo', ['run', '--release', '--quiet'], { cwd: dir, encoding: 'utf8' });
  if (b.status !== 0) throw new Error(b.stderr);
  return b.stdout;
}

const other = process.argv[2];
console.log(`| kernel | ns per call | result |\n|---|---|---|`);
console.log(`this checkout (${root})`);
process.stdout.write(await measure(root));
if (other) {
  console.log(`other checkout (${resolve(other)})`);
  process.stdout.write(await measure(resolve(other)));
}
