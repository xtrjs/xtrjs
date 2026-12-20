// Typed JSON.parse gives the same in JS (Debug, and the Release JS fallback) as natively: the Babel plugin wraps each
// `JSON.parse(s)` of a *.xtr.ts with the same shape check the native code does (tests/fixtures/json-shape.xtr.ts).
// Both throw the same TypeError (class, message and path) and accept the same texts, and the value is the same: a
// new object with the declared keys, in declaration order (a missing optional, `undefined`).
//
// The native side runs through the real bridge in Hermes 0.5 and 0.9 (the crate registry, cpp/xtr_jsi.cpp and
// tests/c/state_jsi.cpp, like tests/docs-examples.test.ts); the JS side is the output of the Babel plugin with the
// React Native preset (examples/rn-bench/node_modules), in the same Hermes and in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { hashesWithImports, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { hermes } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = join(root, 'tests/fixtures/json-shape.xtr.ts');
const RN = join(root, 'examples/rn-bench');
const PLUGIN = join(root, 'packages/xtrjs/src/babel.cjs');
const hasRN = existsSync(join(RN, 'node_modules/@babel/core/package.json')) && existsSync(join(RN, 'node_modules/@react-native/babel-preset/package.json'));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

const ROUTE_OK = '{"legs":[{"kind":"walk","meters":120.5},{"kind":"bus","line":"7","stops":[1,2]}],"total":3,"extra":null,"mode":"brief","pair":[1,"a"],"active":true,"point":{"x":1,"y":2}}';
const path = (change: Record<string, unknown>, remove: string[] = []) => {
  const o: Record<string, unknown> = { ...JSON.parse(ROUTE_OK), ...change };
  for (const k of remove) delete o[k];
  return JSON.stringify(o);
};

/** [fixture function, text]. */
const CASES: [string, string | number][] = [
  // Valid: the value is the same (keys, order, undefined for optionals, -0).
  ['path', ROUTE_OK],
  ['path', path({ note: 'n', maybe: null })],
  ['path', path({ maybe: 7 })],
  // Extra keys (anywhere), another order, repeated keys (the last one wins) and __proto__.
  ['path', '{"zz":1,"point":null,"active":false,"pair":[-0,"\\u00f1"],"mode":"fast","extra":"e","total":1e400,"legs":[{"meters":1,"kind":"walk","kind":"walk","another":[1,{}]},{"stops":[2147483647,-2147483648],"line":"\\ud800","kind":"bus","__proto__":1}],"total":-1.5,"__proto__":{"x":1}}'],
  ['point', '{"y":2,"x":1,"x":3}'],
  ['point', 'null'],
  ['point', ' {"x":-0,"y":5e-324} '],
  ['points', '[null,{"x":1,"y":2},null]'],
  ['integers', '[0,-1,2147483647,-2147483648,1e3,1.0,10E-1]'],
  ['numbers', '[0,-0,1e21,1e-7,5e-324,1.7976931348623157e308,1e309,-1e400,123456789012345678901234567890,9007199254740993,0.1]'],
  ['matrix', '[[],[1],[2,3]]'],
  ['tuple', '["a",7,true]'],
  ['text', '"\\ud800\\u0000x\\n"'],
  ['boolean', 'false'],
  ['number', '-0'],
  ['modes', '["a","b","a"]'],
  ['ones', '[1,2.5,1.0,25e-1]'],
  ['colors', '[0,1,0,2]'],
  ['colors', '[-0,1e0,20e-1]'],
  ['levels', '[1,5,10,1.0,1e1]'],
  ['bits', '[1,2,3,0.5,-1,1e400]'],
  ['order', '{"bits":[],"color":2,"id":"p","previous":null,"x":7}'],
  ['order', '{"id":"p","color":0,"level":5,"bits":[3,1],"previous":1}'],
  ['event', '{"kind":"paint","color":1}'],
  ['event', '{"kind":"nothing","color":7}'],
  ['pairColor', '[2,"a"]'],
  ['oneColor', '1'],
  // Round trip (TSN129 no longer exists): the same text in JS and natively.
  ['writeback', ROUTE_OK],
  ['writeback', path({ note: 'n', maybe: null, zz: [1, 2], total: -0 })],
  ['writeback', '{"zz":1,"point":{"y":-0,"x":1e21,"z":0},"active":false,"pair":[-0,"\\u00f1"],"mode":"fast","extra":"e","total":1e400,"legs":[{"meters":1,"kind":"walk","kind":"walk","another":[1,{}]},{"stops":[2147483647,-2147483648],"line":"\\ud800","kind":"bus","__proto__":1}],"maybe":3,"total":-1.5,"__proto__":{"x":1}}'],
  ['roundTripIndent', path({ maybe: 2, note: 'x', another: 1 })],
  ['roundTripIndent', '{"legs":[],"total":0.1,"extra":null,"mode":"brief","pair":[5e-324,""],"active":true,"point":null}'],
  ['roundTripTree', '{"z":0,"legs":[[{"meters":0.5,"kind":"walk"}]],"children":[{"label":"y","v":2},{"v":3,"q":1}],"v":-7}'],
  ['roundTripOrder', '{"previous":null,"bits":[0.5,1e400],"color":0,"id":"p"}'],
  ['roundTripOrder', '{"id":"q","color":1,"level":10,"bits":[-1],"previous":2,"another":true}'],
  ['roundTripPoints', '[{"y":1,"x":2,"w":3},null,{"x":-0,"y":0}]'],
  ['roundTripEvent', '{"color":2,"kind":"paint","x":1}'],
  ['roundTripEvent', '{"kind":"nothing","color":2}'],
  ['writeback', path({ total: 'x' })],
  // As an argument (not JSON): any number, unchecked, in both.
  ['fromColor', 7],
  ['fromColor', 0.5],
  ['dirs', '["up","down"]'],
  ['tree', '{"v":1,"children":[{"v":2},{"v":3,"label":"y","z":0}],"legs":[[],[{"kind":"walk","meters":0}]]}'],
  ['leg', '{"meters":2,"kind":"walk"}'],
  ['leg', '{"kind":"bus","line":"x","stops":[],"meters":4}'],
  ['odd', '{"constructor":3}'],
  ['odd', '{"constructor":3,"toString":"t"}'],
  ['annotated', '{"x":1,"y":2}'],
  ['argument', '{"x":1,"y":2,"z":3}'],
  ['field', '{"y":2,"x":1,"w":0}'],
  ['returned', path({ note: 'hola' })],
  ['caught', '{"x":4,"y":0}'],
  ['generic', '{"x":4,"y":1}'],
  // Values of another shape: TypeError with the same path and message.
  ['path', '[]'],
  ['path', path({}, ['total'])],
  ['path', path({ legs: [{ kind: 'train' }] })],
  ['path', path({ legs: [{ line: 'x' }] })],
  ['path', path({ legs: [{ kind: 'bus', line: 'x', stops: [1, 1.5] }] })],
  ['path', path({ legs: [{ kind: 'bus', line: 'x', stops: [0] }] }).replace('[0]', '[-0]')],
  ['path', path({ legs: [{ kind: 'bus', line: 'x', stops: [2147483648] }] })],
  ['path', path({ legs: [{ kind: 'bus', line: 7, stops: [] }] })],
  ['path', path({ legs: [{ kind: 1 }] })],
  ['path', path({ mode: 'long_' })],
  ['path', path({ pair: [1, 'a', 2] })],
  ['path', path({ pair: [1, 2] })],
  ['path', path({ total: '1', active: 1 })],
  ['path', path({ note: null })],
  ['path', path({ maybe: 1.5 })],
  ['path', path({ maybe: 'x' })],
  ['path', path({ extra: 3 })],
  ['path', path({}, ['extra'])],
  ['path', path({ point: { x: 1 } })],
  ['path', path({ point: [] })],
  ['path', path({ active: 'true' })],
  ['path', path({ legs: {} })],
  ['path', '"path"'],
  ['path', '7'],
  ['path', 'null'],
  ['path', 'true'],
  ['point', '{"x":1,"y":"2"}'],
  ['point', '[1,2]'],
  ['point', '7'],
  ['points', '[null,{"x":1}]'],
  ['integers', '[1,1.5]'],
  ['integers', '[-0]'],
  ['integers', '[1e10]'],
  ['integers', '[1e400]'],
  ['integers', '{"0":1}'],
  ['numbers', '[1,null]'],
  ['numbers', '[1,"1"]'],
  ['numbers', '[[1]]'],
  ['numbers', '['.repeat(1000) + ']'.repeat(1000)],
  ['matrix', '[[1],2]'],
  ['tuple', '["a",7]'],
  ['tuple', '["a",-0,true]'],
  ['tuple', '["a",7,"true"]'],
  ['tuple', '{"0":"a","1":7,"2":true,"length":3}'],
  ['text', '1'],
  ['text', 'null'],
  ['boolean', '0'],
  ['number', '"1"'],
  ['modes', '["a","c"]'],
  ['modes', '["a",1]'],
  ['ones', '[2]'],
  ['ones', '["1"]'],
  // Numeric enums: only their members (enum, const enum and computed members), with the same TypeError.
  ['colors', '[3]'],
  ['colors', '[0,7]'],
  ['colors', '[0.5]'],
  ['colors', '[-1]'],
  ['colors', '[1e400]'],
  ['colors', '["Red"]'],
  ['colors', '[null]'],
  ['levels', '[1,2]'],
  ['levels', '[0]'],
  ['bits', '[4]'],
  ['bits', '[0]'],
  ['bits', '[-1e400]'],
  ['order', '{"id":"p","color":3,"bits":[],"previous":null}'],
  ['order', '{"id":"p","color":0,"level":2,"bits":[],"previous":null}'],
  ['order', '{"id":"p","color":0,"bits":[1,5],"previous":null}'],
  ['order', '{"id":"p","color":0,"bits":[],"previous":9}'],
  ['order', '{"id":"p","color":0,"level":null,"bits":[],"previous":null}'],
  ['event', '{"kind":"paint","color":3}'],
  ['event', '{"kind":"paint"}'],
  ['pairColor', '[5,"a"]'],
  ['oneColor', '9'],
  ['oneColor', '"Blue"'],
  ['dirs', '["up","left"]'],
  ['dirs', '[0]'],
  ['tree', '{"v":1,"children":[{"v":2,"label":"z"}],"legs":[]}'],
  ['tree', '{"v":1,"children":[],"legs":[[{"kind":"walk"}]]}'],
  ['leg', '{"kind":null}'],
  ['leg', '{}'],
  ['odd', '{}'],
  ['odd', '{"constructor":1,"toString":2}'],
  ['annotated', '{"x":1}'],
  ['argument', '{"y":1,"x":"1"}'],
  ['field', '{"x":[],"y":1}'],
  ['returned', path({ note: 1 })],
  ['caught', '{"x":"4","y":0}'],
  ['generic', '{"x":4}'],
  // Strings with quotes, control characters, surrogates and `$ .` in the message: written as JSON.stringify does.
  ['path', path({ mode: 'a"b\\c\n\u0001\ud800 $ .x $ [0]' })],
  ['text', '{"a\\"b":1}'],
  // Text that is not JSON: SyntaxError before the shape check (in Node, with V8's message).
  ['path', '[1, 2'],
  ['point', '{"x":1,}'],
  ['caught', '{"x":'],
  ['number', '1.'],
];

type Res = { value: string; json: string };

/** The value with everything visible from JS: own keys in order, undefined, -0, prototype, the error class. */
const DUMP = `
function dump(v) {
  if (v === undefined) return 'undefined';
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === null || typeof v === 'boolean') return String(v);
  if (v instanceof Error) {
    const c = v instanceof TypeError ? 'TypeError' : v instanceof SyntaxError ? 'SyntaxError' : v instanceof RangeError ? 'RangeError' : 'Error';
    return c + '(' + v.name + '): ' + v.message;
  }
  if (Array.isArray(v)) return '[' + v.map(dump).join(',') + ']' + (Object.keys(v).length !== v.length || Object.getPrototypeOf(v) !== Array.prototype ? ' (extra own keys or prototype)' : '');
  const proto = Object.getPrototypeOf(v) === Object.prototype ? '' : ' (prototype ' + String(Object.getPrototypeOf(v)) + ')';
  return '{' + Object.getOwnPropertyNames(v).map((k) => JSON.stringify(k) + ':' + dump(v[k])).join(',') + '}' + proto;
}
function run(M, fn, s) {
  try {
    const v = M[fn](s);
    return { value: dump(v), json: v instanceof Object ? String(JSON.stringify(v)) : '' };
  } catch (e) {
    return { value: dump(e), json: '' };
  }
}
`;

function babel(mode: 'js' | 'native'): string {
  const req = createRequire(join(RN, 'package.json'));
  const r = req('@babel/core').transformSync(readFileSync(FIXTURE, 'utf8'), {
    filename: FIXTURE,
    babelrc: false,
    configFile: false,
    caller: { name: 'metro', bundler: 'metro', platform: 'ios' },
    envName: 'development',
    presets: [req.resolve('@react-native/babel-preset')],
    plugins: [[PLUGIN, { mode }]],
  });
  return r.code as string;
}

const modulo = (code: string) => `(function () { var module = { exports: {} }; (function (module, exports, require) {${code}\n})(module, module.exports, function () { return {}; }); return module.exports; })()`;

function inNode(code: string): Res[] {
  const ctx: Record<string, unknown> = { console: { warn() {}, log() {} } };
  vm.createContext(ctx);
  return vm.runInContext(`${DUMP}\nconst M = ${modulo(code)};\n${JSON.stringify(CASES)}.map(([fn, s]) => run(M, fn, s));`, ctx) as Res[];
}

const available = VERSIONS.filter((v) => hermes(v));
const row = (i: number) => `${CASES[i][0]}(${String(CASES[i][1]).slice(0, 120)})`;

test('typed JSON.parse: JS (Babel plugin) and native (real bridge, Hermes 0.5 and 0.9) give the same value or the same error; Node, the same as native', { skip: (!hasRN && 'no examples/rn-bench/node_modules') || (available.length === 0 && 'no Hermes in the React Native cache (see tests/hermes.ts)') }, () => {
  const out = mkdtempSync(join(tmpdir(), 'xtr-json-js-'));
  const fixturesDir = join(root, 'tests/fixtures');
  const { program, emitted } = validate([FIXTURE], { jsi: true, root: fixturesDir });
  assert.ok(emitted);
  const hashOf = hashesWithImports(program);
  const r = compileCrate([FIXTURE], out, { jsi: true, root: fixturesDir, hashes: Object.fromEntries(emitted.exports.map((f) => [f.name, hashOf.get(f.loc.file) ?? ''])) });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const js = babel('js');
  const native = babel('native');
  assert.ok(native.includes('__xtrPick'), 'the native build has the wrapper');
  const script = join(out, 'script.js');
  writeFileSync(
    script,
    `${DUMP}
const warnings = [];
console = { log: print, info: print, debug: print, error: print, warn: (...a) => warnings.push(a.join(' ')) };
const N = ${modulo(native)};
const J = ${modulo(js)};
const natives = Object.keys(N).filter((k) => !k.startsWith('__') && N[k] === globalThis.__xtr[k]);
print('NATIVES ' + JSON.stringify(natives));
print('WARNINGS ' + JSON.stringify(warnings));
for (const [fn, s] of ${JSON.stringify(CASES)}) print('CASE ' + JSON.stringify({ n: run(N, fn, s), j: run(J, fn, s) }));
done();
`,
  );
  const node = inNode(js);
  for (const version of available) {
    const h = hermes(version)!;
    const d = join(h.dir, 'destroot');
    const fw = join(d, 'Library/Frameworks/macosx');
    const bin = join(out, `json_js_${version}`);
    const cpp = join(root, 'packages/xtrjs/cpp');
    const cc = spawnSync('clang++', ['-std=c++20', '-O1', join(root, 'tests/c/state_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
    assert.equal(cc.status, 0, cc.stderr);
    const x = spawnSync(bin, [script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(x.status, 0, x.stdout + x.stderr);
    const lines = x.stdout.trim().split('\n');
    const natives = JSON.parse(lines.find((l) => l.startsWith('NATIVES '))!.slice(8)) as string[];
    assert.equal(lines.find((l) => l.startsWith('WARNINGS ')), 'WARNINGS []');
    assert.equal(natives.length, 36, `${version}: every export runs natively: ${natives.join(' ')}`);
    const cases = lines.filter((l) => l.startsWith('CASE ')).map((l) => JSON.parse(l.slice(5)) as { n: Res; j: Res });
    assert.equal(cases.length, CASES.length);
    const diffs = cases.flatMap((c, i) => (JSON.stringify(c.n) === JSON.stringify(c.j) ? [] : [`${row(i)}\n    native: ${c.n.value} ${c.n.json}\n    js:     ${c.j.value} ${c.j.json}`]));
    assert.deepEqual(diffs, [], `${version}: JS and native differ`);
    // Some pinned results: the message of a numeric enum and the round trip.
    const fixed = (fn: string, s: string | number) => cases[CASES.findIndex(([f, x]) => f === fn && x === s)].n.value;
    assert.equal(fixed('colors', '[0,7]'), 'TypeError(TypeError): JSON.parse: the JSON does not match the type Array<f64>: at $[1]: expected Color (0 | 1 | 2), got the number 7');
    assert.equal(fixed('order', '{"id":"p","color":0,"bits":[1,5],"previous":null}'), 'TypeError(TypeError): JSON.parse: the JSON does not match the type Order: at $.bits[1]: expected Bits (1 | 2 | 3 | 0.5 | -1 | Infinity), got the number 5');
    assert.equal(fixed('colors', '[-0,1e0,20e-1]'), '[-0,1,2]');
    assert.equal(fixed('roundTripOrder', '{"previous":null,"bits":[0.5,1e400],"color":0,"id":"p"}'), JSON.stringify('{"id":"p","color":2,"bits":[0.5,null,3],"previous":0}'));
    assert.equal(fixed('fromColor', 7), '"c7"');
    // Node: the same as native, except for a SyntaxError's message (V8 words them differently; the class is the same).
    const inNode_ = cases.flatMap((c, i) => {
      const noMessage = (r: Res) => JSON.stringify(r).replace(/SyntaxError[^"]*/, 'SyntaxError');
      const n = noMessage(c.n);
      const j = noMessage(node[i]);
      // `1.`: Hermes accepts it and V8 does not (language.md, JSON).
      if (CASES[i][1] === '1.') return [];
      return n === j ? [] : [`${row(i)}\n    native: ${c.n.value}\n    node:   ${node[i].value}`];
    });
    assert.deepEqual(inNode_, [], `${version}: Node and native differ`);
    const types = cases.filter((c) => c.n.value.startsWith('TypeError')).length;
    assert.ok(types >= 60, `${version}: ${types} cases with a TypeError`);
  }
});
