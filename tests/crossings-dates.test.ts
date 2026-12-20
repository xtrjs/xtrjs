// Crossings of Date with strings and collections: Date.parse of strings built with text operations,
// toISOString in Map<string, …> and in text fields, Date in Map values, arrays and records with text fields.
// Only UTC methods and Date.parse formats: compared with Hermes 0.5 and 0.9 (tests/hermes.ts); without Hermes on the host,
// with Node, except the unsigned five-digit year, which V8 rejects and Hermes (and the generated Rust) accepts.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as F from './fixtures/crossings-dates.ts';
import { emit, emitFile, runRust, rsF64 } from './support.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const filePath = fileURLToPath(new URL('./fixtures/crossings-dates.ts', import.meta.url));
const SHOW = `
trait TsnText { fn text(self) -> TsnStr; }
impl TsnText for TsnStr { fn text(self) -> TsnStr { self } }
impl TsnText for Result<TsnStr, TsnErr> { fn text(self) -> TsnStr { self.unwrap() } }
`;
/** f64::from_bits(0x…) from rsF64, back to a number. */
const F64 = (x: string) => new Float64Array(new BigUint64Array([BigInt(/0x([0-9a-f]+)/.exec(x)![1].replace(/^/, '0x'))]).buffer)[0];
const vf = (xs: number[]) => `&vec![${xs.map(rsF64).join(', ')}]`;
const LISTS = [[], [0], [1700000000000.5, -1, 86399999, 951782400000, 1700000000000.5, 253402300799999, -62198755200000]];

test('Date with strings and collections: the same as Hermes', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: { rs: string; js: string }[] = [];
  const withHermes = hermes() !== undefined;
  for (const [a, m, d] of [[2024, 2, 29], [1970, 1, 1], [2023, 2, 29], ...(withHermes ? [[10000, 1, 1]] : []), [0, 1, 1], [999, 12, 31]]) cases.push({ rs: `parseStrings(${a}, ${m}, ${d})`, js: F.parseStrings(a, m, d) });
  for (const xs of LISTS) {
    cases.push({ rs: `isoInMaps(${vf(xs)})`, js: F.isoInMaps(xs) });
    cases.push({ rs: `datesInCollections(${vf(xs)})`, js: F.datesInCollections(xs) });
    cases.push({ rs: `datesInClasses(${vf(xs)})`, js: F.datesInClasses(xs) });
  }
  const out = runRust(code + SHOW, cases.map((c) => `println!(">{}", (${c.rs}).text().to_lossy());`).join('\n')).trim().split('\n').map((l) => l.slice(1));
  if (!withHermes) return assert.deepEqual(out, cases.map((c) => c.js));
  // The calls in JavaScript: the Rust ones with the arrays as JavaScript literals.
  const js = cases.map((c) => `print(${c.rs.replace(/&vec!\[(.*?)\]/g, (_, xs: string) => `[${xs.split(', ').filter(Boolean).map((x) => String(F64(x))).join(',')}]`)});`).join('\n');
  for (const v of ['260318099.0.5', '260318099.0.9']) {
    assert.deepEqual(inHermes(`${scriptOf(filePath)}\n${js}\n`, { TZ: 'UTC' }, v).trim().split('\n'), out, `Hermes ${v}`);
  }
});

test('Date in classes: methods with Date and Date fields (also optional); in an error class, TSN061', () => {
  assert.deepEqual(emit('class C { n: f64 = 0; day(d: Date): f64 { return d.getTime() + this.n; } today(): Date { return new Date(7); } }\nexport function f(): f64 { return new C().day(new C().today()); }').diagnostics, []);
  assert.deepEqual(emit('class C { d: Date = new Date(0); o?: Date; }\nexport function f(): f64 { const c = new C(); c.o = c.d; c.d.setTime(5); return c.o.getTime(); }').diagnostics, []);
  const d = emit('class E extends Error { d: Date = new Date(0); }\nexport function f(): f64 { return 0; }').diagnostics;
  assert.equal(d[0]?.code, 'TSN061');
  assert.match(d[0].message, /a field of an error class is a number, a boolean or a string/);
});

test('Date at module top level: module state (TSN064), also in a static readonly', () => {
  for (const src of ['const D = new Date(0);\nexport function f(): f64 { return D.getTime(); }', 'let t: f64 = 0;\nexport function f(): f64 { return t; }', 'class C { static readonly D = new Date(0); }\nexport function f(): f64 { return 0; }']) {
    assert.equal(emit(src).diagnostics[0]?.code, 'TSN064', src);
  }
});
