// The generated runtime plus a Rust `main` that times Set and Map: keys prepared against the unseeded splitmix64 /
// multiply-rotate hasher that XTR had (every one in the same bucket with the same tag), and ordinary keys.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadProgram } from '../../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../../packages/xtrjs/src/compiler/emit.ts';

const MAIN = `
const K: u64 = 0x517c_c1b7_2722_0a95;
fn inv(a: u64) -> u64 { let mut x = a; for _ in 0..6 { x = x.wrapping_mul(2u64.wrapping_sub(a.wrapping_mul(x))); } x }
fn unxs(z: u64, s: u32) -> u64 { let mut x = z; for _ in 0..4 { x = z ^ (x >> s); } x }
fn unfinish(h: u64) -> u64 {
    let z = unxs(h, 31).wrapping_mul(inv(0x94D0_49BB_1331_11EB));
    let z = unxs(z, 27).wrapping_mul(inv(0xBF58_476D_1CE4_E5B9));
    unxs(z, 30).wrapping_sub(0x9E37_79B9_7F4A_7C15)
}
fn bad_f64(n: usize) -> Vec<f64> {
    (1u64..).map(|i| f64::from_bits(unfinish(i << 20))).filter(|v| !v.is_nan() && v.to_bits() != 1 << 63).take(n).collect()
}
// 4 UTF-16 units: the old state was (rotl(state after the length, 5) ^ word) * K.
fn bad_str(n: usize) -> Vec<TsnStr> {
    let rot = 4u64.wrapping_mul(K).rotate_left(5);
    (1..=n as u64).map(|i| {
        let w = rot ^ unfinish(i << 20).wrapping_mul(inv(K));
        TsnStr::from_slice(&[w as u16, (w >> 16) as u16, (w >> 32) as u16, (w >> 48) as u16])
    }).collect()
}
fn time<K: TsnKey>(name: &str, keys: &[K], runs: u32) {
    let mut best = f64::INFINITY;
    for _ in 0..runs {
        let t = std::time::Instant::now();
        let mut s = TsnSet::new();
        for k in keys { s.add(k.clone()); }
        let found = keys.iter().filter(|k| s.has((*k).clone())).count();
        best = best.min(t.elapsed().as_secs_f64() * 1e3);
        assert_eq!(found, keys.len());
    }
    println!("{} {} {:.3}", name, keys.len(), best);
}
// Many small sets: what creating an index costs.
fn small<K: TsnKey>(name: &str, keys: &[K], runs: u32) {
    let mut best = f64::INFINITY;
    for _ in 0..runs {
        let t = std::time::Instant::now();
        for c in keys.chunks(8) {
            let mut s = TsnSet::new();
            for k in c { s.add(k.clone()); }
            assert!(std::hint::black_box(&s).has(c[0].clone()));
        }
        best = best.min(t.elapsed().as_secs_f64() * 1e3);
    }
    println!("{} {} {:.3}", name, keys.len(), best);
}
fn main() {
    let args: Vec<usize> = std::env::args().skip(1).map(|a| a.parse().unwrap()).collect();
    let (bad, runs) = (args[0], args[1] as u32);
    time("prepared-f64", &bad_f64(bad), 1);
    time("prepared-str", &bad_str(bad), 1);
    if runs == 0 { return; }
    let n = 100_000;
    let ints: Vec<i32> = (0..n).collect();
    let floats: Vec<f64> = (0..n).map(|i| i as f64 * 0.5).collect();
    let short: Vec<TsnStr> = (0..n).map(|i| TsnStr::from_str(&format!("key{}", i))).collect();
    let long: Vec<TsnStr> = (0..n).map(|i| TsnStr::from_str(&format!("https://example.com/items/category-alpha/{}/detail", i))).collect();
    time("i32", &ints, runs);
    time("f64", &floats, runs);
    time("str", &short, runs);
    time("str-long", &long, runs);
    small("small-i32", &ints, runs);
    small("small-str", &short, runs);
}
`;

/** Builds the crate in \`dir\` (release); the path of its binary, run as \`bin <prepared keys> <runs, 0: only those>\`. */
export function build(dir: string): string {
  const r = emitRust(loadProgram([fileURLToPath(new URL('./kernel.ts', import.meta.url))]).program);
  if (r.diagnostics.length) throw new Error(JSON.stringify(r.diagnostics));
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "hashbench"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n\n[workspace]\n');
  writeFileSync(join(dir, 'src/main.rs'), r.code + MAIN);
  const b = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: join(dir, 'target') } });
  if (b.status !== 0) throw new Error(b.stderr);
  return join(dir, 'target/release/hashbench');
}
