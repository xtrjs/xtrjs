// The native save and load of stores (src/compiler/persist-emit.ts, persist-runtime.ts) through the real bridge in Hermes
// 0.5 and 0.9 (tests/bridge.ts), against the JavaScript twin (store/format.cjs): the same bytes for the same state, each
// side reads the other's files, the reference files of tests/fixtures/store-format, the same cause for every damaged
// file (under ASan), a differential fuzz with a fixed seed, and a save that keeps what the store held when it was called.
// `J` is the Debug build of tests/fixtures/store-persist.xtr.ts (the twin reads and writes it through __storePersist),
// `N` the Release one (its registry functions `<Class>__persist__save|load|bytes`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';
import { linked, runner, runScript } from './bridge.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { checkFfi } from '../packages/xtrjs/src/compiler/ffi.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/store-persist.xtr.ts', import.meta.url));
const REFS = fileURLToPath(new URL('./fixtures/store-format/', import.meta.url));
const STORE = fileURLToPath(new URL('../packages/xtrjs/store/', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];
const CLASSES = ['All', 'Small', 'Items', 'Hand'];

// The twin, its helpers and what every script uses.
const PRELUDE = `
const fmt = (function () {
  const b = { exports: {} };
  (function (module, exports) { ${readFileSync(join(STORE, 'bytes.cjs'), 'utf8')} })(b, b.exports);
  const f = { exports: {} };
  (function (module, exports, require) { ${readFileSync(join(STORE, 'format.cjs'), 'utf8')} })(f, f.exports, function () { return b.exports; });
  return { encode: f.exports.encode, decode: f.exports.decode, crc32c: b.exports.crc32c };
})();
const CAUSES = ['ok', 'damaged', 'incompatible', 'newer'];
function u8(x) { return x instanceof Uint8Array ? x : new Uint8Array(x); }
function hex(x) { const u = u8(x); let s = ''; for (let i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s; }
function same(a, b) { return hex(a) === hex(b); }
function info(j) { return store.__storePersist(j); }
function twin(j) { const i = info(j); return u8(fmt.encode(i.shape, i.read(j))); }
function native(n, op) { return globalThis.__xtr[n.constructor.name + '__persist__' + op]; }
function nat(n) { return u8(native(n, 'bytes').call(n)); }
function natLoad(n, bytes) { return CAUSES[native(n, 'load').call(n, u8(bytes))]; }
function twinLoad(j, bytes) {
  const i = info(j), r = fmt.decode(i.shape, u8(bytes).slice().buffer);
  if ('ok' in r) { i.write(j, r.ok); return 'ok'; }
  return r.cause;
}
// Where two byte strings first differ, for a failure message.
function diff(a, b) {
  const x = u8(a), y = u8(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return 'at ' + i + ' of ' + x.length + '/' + y.length + ': ' + hex(x.slice(i, i + 16)) + ' vs ' + hex(y.slice(i, i + 16));
}
function resealed(c) {
  const d = new DataView(c.buffer, c.byteOffset, c.byteLength);
  d.setUint32(4, fmt.crc32c(c.buffer, c.byteOffset + 8, c.byteOffset + c.length), true);
  return c;
}
`;

const skip = (v: string) => (hermes(v) ? false : `Hermes ${v} is not installed`);

/** Runs `body` after the modules and the prelude with the harness for `version`; the lines it printed. */
function lines(version: string, body: string, options: { san?: string; files?: boolean } = {}): string[] {
  const bin = runner(FIXTURE, version, options);
  return runScript(bin, `${linked([FIXTURE])}\n${PRELUDE}\n${body}\ndone();\n`).trimEnd().split('\n');
}

/** The lines that are not "ok …". */
const bad = (out: string[]) => out.filter((l) => !l.startsWith('ok '));

for (const v of VERSIONS) {
  test(`Hermes ${v}: native code writes the twin's bytes for every class, fresh, filled and changed`, { skip: skip(v) }, () => {
    const out = lines(v, `
      ${JSON.stringify(CLASSES)}.forEach(function (c) {
        const j = new J['store-persist'][c](), n = new N['store-persist'][c]();
        function check(what) {
          const t = twin(j), b = nat(n);
          print(same(t, b) ? 'ok' : 'DIFF', c, what, same(t, b) ? t.length : diff(b, t));
        }
        check('fresh');
        j.fill(); n.fill();
        check('filled');
        if (c === 'All') { j.shake(); n.shake(); check('shaken'); }
      });
    `, { files: true });
    assert.deepEqual(bad(out), []);
    assert.equal(out.length, 9);
  });

  test(`Hermes ${v}: each side reads the other's file, and loading replaces only the fields in the file`, { skip: skip(v) }, () => {
    const out = lines(v, `
      ${JSON.stringify(CLASSES)}.forEach(function (c) {
        const M = function (m) { return new m['store-persist'][c](); };
        const j = M(J), n = M(N);
        j.fill(); n.fill();
        const tb = twin(j), nb = nat(n);
        const n2 = M(N), j2 = M(J);
        const a = natLoad(n2, tb), b = twinLoad(j2, nb);
        print(a === 'ok' && same(nat(n2), tb) ? 'ok' : 'BAD', c, 'native reads the twin', a);
        print(b === 'ok' && same(twin(j2), nb) ? 'ok' : 'BAD', c, 'the twin reads native', b);
      });
      // A file with a subset of the fields, one of them converted (i32 to f64): the others keep their values.
      const part = u8(fmt.encode({ coins: info(new J['store-persist'].All()).shape.coins, total: 'i32' }, { coins: [{ id: 5, name: 'five', price: 5, note: undefined, owner: null, active: true, mode: 'bus' }], total: 3 }));
      const j = new J['store-persist'].All(), n = new N['store-persist'].All();
      j.fill(); n.fill();
      const a = twinLoad(j, part), b = natLoad(n, part);
      print(a === 'ok' && b === 'ok' && same(twin(j), nat(n)) ? 'ok' : 'BAD', 'subset', a, b, n.count, n.coinCount);
      // The tables after a load work as tables: new rows, removed rows, versions.
      j.shake(); n.shake();
      print(same(twin(j), nat(n)) && n.coinCount === 2 ? 'ok' : 'BAD', 'after a load', n.coinCount);
      const i = new N['store-persist'].Items(), ij = new J['store-persist'].Items();
      ij.fill();
      natLoad(i, twin(ij));
      print(i.size === 50 && i.nameOf(-100) === 'ítem 0 ☃' && i.nameOf(-93) === 'item 1' ? 'ok' : 'BAD', 'rows', i.size, i.nameOf(-100));
    `, { files: true });
    assert.deepEqual(bad(out), []);
    assert.equal(out.length, 11);
  });

  test(`Hermes ${v}: the reference files load natively and are written back byte for byte`, { skip: skip(v) }, () => {
    const ref = (f: string) => `u8(${JSON.stringify([...readFileSync(join(REFS, f))])})`;
    const out = lines(v, `
      [['Small', ${ref('small.xtrs')}], ['Items', ${ref('table.xtrs')}], ['Hand', ${ref('hand.xtrs')}]].forEach(function (x) {
        const n = new N['store-persist'][x[0]](), c = natLoad(n, x[1]);
        print(c === 'ok' && same(nat(n), x[1]) ? 'ok' : 'BAD', x[0], c, c === 'ok' ? diff(nat(n), x[1]) : '');
      });
      // all.xtrs has another order of variants and literals than All: the same values as the twin reads them.
      const all = ${ref('all.xtrs')};
      const n = new N['store-persist'].All(), j = new J['store-persist'].All();
      const a = natLoad(n, all), b = twinLoad(j, all);
      print(a === 'ok' && b === 'ok' && same(nat(n), twin(j)) ? 'ok' : 'BAD', 'all', a, b, a === 'ok' ? diff(nat(n), twin(j)) : '');
    `, { files: true });
    assert.deepEqual(bad(out), []);
    assert.equal(out.length, 4);
  });

  test(`Hermes ${v}: a save keeps the state of the moment it is called, whatever happens before its write ends`, { skip: skip(v) }, () => {
    process.env.XTR_FILES_DIR = mkdtempSync(join(tmpdir(), 'xtr-persist-'));
    const out = lines(v, `
      const n = new N['store-persist'].All(), j = new J['store-persist'].All();
      n.fill(); j.fill();
      const before = nat(n);
      hold();
      const t = native(n, 'save').call(n, 'all');
      n.shake();
      const after = nat(n);
      release();
      files.wait(t);
      const got = u8(files.read('all'));
      print(t > 0 && same(got, before) && same(before, twin(j)) && !same(after, before) ? 'ok' : 'BAD', 'held', t, diff(got, before));
      // Without holding: the newest save of a name wins.
      native(n, 'save').call(n, 'all');
      const t2 = native(n, 'save').call(n, 'all');
      files.wait(t2);
      print(same(u8(files.read('all')), after) ? 'ok' : 'BAD', 'again');
      print(native(n, 'save').call(n, 'bad/name') === 0 ? 'ok' : 'BAD', 'invalid name');
    `, { files: true });
    assert.deepEqual(bad(out), []);
    assert.equal(out.length, 3);
  });

  test(`Hermes ${v} under ASan: every cut, changed and resealed file gets the twin's cause, and a failed load changes nothing`, { skip: skip(v) }, () => {
    const out = lines(v, `
      function sweep(c, file, apps) {
        const fails = [];
        let count = 0;
        function one(what, bytes) {
          apps.forEach(function (app) {
            const j = new J['store-persist'][app](), n = new N['store-persist'][app]();
            j.fill(); n.fill();
            const before = nat(n);
            const want = twinLoad(j, bytes), got = natLoad(n, bytes);
            count++;
            if (want !== got || (got === 'ok' ? !same(nat(n), twin(j)) : !same(nat(n), before))) fails.push(app + ' ' + what + ': ' + want + ' / ' + got);
          });
        }
        for (let i = 0; i < file.length; i++) one('cut ' + i, file.slice(0, i));
        for (let i = 0; i < file.length; i++) [0x01, 0x80, 0xff].forEach(function (x) { const d = file.slice(); d[i] ^= x; one('byte ' + i + '^' + x, d); });
        for (let i = 8; i < file.length; i++) [0x01, 0x02, 0x10, 0x80, 0xff, 0x7f].forEach(function (x) { const d = file.slice(); d[i] ^= x; one('resealed ' + i + '^' + x, resealed(d)); });
        print(fails.length ? 'BAD' : 'ok', c, count, fails.slice(0, 5).join('; '));
      }
      const s = new J['store-persist'].Small(); s.fill();
      sweep('small', twin(s), ['Small']);
      const h = new J['store-persist'].Hand(); h.fill();
      sweep('hand', twin(h), ['Hand']);
      // The file with every type, 1 500 times one to four random bytes changed and resealed, read as All and as Small.
      const a = new J['store-persist'].All(); a.fill();
      const f = twin(a);
      let seed = 7;
      function rnd(k) { seed = (Math.imul(seed, 1103515245) + 12345) | 0; return ((seed >>> 8) % k + k) % k; }
      const fails = [];
      for (let k = 0; k < 1500; k++) {
        const d = f.slice(), times = 1 + rnd(4);
        for (let q = 0; q < times; q++) d[24 + rnd(d.length - 24)] = rnd(256);
        resealed(d);
        ['All', 'Small'].forEach(function (app) {
          const j = new J['store-persist'][app](), n = new N['store-persist'][app]();
          const want = twinLoad(j, d), got = natLoad(n, d);
          if (want !== got || !same(nat(n), twin(j))) fails.push(k + ' ' + app + ': ' + want + ' / ' + got);
        });
      }
      print(fails.length ? 'BAD' : 'ok', 'random', fails.slice(0, 5).join('; '));
    `, { san: 'address' });
    assert.deepEqual(bad(out), []);
    assert.equal(out.length, 3);
  });

  test(`Hermes ${v}: differential fuzz (fixed seed): random file shapes near the app's, random values, damaged bytes`, { skip: skip(v) }, (t) => {
    const out = lines(v, `${FUZZ}\nfuzz(2026, 4000);`, { files: true });
    t.diagnostic(out.join('\n'));
    assert.deepEqual(bad(out), []);
    // Every cause comes up, so the comparison covers each path.
    const seen = JSON.parse(out[0].split(' ')[3]) as Record<string, number>;
    for (const c of ['ok', 'damaged', 'incompatible', 'newer']) assert.ok((seen[c] ?? 0) > 20, `${c}: ${out[0]}`);
  });
}

test('timings on the Mac: a save on the JavaScript thread and a load of a table of 100 000 rows', { skip: skip(VERSIONS[0]) }, (t) => {
  // With a folder, and each write waited for outside the time: what the JavaScript thread pays is the snapshot and the
  // queueing (without a folder, or with a save still pending, the columns not written are also dropped on it).
  process.env.XTR_FILES_DIR = mkdtempSync(join(tmpdir(), 'xtr-persist-'));
  const out = lines(VERSIONS[0], `
    const n = new N['store-persist'].Items();
    n.many(100000);
    const file = nat(n);
    const save = [], load = [];
    for (let k = 0; k < 7; k++) {
      const a = now();
      const ticket = native(n, 'save').call(n, 'items');
      save.push((now() - a) / 1000);
      if (ticket === 0) print('BAD no ticket');
      files.wait(ticket);
    }
    for (let k = 0; k < 7; k++) {
      const m = new N['store-persist'].Items();
      const a = now();
      const c = natLoad(m, file);
      load.push((now() - a) / 1000);
      if (c !== 'ok' || m.size !== 100000) print('BAD load', c, m.size);
    }
    save.sort(function (x, y) { return x - y; });
    load.sort(function (x, y) { return x - y; });
    print('ok times save', save[3].toFixed(3), 'load', load[3].toFixed(3), 'bytes', file.length);
  `, { files: true });
  assert.deepEqual(bad(out), []);
  t.diagnostic(out.join('\n'));
});

// Random file shapes made from the app's by small changes, random values for them, sometimes damaged bytes made valid
// again: the twin and native code must agree on the cause, and on the state after an ok load.
const FUZZ = String.raw`
function fuzz(start, rounds) {
  let seed = start;
  function rnd(k) { seed = (Math.imul(seed, 1103515245) + 12345) | 0; return ((seed >>> 8) % k + k) % k; }
  function pick(a) { return a[rnd(a.length)]; }
  function clone(s) {
    if (typeof s !== 'object' || s === null) return s;
    if (Array.isArray(s)) return s.map(clone);
    const o = {};
    Object.keys(s).forEach(function (k) { o[k] = clone(s[k]); });
    return o;
  }
  const NAMES = ['a', 'b', 'id', 'kind', 'x', 'n', 'Up', 'Down'];
  const STRS = ['', 'a', 'b', 'é', '€', '\uD800', 'ÿ', 'abc', 'bus', 'walk', 'train', 'p', 'q'];
  const NUMS = [0, -0, 1, -1, 2.5, 5, 10, 11, NaN, Infinity, -Infinity, 5e-324, 1e300, 2147483647, -2147483648, 42];
  const TYPED = ['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array'];
  function prim() { return pick(['i32', 'f64', 'bool', 'string', 'date']); }
  function keyShape() {
    const k = rnd(6);
    if (k === 0) return { oneOf: ['bus', 'walk'] };
    if (k === 1) return { enum: [['Up', 0], ['Down', 1]] };
    return pick(['i32', 'f64', 'bool', 'string']);
  }
  function record(d) {
    const names = [], fields = [];
    const k = 1 + rnd(3);
    for (let i = 0; i < k; i++) { const nm = pick(NAMES); if (names.indexOf(nm) < 0) { names.push(nm); fields.push([nm, shape(d + 1)]); } }
    return { record: fields };
  }
  function shape(d) {
    const k = d > 3 ? rnd(3) : rnd(14);
    switch (k) {
      case 0: case 1: return prim();
      case 2: return { oneOf: rnd(2) ? ['bus', 'train', 'walk'].slice(rnd(2)) : [1, -1, 0.5].slice(rnd(2)) };
      case 3: return { enum: [['Up', 0], ['Down', 1], ['Left', 10]].slice(rnd(2)) };
      case 4: { const s = shape(d + 1); return typeof s === 'object' && 'optional' in s ? s : { optional: s, absent: pick(['undefined', 'null', 'both']) }; }
      case 5: return record(d);
      case 6: return { tuple: [shape(d + 1), shape(d + 1)].slice(rnd(2)) };
      case 7: return { array: shape(d + 1) };
      case 8: return { typed: pick(TYPED) };
      case 9: return { map: keyShape(), to: shape(d + 1) };
      case 10: return { set: keyShape() };
      case 11: return { union: 'kind', variants: [{ record: [['kind', { oneOf: ['p'] }], ['x', shape(d + 1)]] }, { record: [['kind', { oneOf: ['q'] }]] }].slice(rnd(2)) };
      default: return prim();
    }
  }
  // A change somewhere in the shape s (a copy).
  function mutate(s, top) {
    if (typeof s === 'string') {
      const r = rnd(6);
      if (r === 0) return s === 'i32' ? 'f64' : s === 'f64' ? 'i32' : prim();
      if (r === 1) return { optional: s, absent: pick(['undefined', 'null', 'both']) };
      if (r === 2) return shape(2);
      return s;
    }
    if ('optional' in s) return rnd(3) === 0 ? mutate(s.optional, false) : { optional: rnd(2) ? mutate(s.optional, false) : s.optional, absent: rnd(3) ? s.absent : pick(['undefined', 'null', 'both']) };
    if ('oneOf' in s) {
      const v = s.oneOf.slice();
      const r = rnd(4);
      if (r === 0 && v.length > 1) v.splice(rnd(v.length), 1);
      else if (r === 1) { const x = typeof v[0] === 'string' ? pick(STRS) : typeof v[0] === 'number' ? pick([3, 7, 0.25]) : !v[0]; if (v.indexOf(x) < 0) v.push(x); }
      else if (r === 2 && typeof v[0] === 'number') return { enum: v.map(function (x, i) { return [['Up', 'Down', 'Left', 'Right'][i] || 'M' + i, x]; }) };
      return { oneOf: v };
    }
    if ('enum' in s) {
      const m = s.enum.map(function (x) { return x.slice(); });
      const r = rnd(5);
      if (r === 0 && m.length > 1) m.splice(rnd(m.length), 1);
      else if (r === 1) m[rnd(m.length)][1] = pick([0, 1, 5, 10, 11, 42, 2.5]);
      else if (r === 2) m.push([pick(['Back', 'Up', 'Gone']), pick([1, 5, 99])]);
      else if (r === 3) return { oneOf: m.map(function (x) { return x[1]; }).filter(function (x, i, a) { return a.indexOf(x) === i; }) };
      return { enum: m };
    }
    if ('record' in s) {
      const f = s.record.map(function (x) { return [x[0], x[1]]; });
      const r = rnd(5);
      if (r === 0 && f.length > 1) f.splice(rnd(f.length), 1);
      else if (r === 1) f.push([pick(['extra', 'more', 'z']), shape(2)]);
      else if (r === 2) { const i = rnd(f.length); f[i] = [f[i][0], mutate(f[i][1], false)]; }
      else if (r === 3 && f.length > 1) f.reverse();
      return { record: f.filter(function (x, i, a) { return a.findIndex(function (y) { return y[0] === x[0]; }) === i; }) };
    }
    if ('tuple' in s) return rnd(4) === 0 ? { tuple: s.tuple.concat([prim()]) } : { tuple: s.tuple.map(function (x) { return rnd(2) ? mutate(x, false) : x; }) };
    if ('array' in s) return rnd(5) === 0 ? { set: keyShape() } : { array: mutate(s.array, false) };
    if ('typed' in s) return rnd(2) ? { typed: pick(TYPED) } : s;
    if ('map' in s) return { map: rnd(3) ? s.map : mutate(s.map, false), to: rnd(2) ? mutate(s.to, false) : s.to };
    if ('set' in s) return { set: rnd(2) ? mutate(s.set, false) : s.set };
    if ('union' in s) {
      const v = s.variants.map(function (x) { return x; });
      const r = rnd(4);
      if (r === 0 && v.length > 1) v.splice(rnd(v.length), 1);
      else if (r === 1) { const i = rnd(v.length); v[i] = mutate(v[i], false); }
      else if (r === 2) v.reverse();
      return { union: s.union, variants: v };
    }
    if ('table' in s) {
      const row = mutate(s.row, false);
      return { table: row.record.some(function (f) { return f[0] === s.table; }) ? s.table : row.record[0][0], row: row };
    }
    return s;
  }
  function date() { return new Date(pick([0, NaN, 8.64e15, -8.64e15, 1797413400000, -1])); }
  function typed(kind) { const C = globalThis[kind], k = rnd(4), out = new C(k); for (let i = 0; i < k; i++) out[i] = pick(NUMS); return out; }
  function key(s) { return value(s, 3); }
  function value(s, d) {
    if (typeof s === 'string') {
      switch (s) {
        case 'i32': return pick([0, 1, -1, 7, 2147483647, -2147483648]);
        case 'f64': return pick(NUMS);
        case 'bool': return rnd(2) === 0;
        case 'string': return pick(STRS);
        default: return date();
      }
    }
    if ('oneOf' in s) return pick(s.oneOf);
    if ('enum' in s) return rnd(5) === 0 ? pick([2.5, 42, -3]) : pick(s.enum)[1];
    if ('optional' in s) {
      const r = rnd(3);
      if (r === 0) return value(s.optional, d);
      if (s.absent === 'undefined') return undefined;
      if (s.absent === 'null') return null;
      return r === 1 ? undefined : null;
    }
    if ('record' in s) { const o = {}; s.record.forEach(function (f) { o[f[0]] = value(f[1], d + 1); }); return o; }
    if ('tuple' in s) return s.tuple.map(function (x) { return value(x, d + 1); });
    if ('array' in s) { const k = d > 3 ? 0 : rnd(4), a = []; for (let i = 0; i < k; i++) a.push(value(s.array, d + 1)); return a; }
    if ('typed' in s) return typed(s.typed);
    if ('map' in s) { const m = new Map(), k = rnd(4); for (let i = 0; i < k; i++) m.set(key(s.map), value(s.to, d + 1)); return m; }
    if ('set' in s) { const m = new Set(), k = rnd(4); for (let i = 0; i < k; i++) m.add(key(s.set)); return m; }
    if ('union' in s) {
      const v = pick(s.variants), o = {};
      v.record.forEach(function (f) { o[f[0]] = f[0] === s.union ? ('oneOf' in f[1] ? f[1].oneOf[0] : f[1].enum[0][1]) : value(f[1], d + 1); });
      return o;
    }
    if ('table' in s) {
      const rows = [], seen = new Set(), k = rnd(5);
      for (let i = 0; i < k; i++) { const r = value(s.row, d + 1); if (!seen.has(r[s.table])) { seen.add(r[s.table]); rows.push(r); } }
      return rows;
    }
    return undefined;
  }
  const classes = ['All', 'Small', 'Items', 'Hand'];
  const fails = [], seen = {};
  let made = 0;
  for (let k = 0; k < rounds; k++) {
    const c = pick(classes);
    const app = info(new J['store-persist'][c]()).shape;
    // The file's shape: the app's with a few changes, some fields dropped and some added.
    const fshape = {};
    Object.keys(app).forEach(function (name) {
      const r = rnd(10);
      if (r === 0) return;
      fshape[name] = r < 4 ? mutate(clone(app[name]), true) : clone(app[name]);
    });
    if (rnd(4) === 0) fshape[pick(['extra', 'z', 'count'])] = shape(1);
    let file;
    try {
      const state = {};
      Object.keys(fshape).forEach(function (name) { state[name] = value(fshape[name], 1); });
      file = u8(fmt.encode(fshape, state));
    } catch (e) {
      if (e instanceof TypeError || e instanceof RangeError) continue;
      throw e;
    }
    made++;
    if (rnd(4) === 0) {
      const times = 1 + rnd(3);
      for (let q = 0; q < times; q++) file[8 + rnd(file.length - 8)] ^= 1 << rnd(8);
      if (rnd(4)) resealed(file);
    }
    const j = new J['store-persist'][c](), n = new N['store-persist'][c]();
    if (rnd(2)) { j.fill(); n.fill(); }
    const before = nat(n);
    const want = twinLoad(j, file), got = natLoad(n, file);
    seen[want] = (seen[want] || 0) + 1;
    if (want !== got) fails.push(k + ' ' + c + ': ' + want + ' / ' + got + ' ' + hex(file));
    else if (got === 'ok' ? !same(nat(n), twin(j)) : !same(nat(n), before)) fails.push(k + ' ' + c + ' ' + got + ': another state ' + diff(nat(n), twin(j)) + ' ' + hex(file));
  }
  print(fails.length ? 'BAD' : 'ok', 'fuzz', made, JSON.stringify(seen), fails.length, fails.slice(0, 3).join('\n'));
}
`;

const CLASH = `import { Store } from 'xtrjs/store';

export class Clash extends Store {
  #n: i32 = 0;
  persist__save(): i32 {
    return this.#n;
  }
}
`;

test('a store member named like its native save is TSN042, and the message says the name is reserved', () => {
  // Not a fixture: every .ts in tests/fixtures is valid (tests/eslint.test.ts).
  const file = join(mkdtempSync(join(tmpdir(), 'xtr-clash-')), 'clash.xtr.ts');
  writeFileSync(file, CLASH);
  const r = emitRust(loadProgram([file]).program);
  assert.deepEqual(r.diagnostics, []);
  const d = checkFfi(r.exports);
  assert.deepEqual(d.map((x) => [x.code, x.line, x.message]), [['TSN042', 5, '"Clash__persist__save" is reserved for the native save and load of the store Clash: rename its member persist__save']]);
});
