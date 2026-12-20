// `x!` on undefined or null used right away as an object (`x!.p`, `x!.m()`, `x!.p = v`, `x![i]`): natively, the same
// TypeError as Hermes (class and message), which a catch can catch (tests/fixtures/non_null.ts). V8's messages
// differ ("Cannot read properties of undefined (reading 'push')"): compared with Hermes 0.5 and 0.9 (tests/hermes.ts)
// and, without Hermes on the host, with what Hermes gave, stored here.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { emit, emitFile, runRust } from './support.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const filePath = fileURLToPath(new URL('./fixtures/non_null.ts', import.meta.url));
const SHOW = `
trait TsnText { fn text(self) -> String; }
impl TsnText for TsnStr { fn text(self) -> String { self.to_lossy() } }
impl TsnText for f64 { fn text(self) -> String { format!("{}", self) } }
impl<T: TsnText> TsnText for Result<T, TsnErr> {
    fn text(self) -> String { match self { Ok(v) => v.text(), Err(e) => format!("uncaught {:?}", e.kind()) } }
}
`;

const CALLS = [
  'mapPush(1)', 'mapPush(2)', 'fieldMap(1)', 'fieldMap(2)',
  'optionals(0)', 'optionals(1)', 'optionals(2)', 'optionals(3)',
  'lookup(&vec![1.0, 2.0], 1)', 'lookup(&vec![1.0, 20.0], 1)', 'lookup(&vec![1.0, 2.0], 5)', 'lookup(&vec![], -1)',
  'instances(0)', 'instances(1)', 'uncaught(1)',
];
// What Hermes prints (0.5 and 0.9 give the same).
const HERMES = [
  'ok 2', "TypeError: Cannot read property 'push' of undefined", 'ok 2 6', "TypeError: Cannot read property 'x' of undefined",
  "TypeError: Cannot read property 'length' of undefined | TypeError: Cannot read property 'tags' of null | TypeError: Cannot convert undefined value to object | TypeError: Cannot read property 'length' of undefined | ",
  "4 TypeError: Cannot read property 'tags' of null | TypeError: Cannot convert undefined value to object | TypeError: Cannot read property 'length' of undefined | ",
  "4 1 TypeError: Cannot convert null value to object | TypeError: Cannot read property 'length' of null | ",
  '4 1 7 1 ',
  "TypeError: Cannot read property 'x' of undefined / 2", 'ok 20', "TypeError: Cannot read property 'x' of undefined / TypeError: Cannot read property 'x' of undefined",
  "TypeError: Cannot read property 'x' of undefined / TypeError: Cannot read property 'x' of undefined",
  'ok 2 2', "TypeError: Cannot read property 'raise' of undefined", '1',
];

test('x!.p, x!.m(), x!.p = v and x![i] on undefined/null: the Hermes TypeError, catchable', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const out = runRust(code + SHOW, CALLS.map((c) => `println!(">{}", (${c}).text());`).join('\n')).trim().split('\n').map((l) => l.slice(1));
  assert.deepEqual(out, HERMES);
  if (!hermes()) return;
  const js = CALLS.map((c) => `print(${c.replace(/&vec!\[(.*?)\]/g, '[$1]').replace(/(\d)\.0/g, '$1')});`).join('\n');
  for (const v of ['260318099.0.5', '260318099.0.9']) {
    assert.deepEqual(inHermes(`${scriptOf(filePath)}\n${js}\n`, {}, v).trim().split('\n'), HERMES, `Hermes ${v}`);
  }
});

test('uncaught, it leaves the export as a TypeError; `x!` not used as an object is the XTR TypeError', () => {
  const unused = emit('export function f(m: Map<i32, f64>): f64 { return m.get(1)!; }').code;
  assert.match(unused, /XTR: non-null assertion failed: m\.get\(1\)! is undefined \(prog\.ts:1\)/);
  assert.doesNotMatch(unused, /tsn_undefined\(/);
  // Arguments with side effects: JS throws before evaluating them; natively they are evaluated before the receiver, hence the XTR error.
  const effects = emit('function g(): f64 { return 1; }\nexport function f(m: Map<i32, f64[]>): void { m.get(1)!.push(g()); }').code;
  assert.doesNotMatch(effects, /Cannot read property/);
  assert.match(emit('export function f(m: Map<i32, f64[]>): void { m.get(1)!.push(2); }').code, /Cannot read property 'push' of undefined/);
});
