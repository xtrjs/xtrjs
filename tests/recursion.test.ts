// Deep recursion: natively a function that can recurse (directly, mutually, through a method, a local function or a
// function value) checks the native stack and throws JavaScript's own
// `RangeError: Maximum call stack size exceeded`, which a XTR `catch` catches, instead of overflowing the stack and
// aborting the process. The depth at which it throws differs from Hermes and V8 (docs/language.md, Known differences).
// Each case runs in Node and in Rust (tests/fixtures/recursion.ts), and through the real bridge in Hermes, synchronously and
// on a worker thread of an async export (512 KB of stack on Apple platforms).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/recursion.ts';
import { emitFile, rsF64, runRust } from './support.ts';
import { hermes } from './hermes.ts';
import { run, runner } from './bridge.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/recursion.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

const bitsHex = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
const hexUtf8 = (s: string) => Buffer.from(s, 'utf8').toString('hex');

function js(fn: () => number): string {
  try {
    return `ok ${bitsHex(fn())}`;
  } catch (e) {
    if (!(e instanceof Error)) return `throw non-error ${String(e)}`;
    return `throw ${e.name} ${hexUtf8(e.message)}`;
  }
}

const SHOW = `
trait TsnShow { fn show(self) -> String; }
impl TsnShow for f64 { fn show(self) -> String { format!("ok {:016x}", self.to_bits()) } }
impl<T: TsnShow> TsnShow for Result<T, TsnErr> {
    fn show(self) -> String {
        match self {
            Ok(v) => v.show(),
            Err(e) => format!("throw {} {}", e.name(), e.message_utf8().map(|m| m.bytes().map(|b| format!("{:02x}", b)).collect::<String>()).unwrap_or("-".to_string())),
        }
    }
}
`;

const DEEP = 1e6;

test('too deep a recursion throws JavaScript\'s RangeError, which an XTR catch catches (Node and Rust)', () => {
  const { code, diagnostics } = emitFile(FIXTURE);
  assert.deepEqual(diagnostics, []);
  const cases: { rs: string; js: string }[] = [];
  const add = (name: keyof typeof f, n: number) => cases.push({ rs: `(${name}(${rsF64(n)})).show()`, js: js(() => (f[name] as (x: number) => number)(n)) });
  for (const n of [0, 100, DEEP]) add('deep', n);
  for (const n of [100, DEEP]) add('safe', n);
  add('after', DEEP);
  for (const n of [10, 11, DEEP]) add('parity', n);
  for (const n of [100, DEEP]) add('list', n);
  add('iteratedList', DEEP);
  add('functionChain', DEEP);
  add('stringFields', DEEP);
  for (const n of [100, DEEP]) add('local', n);
  add('value', 100);
  for (const n of [100, DEEP]) add('caughtValue', n);
  for (const n of [100, DEEP]) add('valueInMap', n);
  add('fib', 20);
  add('flat', 3);
  // The JavaScript side really throws at this depth (otherwise the comparison would prove nothing).
  assert.match(js(() => f.deep(DEEP)), /^throw RangeError /);
  const out = runRust(code + SHOW, [...cases.map((c) => `println!("{}", ${c.rs});`), `println!("{}", (deepWithTry(${rsF64(DEEP)})).show());`].join('\n')).trim().split('\n');
  const bad = cases.flatMap((c, i) => (out[i] === c.js ? [] : [`${c.rs}: js=«${c.js}» rust=«${out[i]}»`]));
  assert.deepEqual(bad, []);
  // Caught in the deepest frame, on both sides: a number (whose value depends on the depth).
  assert.match(js(() => f.deepWithTry(DEEP)), /^ok /);
  assert.match(out[cases.length], /^ok /);
});

test('only functions that can recurse check the stack', () => {
  const { code } = emitFile(FIXTURE);
  const body = (name: string) => {
    const i = code.indexOf(`fn ${name}(`);
    assert.ok(i >= 0, name);
    return code.slice(i, code.indexOf('\n}\n', i));
  };
  assert.doesNotMatch(body('flat'), /tsn_stack|tsn_sp/);
  assert.doesNotMatch(body('safe'), /tsn_sp\(\)/);
  // The check is at each call inside the cycle, with the limit passed along (no thread-local read per call); the
  // functions that throw nothing else and have no `try` have no Result: the marked panic goes up to the wrapper.
  assert.match(body('tsn_r_deep'), /tsn_r_deep\(.*tsn_stack_step_p\(tsn_pl\)\)/);
  assert.match(body('tsn_r_isEven'), /tsn_r_isOdd\(.*tsn_stack_step_p\(tsn_pl\)\)/);
  assert.match(body('tsn_r_isOdd'), /tsn_r_isEven\(.*tsn_stack_step_p\(tsn_pl\)\)/);
  assert.match(body('tsn_r_fib'), /tsn_r_fib\(.*tsn_stack_step_p\(tsn_pl\)\)/);
  assert.match(code, /fn deep\(n: f64\) -> Result<f64, TsnErr> \{ let tsn_pl = tsn_stack_lim\(\); if tsn_sp\(\) <= tsn_pl \{ return Err\(tsn_err_stack\(\)\); \} tsn_stack_catch\(/);
  assert.match(code, /fn tsn_r_deep\(mut n: f64, tsn_pl: usize\) -> f64 \{/);
});

const SCENARIO = `
let failures = 0;
const bad = [];
function see(f) { try { return String(f()); } catch (e) { return 'throws ' + e.name + ': ' + e.message + ' ' + (e instanceof RangeError); } }
function testCase(name, nat, js) {
  const a = see(nat), b = see(js);
  print(name, a === b, a.replace(/ /g, '_'));
  if (a !== b) { failures++; bad.push(name + ': ' + a + ' <> ' + b); }
}
const H = ${DEEP};
testCase('deep', () => N.deep(H), () => J.deep(H));
testCase('deep100', () => N.deep(100), () => J.deep(100));
testCase('safe', () => N.safe(H), () => J.safe(H));
testCase('message', () => N.message(H), () => J.message(H));
testCase('after', () => N.after(H), () => J.after(H));
testCase('parity', () => N.parity(H), () => J.parity(H));
testCase('list', () => N.list(H), () => J.list(H));
testCase('iteratedList', () => N.iteratedList(H), () => J.iteratedList(H));
testCase('functionChain', () => N.functionChain(H), () => J.functionChain(H));
testCase('stringFields', () => N.stringFields(H), () => J.stringFields(H));
testCase('local', () => N.local(H), () => J.local(H));
testCase('value', () => N.value(H), () => J.value(H));
testCase('value100', () => N.value(100), () => J.value(100));
testCase('caughtValue', () => N.caughtValue(H), () => J.caughtValue(H));
testCase('valueInMap', () => N.valueInMap(H), () => J.valueInMap(H));
const settle = (p) => p.then((v) => 'ok ' + v, (e) => 'throws ' + e.name + ': ' + e.message + ' ' + (e instanceof RangeError));
Promise.all([settle(N.deepAsync(H)), settle(J.deepAsync(H)), settle(N.deepAsync(1000)), settle(J.deepAsync(1000))]).then(([a, b, c, d]) => {
  print('async', a === b && c === d, a.replace(/ /g, '_'), c.replace(/ /g, '_'));
  if (a !== b || c !== d) { failures++; bad.push('async: ' + a + ' <> ' + b + ' / ' + c + ' <> ' + d); }
  print('failures', failures, JSON.stringify(bad));
  done();
});
`;

for (const v of VERSIONS) {
  test(`deep recursion in Hermes ${v}: the same RangeError as JavaScript, on the JS thread and on a worker thread`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const l = run(runner(FIXTURE, v), FIXTURE, SCENARIO);
    assert.deepEqual(l.failures, ['0', '[]']);
    assert.deepEqual(l.deep, ['true', 'throws_RangeError:_Maximum_call_stack_size_exceeded_true']);
    assert.deepEqual(l.async?.[0], 'true');
  });
}

test('cargo builds the crate with panic = "unwind" even if the environment asks for abort', async () => {
  const { cargoEnv } = await import('../packages/xtrjs/src/compiler/project.ts');
  assert.deepEqual(cargoEnv({ CARGO_PROFILE_RELEASE_PANIC: 'abort' }), { CARGO_PROFILE_RELEASE_PANIC: 'unwind' });
  assert.throws(() => cargoEnv({ RUSTFLAGS: '-C opt-level=3 -C panic=abort' }), /RUSTFLAGS contains panic=abort/);
  assert.throws(() => cargoEnv({ CARGO_ENCODED_RUSTFLAGS: '-Cpanic=abort' }), /CARGO_ENCODED_RUSTFLAGS/);
});

test('a closure recursive through a function variable compiles the same alone as with another file that has one of the same type', async () => {
  // Regression: the second file saw the function type already marked (calls of values of that type catch the stack
  // error) and its closure "could throw", so it could not be a value (TSN118). The stack error is not a real error.
  const { loadProgram } = await import('../packages/xtrjs/src/compiler/frontend.ts');
  const { emitRust } = await import('../packages/xtrjs/src/compiler/emit.ts');
  const dir = mkdtempSync(join(tmpdir(), 'xtr-rec-value-'));
  const source = (g: string) => `export function ${g}(n: f64): f64 {
  let f: (x: f64) => f64 = (x) => x;
  f = (x) => (x <= 0 ? 0 : x + f(x - 1));
  try {
    return f(n);
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
}
`;
  const a = join(dir, 'a.xtr.ts');
  const b = join(dir, 'b.xtr.ts');
  writeFileSync(a, source('g1'));
  writeFileSync(b, source('g2'));
  const r = emitRust(loadProgram([a, b]).program);
  assert.deepEqual(r.diagnostics.map((d: { code: string; line: number }) => `${d.line} ${d.code}`), []);
  const out = runRust(r.code + SHOW, ['g1(3.0)', 'g2(3.0)', `g1(${rsF64(DEEP)})`, `g2(${rsF64(DEEP)})`].map((c) => `println!("{}", (${c}).show());`).join('\n')).trim().split('\n');
  const n = (x: number) => `ok ${bitsHex(x)}`;
  assert.deepEqual(out, [n(6), n(6), n(-1), n(-1)]);
});
