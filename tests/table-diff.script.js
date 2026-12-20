// The random sequences of tests/table-diff.test.ts, run in Hermes over tests/fixtures/table-diff.xtr.ts: each step runs
// in Debug (J, the file's JavaScript with the twin of the tables) and then in Release (N, the native code through the
// real bridge), each with its own copy of xtrjs/store, and the two must give the same results, errors, warnings and
// notices. Prepended by the test: the linked modules (J, N, storeJ, storeN) and `const SEEDS = [...], STEPS = n;`.
// Prints one line per seed: {"seed":…,"ok":true} or the first difference, with its step and operation.
'use strict';

// ---- console: what each build warns, in order ----
// The comparator warning of the core's Rows sort (store/index.cjs), once per copy of the core: Debug-only for the sorts
// inside the store (the twin's; native code never warns), and in both builds for a sort of Rows in JavaScript, which
// runs the core in Release too. Any other warning must be the same in both builds.
const NAN_WARNING = '[xtr] a sort comparator returned NaN: it counts as a tie, and the order is not specified (docs/language.md)';
let sink = null;
const STRAY = []; // warnings outside any step of a build
const NAN = { J: 0, N: 0, outside: [] };
globalThis.console = {
  warn() {
    const m = Array.prototype.map.call(arguments, String).join(' ');
    if (sink === null) return void STRAY.push(m);
    if (m !== NAN_WARNING) return void sink.warns.push(m);
    NAN[sink.name]++;
    if (sink.name === 'N' && sink.jsSort === 0) NAN.outside.push(m);
  },
  log() {},
  info() {},
  error() {},
  debug() {},
};

// ---- seeded generator (mulberry32, as tests/diff.test.ts) ----
function generator(seed) {
  let s = seed | 0;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  const pick = (a) => a[int(a.length)];
  return { next, int, pick, chance: (p) => next() < p };
}

// ---- awkward data ----
const IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 1, 2, 3, 0, -1, -2147483648, 2147483647, 1001, 2002];
const NAMES = ['a', 'b', 'B', '', '__proto__', '\u{1F600}', '\ud800', 'z\udc00', 'é', 'a\u0000b', 'constructor'];
const PRICES = [1, 2, 5, 9, 10, 11, 25, 100, 0, -0, -3, 1.5, NaN, Infinity, -Infinity, 1e300, 9.5];
const TAGS = [undefined, '', '__proto__', 't\u{1F600}'];
const NOTES = [null, '', 'n', '\udbff'];
const KEYS = ['', '__proto__', 'k', 'é', '\u{1F600}', '\ud834', 'constructor', 'toString'];
const COUNTS = [0, -1, -3, 1, 2, 3, 5, 100, 2147483647, -2147483648];
const FRACTIONS = [2.5, -1.5, 0.5, NaN, Infinity, -Infinity, -0, 1e10, 3];

// ---- values as text: every code unit, -0, NaN, undefined against a missing key, frozen or not, Rows or Array ----
const ROWS = [Object.getPrototypeOf(storeJ.__storeRows([])), Object.getPrototypeOf(storeN.__storeRows([]))];
const getProto = Object.getPrototypeOf;
const hasOwn = Object.prototype.hasOwnProperty;
function text(s) {
  let o = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    o += c >= 0x20 && c < 0x7f && c !== 0x22 && c !== 0x5c ? s[i] : '\\u' + (c + 0x10000).toString(16).slice(1);
  }
  return o + '"';
}
function ser(v) {
  if (v === undefined) return 'u';
  if (v === null) return 'null';
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string') return text(v);
  if (typeof v === 'boolean') return String(v);
  if (typeof v !== 'object') return typeof v;
  const f = Object.isFrozen(v) ? '!' : '';
  const p = getProto(v);
  if (Array.isArray(v)) {
    const kind = ROWS.indexOf(p) !== -1 ? 'R' : p === Array.prototype ? 'A' : '?';
    return kind + f + '[' + Array.prototype.map.call(v, ser).join(',') + ']';
  }
  if (p !== Object.prototype) return 'object?';
  return f + '{' + Object.keys(v).map((k) => text(k) + ':' + ser(v[k])).join(',') + '}';
}
function errorText(e) {
  if (e instanceof Error) return 'throws ' + (e.constructor && e.constructor.name) + ' ' + e.name + ': ' + e.message;
  return 'throws ' + ser(e);
}
// JSON with every string escaped (lone surrogates too) and -0 kept.
function json(v) {
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : Number.isFinite(v) ? String(v) : 'null';
  if (typeof v === 'string') return text(v);
  if (v === null || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return '[' + v.map(json).join(',') + ']';
  return '{' + Object.keys(v).filter((k) => v[k] !== undefined).map((k) => text(k) + ':' + json(v[k])).join(',') + '}';
}

// The documented comparison of results (docs/store.md, "The comparison"), written again here: the oracle of notices.
function same(a, b, depth) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (depth > 64 || getProto(a) !== getProto(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i], depth + 1)) return false;
    return true;
  }
  const p = getProto(a);
  if (p !== Object.prototype && p !== null) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!hasOwn.call(b, k) || !same(a[k], b[k], depth + 1)) return false;
  return true;
}

// The rows (frozen plain objects) and lists of rows in a value, by path.
function parts(v, path, out) {
  if (v === null || typeof v !== 'object') return out;
  if (Array.isArray(v)) {
    if (ROWS.indexOf(getProto(v)) !== -1) out.lists.push([path, v]);
    for (let i = 0; i < v.length; i++) parts(v[i], path + '.' + i, out);
  } else if (getProto(v) === Object.prototype) {
    if (Object.isFrozen(v)) out.rows.push([path, v]);
    for (const k of Object.keys(v)) parts(v[k], path + '/' + k, out);
  }
  return out;
}
const partsOf = (v) => parts(v, '', { rows: [], lists: [] });
const keyOf = (r) => (hasOwn.call(r, 'id') ? 'i' + ser(r.id) : 'k' + ser(r.key));

// ---- the generator of operations: plain data, the same for both builds ----
function rowData(g) {
  const r = { id: g.pick(IDS), name: g.pick(NAMES), price: g.pick(PRICES), tag: g.pick(TAGS), note: g.pick(NOTES) };
  return r;
}
function loadText(g) {
  const n = g.int(17);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const r = rowData(g);
    // JSON has no NaN nor infinities (they become null, which does not fit): mostly finite prices.
    if (!Number.isFinite(r.price) && g.chance(0.9)) r.price = g.int(30);
    rows.push(json(r));
  }
  // Text that does not fit the type: a fractional id, -0 as an id, a missing name, an extra "__proto__" key.
  if (g.chance(0.08)) rows.push(g.pick(['{"id":1.5,"name":"x","price":1,"note":null}', '{"id":-0,"name":"x","price":1,"note":null}', '{"id":3,"price":1,"note":null}', '{"id":4,"name":"p","price":2,"note":null,"__proto__":{"x":1}}', '{"id":5,"name":"q","price":"1","note":null}']));
  if (g.chance(0.03)) return '[' + rows.join(',');
  return '[' + rows.join(',') + ']';
}
const SELECTORS = ['top', 'all', 'some', 'coin', 'size', 'pair', 'ranked', 'cheap', 'byName', 'tens', 'odd', 'window', 'total', 'names', 'tags', 'labels', 'label', 'pickLabels', 'obj', 'jsFilter', 'jsSort', 'jsSlice', 'topSlice', 'twice', 'cheapOnly', 'plain', 'firstName', 'other', 'writes', 'sortedAll', 'cheapest', 'has', 'counted', 'cheapRows', 'priceId', 'priceIdAll', 'three', 'allPriceId'];
function selectorData(g) {
  return { s: g.pick(SELECTORS), n: g.pick(COUNTS), m: g.pick(COUNTS), id: g.pick(IDS), id2: g.pick(IDS), ids: [g.pick(IDS), g.pick(IDS), g.pick(IDS)], ids2: [g.pick(IDS)], key: g.pick(KEYS), keys: [g.pick(KEYS), g.pick(KEYS)], f: g.pick(FRACTIONS) };
}
function operation(g, step) {
  // Both stores start with rows.
  if (step < 2) {
    const rows = [];
    for (let i = 1; i <= 12; i++) rows.push(json({ id: i, name: g.pick(NAMES), price: g.int(30), tag: g.pick(TAGS), note: g.pick(NOTES) }));
    return { t: 'load', k: step, json: '[' + rows.join(',') + ']' };
  }
  const k = g.chance(0.8) ? 0 : 1;
  const r = g.next();
  const id = g.pick(IDS);
  if (r < 0.05) return { t: 'load', k, json: loadText(g) };
  if (r < 0.14) { const d = rowData(g); return { t: 'add', k, id: d.id, name: d.name, price: d.price, tag: d.tag, note: d.note === undefined ? null : d.note }; }
  if (r < 0.22) return { t: 'setPrice', k, id, price: g.pick(PRICES) };
  if (r < 0.25) return { t: 'rename', k, id, name: g.pick(NAMES) };
  if (r < 0.27) return { t: 'retag', k, id, tag: g.pick(TAGS.slice(1)), note: g.pick(NOTES) };
  if (r < 0.28) return { t: 'untag', k, id };
  if (r < 0.30) return { t: 'same', k, id };
  if (r < 0.32) return { t: 'bump', k, id };
  if (r < 0.37) return { t: 'remove', k, id };
  if (r < 0.375) return { t: 'clear', k };
  if (r < 0.40) return { t: 'toggleCheap', k };
  if (r < 0.41) return { t: 'count', k };
  if (r < 0.42) return { t: 'halveAll', k };
  if (r < 0.425) return { t: 'dropCheap', k };
  if (r < 0.45) return { t: 'failAfter', k, id, price: g.pick(PRICES) };
  if (r < 0.46) return { t: 'failBefore', k, id };
  if (r < 0.48) return { t: 'nested', k, id, price: g.pick(PRICES) };
  if (r < 0.50) return { t: 'churn', k, base: g.pick([100, 200, 3]), n: 1 + g.int(40) };
  if (r < 0.505) return { t: 'shuffle', k, id };
  if (r < 0.54) return { t: 'hold', k, op: g.pick([0, 0, 1, 1, 3, 3, 2, 4]), id };
  if (r < 0.56) return { t: 'holdRows', k, op: g.pick([0, 0, 1, 1, 2]), id };
  if (r < 0.57) return { t: 'reverse', k };
  if (r < 0.60) return { t: 'setLabel', k, key: g.pick(KEYS), n: g.pick(COUNTS), text: g.pick(TAGS) };
  if (r < 0.61) return { t: 'relabel', k, key: g.pick(KEYS), n: g.pick(COUNTS) };
  if (r < 0.62) return { t: 'unlabel', k, key: g.pick(KEYS) };
  if (r < 0.63) return { t: 'moveAll', k, by: g.pick(PRICES) };
  if (r < 0.64) return { t: 'twoActions', k, id, price: g.pick(PRICES), name: g.pick(NAMES) };
  if (r < 0.75) return { t: 'read', k, sel: selectorData(g) };
  if (r < 0.88) return { t: 'subscribe', k, sel: selectorData(g), soft: g.chance(0.3), listener: g.chance(0.03) ? 6 : g.pick([0, 0, 0, 1, 2, 3, 4, 5, 7]), target: g.int(8) };
  if (r < 0.94) return { t: 'unsubscribe', which: g.int(16) };
  return { t: 'check' };
}

// ---- one build ----
function world(name, mod, S) {
  return { name, mod, S, desks: [new mod.Desk(), new mod.Desk()], subs: [], nextSub: 0, notes: [], warns: [], held: [], seen: new WeakMap(), budget: 0, jsSort: 0, failure: null };
}

// The selector of `d` in build `w`. `direct`: its lists come straight from a member (the bridge may reuse them).
function selector(w, d) {
  const other = (x) => w.desks[w.desks[0] === x ? 1 : 0];
  switch (d.s) {
    case 'top': return (x) => x.top(d.n);
    case 'all': return (x) => x.all();
    case 'some': return (x) => x.some(d.ids);
    case 'coin': return (x) => x.coin(d.id);
    case 'size': return (x) => x.size;
    case 'pair': return (x) => [x.top(3), x.size];
    case 'ranked': return (x) => x.ranked(d.n);
    case 'cheap': return (x) => x.cheap();
    case 'byName': return (x) => x.byName(d.n);
    case 'tens': return (x) => x.tens(d.n);
    case 'odd': return (x) => x.odd(d.n);
    case 'window': return (x) => x.window(d.n, d.m);
    case 'total': return (x) => x.total();
    case 'names': return (x) => x.names();
    case 'tags': return (x) => x.tags();
    case 'labels': return (x) => x.labels();
    case 'label': return (x) => x.label(d.key);
    case 'pickLabels': return (x) => x.pickLabels(d.keys);
    case 'obj': return (x) => ({ a: x.coin(d.id), b: x.coin(d.id2), c: x.counted });
    case 'jsFilter': return (x) => x.all().filter((r) => r.price > 1);
    case 'jsSort': return (x) => {
      const all = x.all();
      w.jsSort++;
      try { return all.sort((a, b) => a.price - b.price); } finally { w.jsSort--; }
    };
    case 'jsSlice': return (x) => x.all().slice(0, d.f);
    case 'topSlice': return (x) => x.top(10).slice(-2);
    case 'twice': return (x) => [x.some(d.ids), x.some(d.ids2)];
    case 'cheapOnly': return (x) => x.cheapOnly;
    case 'plain': return (x) => x.plain(d.id);
    case 'firstName': return (x) => w.mod.firstName(x);
    case 'other': return (x) => other(x).size;
    case 'writes': return (x) => x.setPrice(1, 1);
    case 'sortedAll': return (x) => x.sortedAll();
    case 'cheapest': return (x) => x.cheapest();
    case 'has': return (x) => x.has(d.id);
    case 'counted': return (x) => x.counted;
    case 'cheapRows': return (x) => x.all().filter((r) => r.price < 10).map((r) => r.id);
    case 'priceId': return (x) => x.priceId(d.n);
    case 'priceIdAll': return (x) => x.priceIdAll();
    case 'three': return (x) => x.three(d.n);
    case 'allPriceId': return (x) => x.allPriceId();
  }
  throw new Error('no selector ' + d.s);
}

function fail(w, what, detail) {
  if (w.failure === null) w.failure = { build: w.name, what, detail };
}

// Every object a build has shown keeps the content it had then.
function look(w, v) {
  const p = partsOf(v);
  for (const [path, r] of p.rows) {
    const s = ser(r);
    const before = w.seen.get(r);
    if (before === undefined) w.seen.set(r, s);
    else if (before !== s) fail(w, 'a row object shows other content', path + ' ' + before + ' -> ' + s);
  }
  for (const [path, a] of p.lists) {
    const s = ser(a);
    const before = w.seen.get(a);
    if (before === undefined) w.seen.set(a, s);
    else if (before !== s) fail(w, 'a list shows other content', path + ' ' + before + ' -> ' + s);
  }
}

function subscribeIn(w, op) {
  const desk = w.desks[op.k];
  const sel = selector(w, op.sel);
  const sub = { id: w.nextSub++, name: op.sel.s, k: op.k, sel, soft: op.soft, listener: op.listener, target: op.target, active: true, values: [], last: undefined, failed: false, own: 150, stop: null, reader: null };
  const record = (t) => w.notes.push(sub.id + ' ' + t);
  const behave = () => {
    switch (sub.listener) {
      case 1: if (w.budget-- > 0) desk.count(); break;
      case 2: stopSub(w, sub); break;
      case 3: { const t = w.subs[sub.target % Math.max(1, w.subs.length)]; if (t) stopSub(w, t); break; }
      case 4: w.desks[1 - sub.k].setPrice(1, w.notes.length); break;
      case 5: throw new Error('listener ' + sub.id);
      case 6: if (sub.own-- > 0) desk.count(); break;
      case 7: if (w.budget-- > 0) desk.bump(2); break;
    }
  };
  if (!sub.soft) {
    sub.stop = w.S.subscribe(desk, sel, (v, p) => {
      look(w, v);
      look(w, p);
      if (sub.lastFresh) {
        // The first notice: its `previous` is what subscribe remembered, equal to a run of the selector then.
        if (!same(p, sub.last, 0)) fail(w, 'the first previous value is not the subscribed one', 'sub ' + sub.id + ' ' + ser(p) + ' vs ' + ser(sub.last));
        sub.lastFresh = false;
        sub.values.push(p);
      } else if (!Object.is(p, sub.last)) fail(w, 'the previous value is not the last one notified', 'sub ' + sub.id + ' ' + sub.name + ' previous ' + ser(p) + ', last notified ' + ser(sub.last));
      if (same(v, p, 0)) fail(w, 'a notice without a change', 'sub ' + sub.id + ' ' + ser(v));
      sub.values.push(v);
      sub.last = v;
      sub.base = v;
      record(ser(p) + ' -> ' + ser(v));
      behave();
    });
    // The value subscribe remembered: the first notice's `previous` (checked there).
    sub.last = w.S.__observe(desk, sel).get();
    sub.lastFresh = true;
    sub.base = sub.last;
  } else {
    // As useStore: a reader of rows, a soft listener that reads get().
    sub.reader = w.S.__rowReader();
    let o;
    try {
      o = w.S.__observe(desk, sel, undefined, sub.reader);
      sub.last = o.get();
    } catch (e) {
      w.S.__closeReader(sub.reader);
      throw e;
    }
    look(w, sub.last);
    sub.values.push(sub.last);
    sub.base = sub.last;
    const un = o.listen(() => {
      let v, t;
      try { v = o.get(); t = ser(v); } catch (e) { t = errorText(e); v = undefined; }
      if (t.startsWith('throws ')) sub.failed = true;
      else {
        look(w, v);
        if (!sub.failed && same(v, sub.last, 0)) fail(w, 'a notice without a change', 'sub ' + sub.id + ' ' + t);
        sub.failed = false;
        sub.base = v;
        sub.values.push(v);
        sub.last = v;
      }
      record(t);
      behave();
    });
    sub.stop = () => { un(); w.S.__closeReader(sub.reader); };
  }
  w.subs.push(sub);
  return 'sub ' + sub.id;
}

function stopSub(w, sub) {
  if (!sub.active) return;
  sub.active = false;
  sub.stop();
}

function check(w) {
  for (const h of w.held) {
    const s = ser(h[1]);
    if (s !== h[2]) fail(w, 'a value held by JavaScript changed', h[0] + ' ' + h[2] + ' -> ' + s);
  }
  return 'held ' + w.held.length;
}

function run(w, op) {
  const d = op.k === undefined ? null : w.desks[op.k];
  switch (op.t) {
    case 'load': return d.load(op.json);
    case 'add': return d.add(op.id, op.name, op.price, op.tag, op.note);
    case 'setPrice': return d.setPrice(op.id, op.price);
    case 'rename': return d.rename(op.id, op.name);
    case 'retag': return d.retag(op.id, op.tag, op.note);
    case 'untag': return d.untag(op.id);
    case 'same': return d.same(op.id);
    case 'bump': return d.bump(op.id);
    case 'remove': return d.remove(op.id);
    case 'clear': return d.clear();
    case 'toggleCheap': return d.toggleCheap();
    case 'count': return d.count();
    case 'halveAll': return d.halveAll();
    case 'dropCheap': return d.dropCheap();
    case 'failAfter': return d.failAfter(op.id, op.price);
    case 'failBefore': return d.failBefore(op.id);
    case 'nested': return d.nested(op.id, op.price);
    case 'churn': return d.churn(op.base, op.n);
    case 'shuffle': return d.shuffle(op.id);
    case 'hold': return d.hold(op.op, op.id);
    case 'holdRows': { const v = d.holdRows(op.op, op.id); w.held.push(['holdRows', v, ser(v)]); look(w, v); return v; }
    case 'reverse': return d.reverse();
    case 'setLabel': return d.setLabel(op.key, op.n, op.text);
    case 'relabel': return d.relabel(op.key, op.n);
    case 'unlabel': return d.unlabel(op.key);
    case 'moveAll': return w.mod.moveAll(d, op.by);
    case 'twoActions': return [d.setPrice(op.id, op.price), d.rename(op.id, op.name)];
    case 'read': {
      const v = selector(w, op.sel)(d);
      look(w, v);
      if (w.held.length < 40) w.held.push([op.sel.s, v, ser(v)]);
      return v;
    }
    case 'subscribe': return subscribeIn(w, op);
    case 'unsubscribe': {
      const live = w.subs.filter((s) => s.active);
      if (live.length === 0) return 'none';
      const s = live[op.which % live.length];
      stopSub(w, s);
      return 'stopped ' + s.id;
    }
    case 'check': return check(w);
  }
  throw new Error('no operation ' + op.t);
}

// One step in one build: what it returned or threw, the notices and the warnings, as text.
function stepIn(w, op) {
  w.notes = [];
  w.warns = [];
  w.budget = 2;
  sink = w;
  let out;
  try {
    out = ser(run(w, op));
  } catch (e) {
    out = errorText(e);
  } finally {
    sink = null;
  }
  return out + ' | notices ' + w.notes.join('; ') + ' | warnings ' + w.warns.join('; ');
}

// The comparator warning: Debug may give it at most once per process; Release never from native code, and from the core
// (a sort of Rows in JavaScript) at most once per process, like Debug.
function nanRule() {
  if (NAN.J > 1) return 'Debug warned ' + NAN.J + ' times about a NaN comparator';
  if (NAN.N > 1) return 'Release warned ' + NAN.N + ' times about a NaN comparator';
  if (NAN.outside.length !== 0) return 'Release warned about a NaN comparator outside a sort of Rows in JavaScript';
  if (STRAY.length !== 0) return 'warnings outside any step: ' + STRAY.join('; ');
  return null;
}

// After the outermost action: every live subscription's last value equals its selector run now, without a
// subscription, by the documented comparison (a change without a notice is a bug).
// Its reruns warn into the build's console like a step (`sink`): what they warn is compared too.
function oracle(w, out) {
  // The 100-rounds error stops a notice before the last change reached anyone (docs/store.md): those subscriptions
  // start again from what their selector gives now. An action's own error hides the error: a subscription notified 100
  // times in the step shows it too.
  const times = {};
  for (const x of w.notes) times[x.split(' ')[0]] = (times[x.split(' ')[0]] || 0) + 1;
  const rounds = out.indexOf('subscribers keep changing the store (100 rounds)') !== -1 || Object.keys(times).some((k) => times[k] >= 100);
  w.warns = [];
  sink = w;
  try {
    for (const s of w.subs) {
      if (!s.active) continue;
      let fresh;
      try {
        fresh = w.S.__observe(w.desks[s.k], s.sel).get();
      } catch (e) {
        continue;
      }
      if (rounds) {
        s.base = fresh;
        continue;
      }
      against(w, s, fresh);
    }
  } finally {
    sink = null;
  }
  return w.warns.join('; ');
}

// The oracle for one subscription whose selector works now.
function against(w, s, fresh) {
  if (s.soft && s.failed) fail(w, 'a soft subscription saw an error, but its selector works now and nobody told it', 'sub ' + s.id);
  else if (!same(s.base, fresh, 0)) fail(w, 'a change without a notice', 'sub ' + s.id + ' ' + ser(s.base) + ' vs now ' + ser(fresh));
}

// Release only: within a subscription, a row that did not change since its previous value is the same object, and so is
// an unchanged list taken straight from a member. Whether a row changed is read from Debug, whose table keeps a row's
// object until a set or a patch replaces it (the same moments that give a row a new version natively).
const DIRECT = { top: 1, all: 1, some: 1, coin: 1, pair: 1, ranked: 1, cheap: 1, byName: 1, tens: 1, odd: 1, window: 1, labels: 1, label: 1, pickLabels: 1, obj: 1, sortedAll: 1, twice: 1, priceId: 1, priceIdAll: 1, three: 1, allPriceId: 1 };
const STATS = { rows: 0, lists: 0, notices: 0, steps: 0, sizes: 0, ops: {} };
function reuse(j, n, sel, from) {
  for (let i = Math.max(1, from); i < n.values.length; i++) {
    const pj = partsOf(j.values[i - 1]), cj = partsOf(j.values[i]);
    const pn = partsOf(n.values[i - 1]), cn = partsOf(n.values[i]);
    // Rows by key (the order of a NaN sort may differ between the builds).
    const byKey = (ps) => new Map(ps.rows.map(([, r]) => [keyOf(r), r]));
    const [bj, bn, nn] = [byKey(pj), byKey(pn), byKey(cn)];
    for (const [, r] of cj.rows) {
      const key = keyOf(r), was = bj.get(key), wasN = bn.get(key), isN = nn.get(key);
      if (was === undefined || wasN === undefined || isN === undefined) continue;
      STATS.rows++;
      if (was === r && wasN !== isN) return 'an unchanged row is a new object: ' + ser(isN);
      if (was !== r && wasN === isN) return 'a row set or patched since is the same object: ' + ser(isN);
    }
    if (DIRECT[sel] !== 1) continue;
    const lists = new Map();
    pj.lists.forEach(([path, a], x) => lists.set(path, [a, pn.lists[x][1]]));
    for (let x = 0; x < cj.lists.length; x++) {
      const [path, a] = cj.lists[x];
      const b = lists.get(path);
      if (b === undefined) continue;
      STATS.lists++;
      const unchanged = b[0].length === a.length && a.every((r, y) => r === b[0][y]);
      if (unchanged && b[1] !== cn.lists[x][1]) return 'an unchanged list is a new array at ' + path;
      if (!unchanged && b[1] === cn.lists[x][1]) return 'a changed list is the same array at ' + path;
    }
  }
  return null;
}

function sequence(seed) {
  const j = world('J', J['table-diff'], storeJ);
  const n = world('N', N['table-diff'], storeN);
  let r;
  try {
    r = steps(seed, j, n);
  } finally {
    // Every subscription stops: the bridge keeps no rows.
    for (const w of [j, n]) {
      sink = w;
      try { for (const s of w.subs) stopSub(w, s); } finally { sink = null; }
    }
  }
  const kept = globalThis.__xtr.__rows.count();
  if (r.ok && kept !== 0) return { seed, step: STEPS, what: 'rows kept after every subscription stopped', detail: String(kept) };
  return r;
}

function steps(seed, j, n) {
  const g = generator(seed);
  if (N['table-diff'].__xtrN !== true) return { seed, what: 'the native build is not in use' };
  let checked = 0;
  for (let step = 0; step <= STEPS; step++) {
    const op = step === STEPS ? { t: 'check' } : operation(g, step);
    const a = stepIn(j, op);
    const b = stepIn(n, op);
    const at = { seed, step, op: ser(op) };
    if (a !== b) return Object.assign(at, { what: 'Debug and Release differ', j: a, n: b });
    const oj = oracle(j, a), on = oracle(n, b);
    if (oj !== on) return Object.assign(at, { what: 'Debug and Release warn differently when the selectors run again', j: oj, n: on });
    for (const w of [j, n]) if (w.failure !== null) return Object.assign(at, w.failure, { out: a });
    const nan = nanRule();
    if (nan !== null) return Object.assign(at, { what: nan });
    for (let x = 0; x < j.subs.length; x++) {
      const why = reuse(j.subs[x], n.subs[x], j.subs[x].name, j.subs[x].checked || 0);
      j.subs[x].checked = n.subs[x].values.length;
      if (why !== null) return Object.assign(at, { build: 'N', what: why, detail: 'sub ' + x + ' ' + j.subs[x].name + (j.subs[x].soft ? ' (soft)' : '') });
    }
    checked++;
    STATS.steps++;
    const kind = op.t === 'read' || op.t === 'subscribe' ? op.t + ':' + op.sel.s : op.t;
    const o = STATS.ops[kind] || (STATS.ops[kind] = [0, 0]);
    o[a.startsWith('throws ') ? 1 : 0]++;
    STATS.sizes += j.desks[0].size;
    STATS.notices += n.notes.length;
  }
  return { seed, ok: true, steps: checked, subs: j.subs.length };
}

const started = now();
for (const seed of SEEDS) {
  let r;
  try {
    r = sequence(seed);
  } catch (e) {
    r = { seed, what: 'the harness threw', detail: errorText(e) + ' ' + (e && e.stack) };
  }
  print(JSON.stringify(r));
}
const last = nanRule();
if (last !== null) print(JSON.stringify({ seed: SEEDS[SEEDS.length - 1], step: STEPS, what: last }));
STATS.nanWarnings = [NAN.J, NAN.N];
print(JSON.stringify({ ms: (now() - started) / 1000, stats: STATS }));
done();
