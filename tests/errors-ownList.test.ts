// Custom error classes (`class E extends Error`): they are thrown and caught natively just as in Node, and those that
// escape a native function are recreated in JS by the wrapper's factory (ERROR_FACTORY), which gives the same object
// the JS version would throw: same class, `name`, `message` and fields.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/errors-ownList.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { ERROR_FACTORY } from '../packages/xtrjs/src/transform.ts';
import { emitFile, rsF64, runRust } from './support.ts';
import ts from 'typescript';

const filePath = fileURLToPath(new URL('./fixtures/errors-ownList.ts', import.meta.url));
const S = rsStrLit;
const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
const fromHex = (h: string) => (h === '' ? '' : String.fromCharCode(...h.split('.').map((x) => parseInt(x, 16))));

// The wrapper's factory, run here with the fixture's classes.
const g = globalThis as { __xtrMakeError?: (p: string) => unknown; __xtrErrorClasses?: unknown };
delete g.__xtrMakeError;
delete g.__xtrErrorClasses;
new Function('cs', `${ts.transpile(ERROR_FACTORY)}\n__xtrRegisterErrors(cs);`)({ AppError: f.AppError, NotFound: f.NotFound, Plain: f.Plain, Measurement: f.Measurement });

const num = (v: unknown) => (typeof v === 'number' ? (Object.is(v, -0) ? '-0' : String(v)) : JSON.stringify(v));
/** Everything that tells an error apart in JS: its class (and those it inherits from), name, message and own properties. */
function describe(e: unknown): string {
  if (!(e instanceof Error)) return `not an Error: ${String(e)}`;
  const classes = [f.AppError, f.NotFound, f.Plain, f.Measurement, RangeError, TypeError, Error].map((C) => (e instanceof C ? C.name : '-')).join(',');
  const ownOnes = Object.keys(e).sort().map((k) => `${k}=${num((e as unknown as Record<string, unknown>)[k])}`).join(',');
  return `${Object.getPrototypeOf(e).constructor.name}|${classes}|${e.name}|${Object.hasOwn(e, 'message') ? e.message : '<none>'}|${ownOnes}`;
}
function js(fn: () => unknown): string {
  try {
    return `ok ${num(fn())}`;
  } catch (e) {
    return `throw ${describe(e)}`;
  }
}

const SHOW = `
fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }
trait TsnShow { fn show(self) -> String; }
impl TsnShow for TsnStr { fn show(self) -> String { format!("s {}", tsn_hex(&self)) } }
impl TsnShow for i32 { fn show(self) -> String { format!("i {}", self) } }
impl TsnShow for f64 { fn show(self) -> String { format!("f {:016x}", self.to_bits()) } }
impl<T: TsnShow> TsnShow for Result<T, TsnErr> {
    fn show(self) -> String {
        match self {
            Ok(v) => v.show(),
            Err(e) => match e.payload() { Some(p) => format!("p {} {}", e.code(), tsn_hex(&p)), None => format!("e {} {}", e.name(), e.message().map(|m| tsn_hex(m)).unwrap_or_default()) },
        }
    }
}
`;

/** The Rust output in the same format as `js`: the value, or the error recreated by the factory. */
function fromRust(l: string): string {
  const [k, a, b] = l.split(' ');
  if (k === 's') return `ok ${JSON.stringify(fromHex(a))}`;
  if (k === 'i') return `ok ${a}`;
  if (k === 'f') return `ok ${num(new Float64Array(new BigUint64Array([BigInt('0x' + a)]).buffer)[0])}`;
  if (k === 'p') {
    assert.equal(a, '50');
    return `throw ${describe(g.__xtrMakeError!(fromHex(b ?? '')))}`;
  }
  return `rust: ${l}`;
}

test('custom error classes compile without diagnostics', () => {
  assert.deepEqual(emitFile(filePath).diagnostics.map((d) => `${d.code} ${d.message}`), []);
});

test('custom error classes: throw, catch, instanceof, name, message and fields as in Node; escaping ones, recreated', () => {
  const { code } = emitFile(filePath);
  const cases: { rs: string; js: string }[] = [];
  for (const p of ['', 'abc', 'x/y', 'r', 'p', 'x\uD800"\\\n']) {
    cases.push({ rs: `test(${S(p)})`, js: js(() => f.test(p)) });
    cases.push({ rs: `throws(${S(p)})`, js: js(() => f.throws(p)) });
    cases.push({ rs: `rethrows(${S(p)})`, js: js(() => f.rethrows(p)) });
  }
  for (const [v, x] of [[1.5, ''], [-0, 'a'], [NaN, ''], [2, 'é😀']] as [number, string][]) cases.push({ rs: `measures(${rsF64(v)}, ${S(x)})`, js: js(() => f.measures(v, x)) });
  for (const v of [3, -1, NaN]) cases.push({ rs: `fields(${rsF64(v)})`, js: js(() => f.fields(v)) });
  const out = runRust(code + SHOW, cases.map((c) => `println!("{}", (${c.rs}).show());`).join('\n')).trim().split('\n');
  const diffs = cases.flatMap((c, i) => {
    const r = fromRust(out[i]);
    return r === c.js ? [] : [`${c.rs}: js=«${c.js}» rust=«${r}»`];
  });
  assert.deepEqual(diffs, []);
});

void hex;

test('the Release wrapper registers the module\'s classes with extends in the error factory', async () => {
  const { transformSource } = await import('../packages/xtrjs/src/transform.ts');
  const src = `class E extends RangeError { constructor(n: f64) { super('bad'); this.name = 'E'; } }
class Another { x: f64 = 1; }
export function g(n: f64): f64 { if (n < 0) throw new E(n); return new Another().x + n; }
`;
  const out = transformSource('/x/b.xtr.ts', src, { dev: false })!;
  assert.ok(out.includes(ERROR_FACTORY));
  assert.match(out, /__xtrRegisterErrors\(\{ "E": E \}\);/);
  assert.equal(transformSource('/x/c.xtr.ts', 'export function h(n: f64): f64 { return n; }\n', { dev: false })!.includes('__xtrRegisterErrors'), false);
});
