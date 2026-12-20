import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';

export function emit(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, source);
  const { program, diagnostics } = loadProgram([file]);
  const out = emitRust(program);
  return { code: out.code, diagnostics: [...diagnostics, ...out.diagnostics] };
}

// A unique name per call.
const crateName = () => `t${process.pid}x${Math.random().toString(36).slice(2, 10)}`;

// One per test process: cargo locks the whole directory, and the crates share nothing (no dependencies).
export const TARGET = join(tmpdir(), `tsn-cargo-target-${process.pid}`);

export function cargoCheck(code: string): { ok: boolean; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-crate-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), `[package]\nname = "${crateName()}"\nversion = "0.0.0"\nedition = "2021"\n`);
  writeFileSync(join(dir, 'src/lib.rs'), code);
  const r = spawnSync('cargo', ['check', '--quiet'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, CARGO_TARGET_DIR: TARGET },
  });
  return { ok: r.status === 0, stderr: r.stderr };
}

export function runRust(code: string, mainBody: string): string {
  return runRustWith(code, mainBody, [[]])[0];
}

/** Like runRust, compiling once and running the program once per argument list (one process each time). */
export function runRustWith(code: string, mainBody: string, args: string[][]): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-bin-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), `[package]\nname = "${crateName()}"\nversion = "0.0.0"\nedition = "2021"\n`);
  writeFileSync(join(dir, 'src/main.rs'), `${code}\nfn main() { ${mainBody} }\n`);
  return args.map((a) => {
    const r = spawnSync('cargo', ['run', '--quiet', '--', ...a], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, CARGO_TARGET_DIR: TARGET },
      maxBuffer: 256 * 1024 * 1024,
    });
    if (r.status !== 0) throw new Error(r.stderr || String(r.error));
    return r.stdout;
  });
}

export function emitFile(file: string) {
  const { program, diagnostics } = loadProgram([file]);
  const out = emitRust(program);
  return { code: out.code, diagnostics: [...diagnostics, ...out.diagnostics] };
}

// ---- JS ↔ Rust equivalence of single values ----

const fromHex = (h: string) => new Float64Array(new BigUint64Array([BigInt('0x' + h)]).buffer)[0];
const bitsHex = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');

/** Rust literal of an f64 with its exact bits (NaN, -0 and infinities included). */
export const rsF64 = (x: number) => `f64::from_bits(0x${bitsHex(x)})`;

export type Case = { rs: string; js: number | boolean; ty: 'f64' | 'i32' | 'bool' } | { rs: string; js: ArrayLike<number>; ty: 'arr' };

/** Rust literal of a Vec with the values of `xs` stored as the Rust type `t` (f64, f32, i8, u8…), exact bits for floating point. */
export function rsVec(t: string, xs: ArrayLike<number>): string {
  const els = Array.from(xs, (x) => {
    if (t === 'f64') return rsF64(x);
    if (t === 'f32') return `f32::from_bits(0x${new Uint32Array(new Float32Array([x]).buffer)[0].toString(16)})`;
    return `${x}_${t}`;
  });
  return `{ let v: Vec<${t}> = vec![${els.join(', ')}]; v }`;
}

/**
 * For tests that call the generated Rust: `tsn_val(x)` is `x`, unless `x` is the Result of a function that
 * can throw a JS error; then its value, or a panic with the error's class and message.
 */
export const RS_VAL = `
trait TsnVal { type Out; fn tsn_val(self) -> Self::Out; }
impl TsnVal for f64 { type Out = f64; fn tsn_val(self) -> f64 { self } }
impl TsnVal for i32 { type Out = i32; fn tsn_val(self) -> i32 { self } }
impl TsnVal for bool { type Out = bool; fn tsn_val(self) -> bool { self } }
impl TsnVal for () { type Out = (); fn tsn_val(self) {} }
impl<T> TsnVal for Vec<T> { type Out = Vec<T>; fn tsn_val(self) -> Vec<T> { self } }
impl<T> TsnVal for Result<T, TsnErr> {
    type Out = T;
    fn tsn_val(self) -> T {
        match self { Ok(v) => v, Err(e) => panic!("{}: {}", e.name(), e.message_utf8().unwrap_or_default()) }
    }
}
fn tsn_val<T: TsnVal>(x: T) -> T::Out { x.tsn_val() }
`;

/**
 * Runs each Rust expression in `cases` (with the generated code) and compares its result with the JS value:
 * f64 bit by bit (any NaN matches any NaN), i32 and bool by value. Returns the differences.
 */
export function compareWithRust(code: string, cases: Case[]): string[] {
  const main = cases
    .map((c) =>
      c.ty === 'f64'
        ? `println!("{:016x}", tsn_val(${c.rs}).to_bits());`
        : c.ty === 'arr'
          ? `println!("[{}]", tsn_val(${c.rs}).iter().map(|x| format!("{:016x}", (*x as f64).to_bits())).collect::<Vec<_>>().join(","));`
          : `println!("{}", tsn_val(${c.rs}));`,
    )
    .join('\n');
  const out = runRust(code + RS_VAL, main).trim().split('\n');
  const diffs: string[] = [];
  cases.forEach((c, i) => {
    let js: string;
    if (c.ty === 'arr') {
      const rs = out[i].slice(1, -1).split(',').filter(Boolean);
      const vs = Array.from(c.js);
      const equal = rs.length === vs.length && vs.every((v, j) => {
        const r = BigInt('0x' + rs[j]);
        const isNaNAt = ((r >> 52n) & 0x7ffn) === 0x7ffn && (r & 0xfffffffffffffn) !== 0n;
        return (Number.isNaN(v) && isNaNAt) || bitsHex(v) === rs[j];
      });
      if (!equal) diffs.push(`${c.rs}: js=[${vs.join(',')}] rust=[${rs.map((h) => fromHex(h)).join(',')}]`);
      return;
    }
    if (c.ty === 'f64') {
      const v = c.js as number;
      const r = BigInt('0x' + out[i]);
      const isNaNAt = ((r >> 52n) & 0x7ffn) === 0x7ffn && (r & 0xfffffffffffffn) !== 0n;
      if (Number.isNaN(v) && isNaNAt) return;
      js = bitsHex(v);
    } else js = String(c.js);
    if (out[i] !== js) diffs.push(`${c.rs}: js=${js} rust=${out[i]}`);
  });
  return diffs;
}
