// The limits of the native reader and writer of store files (src/compiler/persist-runtime.ts), outside the bridge: the
// runtime alone in a small crate, with stand-ins for the few types it takes from the rest of the runtime.
// - Growth: schemas with many names, literals, members or variants, and many values checked against a large set of
//   literals, cost linear time (a hostile file must not hold the JavaScript thread for seconds); compared by how the
//   time grows from n to 8n, not by absolute times, and with the twin's cause.
// - 32 bits (armeabi-v7a): every count, offset and size of a file read with a 32-bit usize gives the twin's cause and
//   never panics, through the crate built for wasm32-wasip1 and run by Node's WASI; skipped, saying so, when that
//   target is not installed. The writer refuses a column past 4 GiB (one string shared many times) without
//   overflowing, on both widths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WASI } from 'node:wasi';
import { PERSIST_RUNTIME } from '../packages/xtrjs/src/compiler/persist-runtime.ts';

const require = createRequire(import.meta.url);
const fmt = require('../packages/xtrjs/store/format.cjs');
const { crc32c } = require('../packages/xtrjs/store/bytes.cjs');
const CAUSES = ['ok', 'damaged', 'incompatible', 'newer'];

// The runtime's own hasher (emit.ts), so that the reader builds with it at hand, as in an app.
const EMIT = readFileSync(new URL('../packages/xtrjs/src/compiler/emit.ts', import.meta.url), 'utf8');
const HASHER = EMIT.slice(EMIT.indexOf('#[derive(Clone, Copy)]\npub struct TsnHasher'), EMIT.indexOf('type TsnIndex<K>'));
assert.ok(HASHER.includes('fn finish') && HASHER.includes('struct TsnSeeded'), 'TsnHasher not found in emit.ts');

const MAIN = `#![allow(dead_code, unused)]
// Stand-ins for what persist-runtime.ts takes from the runtime.
#[derive(Clone)]
pub struct TsnStr(::std::sync::Arc<Vec<u16>>);
impl TsnStr { pub fn from_vec(v: Vec<u16>) -> TsnStr { TsnStr(::std::sync::Arc::new(v)) } }
impl ::std::ops::Deref for TsnStr { type Target = [u16]; fn deref(&self) -> &[u16] { &self.0 } }
${HASHER}
pub enum TsnErrKind { TypeError }
pub struct TsnErr;
impl TsnErr { pub fn with(_: TsnErrKind, _: TsnStr) -> TsnErr { TsnErr } }
${PERSIST_RUNTIME}
fn u32at(b: &[u8], p: usize) -> usize { u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]]) as usize }
fn main() {
    let a: Vec<String> = ::std::env::args().collect();
    let bundle = ::std::fs::read(&a[2]).unwrap();
    match a[1].as_str() {
        // Each case (u32 length and the app's schema, u32 length and the file): its cause and the best of \`reps\` times.
        "decode" => {
            let reps: usize = a[3].parse().unwrap();
            let mut p = 0;
            while p < bundle.len() {
                let k = u32at(&bundle, p);
                let schema = &bundle[p + 4..p + 4 + k];
                p += 4 + k;
                let k = u32at(&bundle, p);
                let file = &bundle[p + 4..p + 4 + k];
                p += 4 + k;
                let (mut best, mut cause) = (u128::MAX, 0u8);
                for _ in 0..reps {
                    let t = ::std::time::Instant::now();
                    cause = match tsn_p_decode(schema, file) { Ok(_) => 0, Err(c) => c };
                    best = best.min(t.elapsed().as_nanos());
                }
                println!("{} {}", cause, best);
            }
        }
        // The schema of { s: string[] }, and one string of a million units 5000 times: 20 GB of units, one allocation.
        "big" => {
            let s = TsnStr::from_vec(vec![0x4e00; 1_000_000]);
            let col = TsnPCol::List(vec![5000], Box::new(TsnPCol::Str(vec![s; 5000])));
            println!("{}", if tsn_p_encode(&bundle, &[col]).is_none() { "none" } else { "some" });
        }
        _ => unreachable!(),
    }
}
`;

const DIR = mkdtempSync(join(tmpdir(), 'xtr-persist-limits-'));

/** The harness for `target` (undefined: the host), built once; its path. */
function build(target?: string): string {
  const dir = join(DIR, 'crate');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "limits"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n');
  writeFileSync(join(dir, 'src', 'main.rs'), MAIN);
  const r = spawnSync('cargo', ['build', '--release', '--quiet', ...(target ? ['--target', target] : [])], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: join(DIR, 'target') } });
  assert.equal(r.status, 0, r.stderr);
  return join(DIR, 'target', ...(target ? [target] : []), 'release', target ? 'limits.wasm' : 'limits');
}

/** The schema of a file (format.cjs fieldsOut, padded to 8): from the header to where the field blocks start. */
function schemaOf(f: Uint8Array): Uint8Array {
  const dv = new DataView(f.buffer, f.byteOffset, f.byteLength);
  let p = 24;
  const k = dv.getUint32(p, true);
  p += 4;
  for (let i = 0; i < k; i++) {
    p += 4 + 2 * dv.getUint32(p, true);
    p += 4 + dv.getUint32(p, true);
  }
  return f.slice(24, (p + 7) & ~7);
}

function reseal(f: Uint8Array) {
  new DataView(f.buffer, f.byteOffset, f.byteLength).setUint32(4, crc32c(f.buffer, f.byteOffset + 8, f.byteLength - 8), true);
}

function twinCause(shape: object, f: Uint8Array): string {
  const r = fmt.decode(shape, f.slice().buffer);
  return 'ok' in r ? 'ok' : r.cause;
}

type Case = { schema: Uint8Array; file: Uint8Array; twin: string; what: string };

function bundle(cases: Case[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const c of cases) {
    for (const b of [c.schema, c.file]) {
      const n = new Uint8Array(4);
      new DataView(n.buffer).setUint32(0, b.length, true);
      parts.push(n, b);
    }
  }
  const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
  let p = 0;
  for (const x of parts) {
    out.set(x, p);
    p += x.length;
  }
  return out;
}

/** Runs the harness (`wasm`: through WASI, in this process): its lines. */
async function run(bin: string, args: string[], wasm: boolean): Promise<string[]> {
  if (!wasm) {
    const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim().split('\n');
  }
  const out = join(DIR, 'wasm.out');
  const fd = (await import('node:fs')).openSync(out, 'w');
  const wasi = new WASI({ version: 'preview1', args: ['limits', ...args.map((a) => a.replace(DIR, '/d'))], preopens: { '/d': DIR }, stdout: fd, returnOnExit: true });
  const m = await WebAssembly.compile(readFileSync(bin));
  const i = await WebAssembly.instantiate(m, wasi.getImportObject() as WebAssembly.Imports);
  let trap = '';
  try {
    wasi.start(i);
  } catch (e) {
    trap = (e as Error).message;
  }
  (await import('node:fs')).closeSync(fd);
  const lines = readFileSync(out, 'utf8').trim().split('\n');
  if (trap) lines.push(`TRAP ${trap}`);
  return lines;
}

async function decode(bin: string, cases: Case[], reps: number, wasm = false): Promise<{ cause: string; ns: number }[]> {
  const file = join(DIR, 'cases.bin');
  writeFileSync(file, bundle(cases));
  const lines = await run(bin, ['decode', file, String(reps)], wasm);
  return lines.map((l, k) => {
    assert.ok(!l.startsWith('TRAP'), `${cases[k]?.what}: ${l}`);
    const [c, ns] = l.split(' ');
    return { cause: CAUSES[+c], ns: +ns };
  });
}

// ---- Shapes and values every type of the format has, for the sweeps ----

const SHAPES: [object, object][] = [
  [{ xs: { array: 'bool' } }, { xs: [true, false, true] }],
  [{ xs: { array: { optional: 'i32', absent: 'undefined' } } }, { xs: [1, undefined, 3] }],
  [{ o: { array: { optional: 'string', absent: 'both' } } }, { o: ['a', null, undefined, 'bé'] }],
  [{ s: { array: 'string' } }, { s: ['a', 'bé', '一'] }],
  [{ t: { typed: 'Float64Array' }, u: { typed: 'Uint16Array' } }, { t: new Float64Array([1, 2]), u: new Uint16Array([3]) }],
  [{ m: { map: 'string', to: { array: 'i32' } } }, { m: new Map([['a', [1]], ['b', []]]) }],
  [{ st: { set: 'f64' } }, { st: new Set([1, 2.5]) }],
  [
    { u: { array: { union: 'k', variants: [{ record: [['k', { oneOf: ['a'] }], ['x', 'f64']] }, { record: [['k', { oneOf: ['b'] }]] }] } } },
    { u: [{ k: 'a', x: 1 }, { k: 'b' }, { k: 'a', x: 2 }] },
  ],
  [
    { tb: { table: 'id', row: { record: [['id', 'i32'], ['ok', 'bool'], ['n', { optional: 'string', absent: 'undefined' }]] } } },
    { tb: new Map([[1, { id: 1, ok: true, n: 'x' }], [2, { id: 2, ok: false, n: undefined }]]) },
  ],
  [
    { e: { array: { enum: [['A', 0], ['B', 5]] } }, tp: { tuple: ['string', { optional: 'bool', absent: 'null' }] } },
    { e: [0, 5, 5], tp: ['q', null] },
  ],
  [{ lit: { array: { oneOf: ['x', 'y'] } }, d: { array: 'date' } }, { lit: ['y', 'x'], d: [new Date(0), new Date(86400000)] }],
];

// Counts and sizes near the limits of a 32-bit usize, and of an i32 and a u32.
const BIG = [0xffffffff, 0xfffffffe, 0xfffffffd, 0xfffffffc, 0xfffffff9, 0xfffffff8, 0xfffffff7, 0x80000001, 0x80000000, 0x7fffffff, 0x40000000, 0x3fffffff, 0x20000000, 0x1fffffff];

/** Every u32 of each file's data replaced by each BIG value, resealed, with the twin's cause. */
function sweep(): Case[] {
  const cases: Case[] = [];
  for (const [shape, value] of SHAPES) {
    const f = new Uint8Array(fmt.encode(shape, value));
    const schema = schemaOf(f);
    cases.push({ schema, file: f, twin: twinCause(shape, f), what: `${JSON.stringify(shape)} as is` });
    for (let p = 24 + schema.length; p + 4 <= f.length; p += 4) {
      for (const x of BIG) {
        const g = f.slice();
        new DataView(g.buffer).setUint32(p, x, true);
        reseal(g);
        cases.push({ schema, file: g, twin: twinCause(shape, g), what: `${JSON.stringify(shape)} with 0x${x.toString(16)} at ${p}` });
      }
    }
  }
  return cases;
}

function wasmTarget(): string | undefined {
  const r = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' });
  if (r.status !== 0) return 'rustup is not available';
  return r.stdout.split('\n').includes('wasm32-wasip1') ? undefined : 'the Rust target wasm32-wasip1 is not installed (rustup target add wasm32-wasip1)';
}

let host: string | undefined;
const hostBin = () => (host ??= build());

test('every count and size near the limits of 32 and 64 bits gets the twin cause (the host)', async () => {
  const cases = sweep();
  const got = await decode(hostBin(), cases, 1);
  const bad = cases.filter((c, k) => got[k].cause !== c.twin).map((c, k) => `${c.what}: ${got[k].cause} vs ${c.twin}`);
  assert.deepEqual(bad.slice(0, 10), []);
  assert.ok(cases.length > 1000, String(cases.length));
});

const noWasm = wasmTarget();
test('with a 32-bit usize (wasm32-wasip1): every count and size near the limits gets the twin cause, and nothing panics', { skip: noWasm && `skipped: ${noWasm}` }, async () => {
  const bin = build('wasm32-wasip1');
  const cases = sweep();
  const got = await decode(bin, cases, 1, true);
  assert.equal(got.length, cases.length);
  const bad = cases.filter((c, k) => got[k].cause !== c.twin).map((c, k) => `${c.what}: ${got[k].cause} vs ${c.twin}`);
  assert.deepEqual(bad.slice(0, 10), []);
  // The writer, with a column of 20 GB of units made of one shared string: refused, without overflowing.
  const schema = schemaOf(new Uint8Array(fmt.encode({ s: { array: 'string' } }, { s: [] })));
  writeFileSync(join(DIR, 'big.schema'), schema);
  assert.deepEqual(await run(bin, ['big', join(DIR, 'big.schema')], true), ['none']);
});

test('the writer refuses a column past 4 GiB made of one shared string, without building it (the host)', async () => {
  const schema = schemaOf(new Uint8Array(fmt.encode({ s: { array: 'string' } }, { s: [] })));
  writeFileSync(join(DIR, 'big.schema'), schema);
  assert.deepEqual(await run(hostBin(), ['big', join(DIR, 'big.schema')], false), ['none']);
});

// ---- Growth ----

/** A file with `n` of something that the reader checks for repeats or looks up, read as `app` (and a value of `app`,
 * for its schema). */
const HOSTILE: Record<string, (n: number) => [object, object, object, object]> = {
  'record fields': (n) => {
    const shape: Record<string, string> = {}, value: Record<string, boolean> = {};
    for (let i = 0; i < n; i++) (shape['f' + i] = 'bool'), (value['f' + i] = true);
    return [shape, value, { f0: 'bool' }, { f0: true }];
  },
  'string literals, and values among them': (n) => {
    const vs = Array.from({ length: n }, (_, i) => 'v' + i);
    return [{ xs: { array: { oneOf: vs } } }, { xs: Array.from({ length: n }, (_, i) => vs[n - 1 - (i % 7)]) }, { xs: { array: { oneOf: vs.slice(0, 3) } } }, { xs: [] }];
  },
  'number literals, and values among them': (n) => {
    const vs = Array.from({ length: n }, (_, i) => i + 0.5);
    return [{ xs: { array: { oneOf: vs } } }, { xs: Array.from({ length: n }, (_, i) => vs[n - 1 - (i % 7)]) }, { xs: { array: 'f64' } }, { xs: [] }];
  },
  'enum members, and values read by name': (n) => {
    const ms = Array.from({ length: n }, (_, i) => ['M' + i, i] as [string, number]);
    return [{ xs: { array: { enum: ms } } }, { xs: Array.from({ length: n }, (_, i) => n - 1 - (i % 7)) }, { xs: { array: { enum: ms.slice(0, 5).reverse().map(([m], i) => [m, i]) } } }, { xs: [] }];
  },
  'union variants': (n) => {
    const vars = Array.from({ length: n }, (_, i) => ({ record: [['k', { oneOf: ['t' + i] }], ['x', 'i32']] }));
    return [{ u: { array: { union: 'k', variants: vars } } }, { u: [{ k: 't0', x: 1 }] }, { u: { array: { union: 'k', variants: vars.slice(0, 2) } } }, { u: [] }];
  },
};

test('hostile schemas: the time grows linearly with their names, literals, members and variants, with the twin cause', async () => {
  const rows: string[] = [];
  for (const [what, make] of Object.entries(HOSTILE)) {
    const cases: Case[] = [];
    for (const n of [3000, 24000]) {
      const [shape, value, app, appValue] = make(n);
      const file = new Uint8Array(fmt.encode(shape, value));
      const schema = schemaOf(new Uint8Array(fmt.encode(app, appValue)));
      cases.push({ schema, file, twin: twinCause(app, file), what: `${what} ${n}` });
    }
    const [small, large] = await decode(hostBin(), cases, 5);
    assert.equal(small.cause, cases[0].twin, cases[0].what);
    assert.equal(large.cause, cases[1].twin, cases[1].what);
    // Linear: about 8 times for 8 times as many; quadratic would be 64.
    const growth = large.ns / Math.max(small.ns, 1);
    rows.push(`${what}: ${(small.ns / 1e6).toFixed(2)} ms → ${(large.ns / 1e6).toFixed(2)} ms (×${growth.toFixed(1)}), ${large.cause}`);
    assert.ok(growth < 24, rows.at(-1));
  }
  console.log(rows.join('\n'));
});

// ---- Keys chosen to collide in the hasher the runtime had before it was seeded ----

// The unseeded hasher's finalizer (splitmix64) and its inverse: a u64 key (an f64's bits) hashes to finish(x), and a string of
// four units to finish(mix(mix(0, 4), x)), x its eight bytes; so for any hash wanted there is a key.
const M = (1n << 64n) - 1n;
const C0 = 0x9e3779b97f4a7c15n, M1 = 0xbf58476d1ce4e5b9n, M2 = 0x94d049bb133111ebn, K = 0x517cc1b727220a95n;
const inverse = (a: bigint) => {
  let [t, r, x, y] = [0n, 1n << 64n, 1n, a];
  while (y) [t, x, r, y] = [x, t - (r / y) * x, y, r % y];
  return ((t % (1n << 64n)) + (1n << 64n)) % (1n << 64n);
};
const [iM1, iM2, iK] = [inverse(M1), inverse(M2), inverse(K)];
const unshift = (h: bigint, s: bigint) => {
  let x = h;
  for (let i = 0n; i <= 64n / s; i++) x = h ^ (x >> s);
  return x & M;
};
const unfinish = (h: bigint) => (unshift((unshift((unshift(h, 31n) * iM2) & M, 27n) * iM1) & M, 30n) - C0) & M;
const rotl5 = (x: bigint) => ((x << 5n) | (x >> 59n)) & M;
const S0 = (4n * K) & M; // mix(0, 4): the length of four units
/** `n` hashes with the same low 32 bits and the same top 7 (one bucket and one control byte in a hashbrown table). */
function hashes(n: number): bigint[] {
  return Array.from({ length: n }, (_, i) => (0x7fn << 57n) | (BigInt(i + 1) << 32n) | 0x12345678n);
}
function collidingNumbers(n: number): number[] {
  const out: number[] = [];
  const dv = new DataView(new ArrayBuffer(8));
  for (const h of hashes(n * 2)) {
    const x = unfinish(h);
    const e = (x >> 52n) & 0x7ffn;
    if (e === 0x7ffn || x === 0n || x === 1n << 63n) continue; // not NaN, infinity or a zero
    dv.setBigUint64(0, x, true);
    out.push(dv.getFloat64(0, true));
    if (out.length === n) break;
  }
  return out;
}
function collidingStrings(n: number): string[] {
  return hashes(n).map((h) => {
    const x = ((unfinish(h) * iK) & M) ^ rotl5(S0);
    return String.fromCharCode(...[0n, 16n, 32n, 48n].map((b) => Number((x >> b) & 0xffffn)));
  });
}

const COLLIDING: Record<string, (n: number) => [object, object, object, object]> = {
  'number keys of a Map': (n) => {
    const ks = collidingNumbers(n);
    return [{ m: { map: 'f64', to: 'bool' } }, { m: new Map(ks.map((k) => [k, true])) }, { m: { map: 'f64', to: 'bool' } }, { m: new Map() }];
  },
  'number literals, and values among them': (n) => {
    const vs = collidingNumbers(n);
    return [{ xs: { array: { oneOf: vs } } }, { xs: vs.slice().reverse() }, { xs: { array: 'f64' } }, { xs: [] }];
  },
  'string keys of a Set': (n) => {
    const ks = collidingStrings(n);
    return [{ s: { set: 'string' } }, { s: new Set(ks) }, { s: { set: 'string' } }, { s: new Set() }];
  },
  'string literals, and values among them': (n) => {
    const vs = collidingStrings(n);
    return [{ xs: { array: { oneOf: vs } } }, { xs: vs.slice().reverse() }, { xs: { array: { oneOf: ['a'] } } }, { xs: [] }];
  },
};

test('keys and literals chosen to collide in an unseeded hasher: the time still grows linearly, with the twin cause', async () => {
  const rows: string[] = [];
  for (const [what, make] of Object.entries(COLLIDING)) {
    const cases: Case[] = [];
    for (const n of [2000, 16000]) {
      const [shape, value, app, appValue] = make(n);
      const file = new Uint8Array(fmt.encode(shape, value));
      const schema = schemaOf(new Uint8Array(fmt.encode(app, appValue)));
      cases.push({ schema, file, twin: twinCause(app, file), what: `${what} ${n}` });
    }
    const [small, large] = await decode(hostBin(), cases, 3);
    assert.equal(small.cause, cases[0].twin, cases[0].what);
    assert.equal(large.cause, cases[1].twin, cases[1].what);
    const growth = large.ns / Math.max(small.ns, 1);
    rows.push(`${what}: ${(small.ns / 1e6).toFixed(2)} ms → ${(large.ns / 1e6).toFixed(2)} ms (×${growth.toFixed(1)}), ${large.cause}`);
  }
  console.log(rows.join('\n'));
  // Linear: about 8 times for 8 times as many; collisions in a hashbrown table would be quadratic (64, less a little).
  for (const r of rows) assert.ok(+r.split('×')[1].split(')')[0] < 24, r);
});
