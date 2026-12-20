// `xtrjs/store`: the JavaScript core of reactive stores, the same file in Debug and in Release (ESM `import` and `require`).
// The compiler (or the Babel plugin) wraps each store member with what it reads and writes, as bit masks of fields; a wrapped
// member raises the store's depth, runs the original and, when the outermost action returns (or throws), notifies once.
// Plain ES2015 without classes: it runs in Hermes without Babel.
'use strict';

const STATE = Symbol('xtr.store');
const ALL = 0x7fffffff; // every field: 31 bits
const ROUNDS = 100;
const OTHER = '[xtr] the selector reads another store: subscribe to each store separately';
const hasOwn = Object.prototype.hasOwnProperty;
const FAILED = {}; // a soft listener's selector threw (observe)

// The selector running now: the state of its store and the fields it has read. Members do not write marks meanwhile.
let readState = null;
let readMask = 0;
let lastReads = 0; // the fields the last select() read
// A wrapped call from the selector is running: the calls it makes pass straight through, unchecked. Only the outermost
// one is checked and recorded, because that is all that native code (Release) lets JavaScript see: a member that calls
// another runs it inside Rust. Its own meta already includes what the members it calls do.
let inCall = false;

// State: version, one more per outermost action that wrote; at[bit], the version of the field's last change, given lazily
// (see flush); pending, fields written by the running action; dirty, fields written since the last flush.
/** Base class of every store. Its state lives under a non-enumerable Symbol: Object.keys(store) stays []. */
function Store() {
  Object.defineProperty(this, STATE, {
    value: { version: 0, at: new Array(31).fill(0), depth: 0, pending: 0, dirty: 0, seen: 0, notifying: false, subs: [] },
  });
}

function stateOf(store, who) {
  const st = store == null ? undefined : store[STATE];
  if (st === undefined) throw new TypeError(`[xtr] ${who}: the first argument is not a Store`);
  return st;
}

// The outermost action ended: a new version, and notify unless a notice is already running (a subscriber called an
// action: its changes make another round of that notice). The fields get their version later, in flush: the hot path
// (no subscribers) only joins two masks.
function settle(st, store) {
  const p = st.pending;
  if (p === 0) return;
  st.pending = 0;
  st.dirty |= p;
  st.version++;
  if (!st.notifying && st.subs.length !== 0) notify(st, store);
}

// Gives the fields changed since the last flush the current version. Called before reading `at` or recording a version
// next to a selector's result, so a field never looks newer than a result computed after its change.
function flush(st) {
  let p = st.dirty;
  if (p === 0) return;
  st.dirty = 0;
  const v = st.version, at = st.at;
  while (p !== 0) {
    const low = p & -p;
    at[31 - Math.clz32(low)] = v;
    p ^= low;
  }
}

// One round per batch of changes. Every subscriber is notified even if one throws; then the first error comes out.
function notify(st, store) {
  st.notifying = true;
  let rounds = 0, failed = false, error;
  try {
    while (st.seen !== st.version) {
      if (++rounds > ROUNDS) {
        st.seen = st.version;
        throw new Error(`[xtr] ${store.constructor.name}: subscribers keep changing the store (${ROUNDS} rounds)`);
      }
      st.seen = st.version;
      const subs = st.subs; // replaced, never modified: (un)subscribing during the round does not move it
      for (let i = 0; i < subs.length; i++) {
        const s = subs[i];
        if (!s.active) continue;
        try {
          s.run();
        } catch (e) {
          if (!failed) { failed = true; error = e; }
        }
      }
    }
  } finally {
    st.notifying = false;
  }
  if (failed) throw error;
}

/**
 * A row read from a table and returned where the member declares the plain record: natively the bridge builds a new,
 * writable object, so here too the result is a copy of the frozen row (its fields in order). Anything else as it is.
 */
function plainCopy(r) {
  if (r === null || typeof r !== 'object' || getProto(r) !== Object.prototype || !Object.isFrozen(r)) return r;
  const o = {}, ks = Object.keys(r);
  for (let i = 0; i < ks.length; i++) {
    const k = ks[i];
    if (k === '__proto__') Object.defineProperty(o, k, { value: r[k], writable: true, enumerable: true, configurable: true });
    else o[k] = r[k];
  }
  return o;
}

function member(fn, reads, writes, sure, label, copy) {
  // A single `fn.apply(this, arguments)`: with two of them Hermes builds the arguments object and the call costs twice as much.
  const wrapped = function () {
    let st = this == null ? undefined : this[STATE]; // not a store (undefined): the original gives its own TypeError
    let outer = false;
    if (st !== undefined) {
      if (readState !== null) {
        if (!inCall) {
          if (st !== readState) throw new Error(OTHER);
          if (sure === 1) throw new Error(`[xtr] ${label} changes the store: a selector only reads`);
          readMask |= reads;
          inCall = outer = true;
        }
        st = undefined; // a selector neither writes marks nor notifies
      } else {
        st.depth++;
      }
    }
    let ok = false;
    try {
      const r = fn.apply(this, arguments);
      ok = true;
      return copy === 1 ? plainCopy(r) : r;
    } finally {
      if (outer) inCall = false;
      if (st !== undefined) {
        st.pending |= writes;
        if (--st.depth === 0) {
          if (ok) settle(st, this);
          else try { settle(st, this); } catch (e) { /* the action's own error wins */ }
        }
      }
    }
  };
  Object.defineProperty(wrapped, 'name', { value: fn.name, configurable: true });
  Object.defineProperty(wrapped, 'length', { value: fn.length, configurable: true });
  return wrapped;
}

/**
 * @internal Wraps the members of `cls.prototype` in place. meta: 'm:name' | 'get:name' | 'set:name' → [reads, writes,
 * sure, copy?]: copy is 1 when the member returns a row of a table as the plain record (the result is a copy).
 * `persist`: what the compiler says `persist` saves of the class (see __storePersist), kept as it is until it is asked.
 */
function __storeClass(cls, meta, persist) {
  if (persist !== undefined) Object.defineProperty(cls, PERSIST, { value: { raw: persist, info: null }, configurable: true });
  const proto = cls.prototype;
  const keys = Object.keys(meta);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i], colon = key.indexOf(':');
    const kind = key.slice(0, colon), name = key.slice(colon + 1);
    const slot = kind === 'm' ? 'value' : kind;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if ((slot !== 'value' && slot !== 'get' && slot !== 'set') || d === undefined || typeof d[slot] !== 'function') {
      throw new Error(`[xtr] ${cls.name}: no member '${key}' to wrap`);
    }
    const m = meta[key];
    d[slot] = member(d[slot], m[0], m[1], m[2], `${cls.name}.${name}`, m[3]);
    Object.defineProperty(proto, name, d);
  }
  return cls;
}

/**
 * @internal A function that receives stores, at the positions `stores`: one action that reads and writes every field.
 * `sure[i]` is 1 if it surely changes the store at `stores[i]`: then a selector that calls it throws before it runs.
 * `copy` is 1 when it returns a row of a table as the plain record (the result is a copy, as in member()).
 */
function __storeFunction(fn, stores, sure, copy) {
  const n = stores.length;
  const wrapped = function () {
    // 0: an action; 1: the outermost call of a selector (checked, it reads everything); 2: a call inside that one.
    const mode = readState === null ? 0 : inCall ? 2 : 1;
    if (mode === 1) {
      let reads = false;
      for (let i = 0; i < n; i++) {
        const s = arguments[stores[i]], st = s == null ? undefined : s[STATE];
        if (st === undefined) continue;
        if (st !== readState) throw new Error(OTHER);
        reads = true;
      }
      for (let i = 0; sure !== undefined && i < n; i++) {
        const s = arguments[stores[i]];
        if (sure[i] === 1 && s != null && s[STATE] !== undefined) throw new Error(`[xtr] ${fn.name} changes the store: a selector only reads`);
      }
      if (reads) readMask = ALL;
      inCall = true;
    } else if (mode === 0) {
      for (let i = 0; i < n; i++) {
        const s = arguments[stores[i]], st = s == null ? undefined : s[STATE];
        if (st !== undefined) st.depth++;
      }
    }
    let ok = false;
    try {
      const r = fn.apply(this, arguments); // a single call site, as in member()
      ok = true;
      return copy === 1 ? plainCopy(r) : r;
    } finally {
      if (mode === 1) inCall = false;
      let failed = false, error;
      for (let i = 0; mode === 0 && i < n; i++) {
        const s = arguments[stores[i]], st = s == null ? undefined : s[STATE];
        if (st === undefined) continue;
        st.pending |= ALL;
        if (--st.depth === 0) {
          try { settle(st, s); } catch (e) { if (!failed) { failed = true; error = e; } }
        }
      }
      if (ok && failed) throw error; // the function's own error wins
    }
  };
  Object.defineProperty(wrapped, 'name', { value: fn.name, configurable: true });
  Object.defineProperty(wrapped, 'length', { value: fn.length, configurable: true });
  return wrapped;
}

// ---- What `persist` saves of a store ----
// The compiler gives each store class its shape: `[fields, mask, defs?]` (StorePersistMeta in index.d.cts), and, in the
// class body, a static method under IO that reads its saved fields in declaration order (`#private` ones too) or, given an
// array, sets all of them. Only the JavaScript class has it: the class of Release that runs natively does not.

const PERSIST = Symbol('xtr.persist');
const IO = Symbol.for('xtr.io');
// On the native class of Release (src/transform.ts, nativeClass): [save, load], its registry functions (persist-emit.ts).
const NATIVE = Symbol.for('xtr.native');

/**
 * @internal How the class of `store` is saved, or undefined if it is not a store class the compiler made (a subclass in
 * the app inherits its parent's): `{ name, shape, sources, mask, read?, write? }`, one frozen object per class, made the
 * first time it is asked for.
 */
function __storePersist(store) {
  if (store === null || typeof store !== 'object') return undefined;
  for (let p = getProto(store); p !== null; p = getProto(p)) {
    const c = hasOwn.call(p, 'constructor') ? p.constructor : undefined;
    if (typeof c !== 'function' || !hasOwn.call(c, PERSIST)) continue;
    const d = c[PERSIST];
    if (d.info === null) d.info = persistInfo(c, d.raw);
    return d.info;
  }
  return undefined;
}

// Sets o[k] as an own property, also for "__proto__".
function put(o, k, v) {
  if (k === '__proto__') Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  else o[k] = v;
}

// The shapes of `raw`, with each {$: k} replaced by the shape defs[k] (one object for every use), frozen.
function persistInfo(cls, raw) {
  const defs = [];
  const fix = (x) => {
    if (x === null || typeof x !== 'object') return x;
    if (!isArray(x) && hasOwn.call(x, '$')) return defs[x.$];
    const o = isArray(x) ? [] : {};
    const ks = Object.keys(x);
    for (let i = 0; i < ks.length; i++) put(o, ks[i], fix(x[ks[i]]));
    return Object.freeze(o);
  };
  const rawDefs = raw[2] || [];
  for (let i = 0; i < rawDefs.length; i++) defs.push(fix(rawDefs[i]));
  const fields = raw[0], names = [], tables = [], shape = {}, sources = {}, index = new Map();
  for (let i = 0; i < fields.length; i++) {
    const src = fields[i][0], name = src.charAt(0) === '#' ? src.slice(1) : src, s = fix(fields[i][1]);
    names.push(name);
    tables.push(s !== null && typeof s === 'object' && hasOwn.call(s, 'table'));
    index.set(name, i);
    put(shape, name, s);
    put(sources, name, src);
  }
  const io = typeof cls[IO] === 'function' ? cls[IO] : undefined;
  const native = hasOwn.call(cls, NATIVE) ? cls[NATIVE] : undefined;
  const who = cls.name;
  // Every saved field, a table as its own Map from key to row (encode reads it as it is: no copy).
  function read(store) {
    const a = io.call(cls, store), o = {};
    for (let i = 0; i < names.length; i++) put(o, names[i], tables[i] ? tableOf(a[i]).rows : a[i]);
    return o;
  }
  // The given fields, all at once: the tables are built first (a bad one throws before anything changes), then every
  // field is set. Nobody is notified: persist makes this an action.
  function write(store, values) {
    if (values === null || typeof values !== 'object') throw new TypeError(`[xtr] persist: the values for ${who} must be an object`);
    const ks = Object.keys(values);
    for (let i = 0; i < ks.length; i++) {
      if (!index.has(ks[i])) throw new TypeError(`[xtr] persist: ${who} has no saved field "${ks[i]}"`);
    }
    const a = io.call(cls, store), next = a.slice(), swaps = [];
    for (let i = 0; i < names.length; i++) {
      if (!hasOwn.call(values, names[i])) continue;
      const v = values[names[i]];
      if (tables[i]) {
        const t = tableOf(a[i]);
        swaps.push(t, tableRows(t.shape, v, names[i]));
      } else next[i] = v;
    }
    for (let i = 0; i < swaps.length; i += 2) swaps[i].rows = swaps[i + 1];
    io.call(cls, store, next);
  }
  return Object.freeze({
    name: who,
    shape: Object.freeze(shape),
    sources: Object.freeze(sources),
    mask: raw[1],
    read: io === undefined ? undefined : read,
    write: io === undefined ? undefined : write,
    save: native === undefined ? undefined : native[0],
    load: native === undefined ? undefined : native[1],
  });
}

// The rows of a table from a Map (its values) or an array, through rowOf (frozen, the declared fields, an i32 -0 as 0),
// keyed by each row's key; a repeated key keeps its first place and its last row, as in replaceAll.
function tableRows(shape, v, name) {
  let list;
  if (v instanceof Map) list = Array.from(v.values());
  else if (isArray(v)) list = v;
  else throw new TypeError(`[xtr] persist: ${name} must be a Map or an array of rows`);
  const m = new Map();
  for (let i = 0; i < list.length; i++) {
    const src = list[i];
    if (src === null || typeof src !== 'object') throw new TypeError(`[xtr] persist: ${name}: a row must be an object`);
    const r = rowOf(shape, src, undefined);
    m.set(r[shape.key], r);
  }
  return m;
}

// ---- Readers of rows (Release) ----
// The bridge (cpp/xtr_jsi.cpp, RowBridge) gives the same frozen object for a row while its version does not change,
// within a reader: a subscription, or a useStore component. It learns which reader is running from memory both sides
// see (__xtr.__rows.scope): select() writes the reader's id and a new run number there before calling the selector, and
// puts the previous pair back afterwards, also when it throws or when selectors nest. Two typed-array writes, never a
// call into native code per selector run. Without the bridge (Debug, the twin, a binary of another ABI) they go to an
// array nobody reads, and readers have the id 0: nothing is kept.
let rowsBridge = null; // null: not looked up yet, or no __xtr yet; false: an __xtr without rows
let reading = new Int32Array(2);
let runs = 0;

// __xtr.__rows, once installed. The first .xtr.ts module installs __xtr, usually after this module is evaluated: it is
// looked up again until __xtr exists. Only readers need it; a list of rows needs nothing from here but __storeRows,
// which the bridge finds on its own (__xtrStoreRows, at the end of this file), whatever the order.
function bridgeOfRows() {
  if (rowsBridge !== null) return rowsBridge === false ? null : rowsBridge;
  const x = typeof globalThis === 'object' ? globalThis.__xtr : undefined;
  if (x == null) return null;
  const b = x.__rows;
  if (b == null) {
    rowsBridge = false;
    return null;
  }
  reading = new Int32Array(b.scope);
  rowsBridge = b;
  return b;
}

// Gives `reader` its id once the bridge exists (one call into native code per reader; the collector drops its rows when
// it frees the reader, if nobody closed it).
function openReader(reader) {
  const b = bridgeOfRows();
  if (b !== null) reader.id = b.open(reader);
}

/** @internal A new reader of rows, for a subscription or a useStore component. */
function __rowReader() {
  const r = { id: 0, closed: false };
  openReader(r);
  return r;
}

/**
 * @internal The bridge forgets the rows of `reader`, for good: a closed reader reads rows as outside any reader (new
 * objects, nothing stored) until __openReader.
 */
function __closeReader(reader) {
  reader.closed = true;
  if (reader.id !== 0 && rowsBridge) rowsBridge.close(reader.id);
  reader.id = 0;
}

/** @internal A closed reader reads again as a reader, with a new id (its rows start empty). */
function __openReader(reader) {
  reader.closed = false;
}

// Runs a selector recording what it reads (into lastReads); nested selectors keep the outer one's record, and the
// outer reader of rows.
function select(st, store, selector, reader) {
  const ps = readState, pm = readMask, pc = inCall, pr = reading[0], pn = reading[1];
  readState = st;
  readMask = 0;
  inCall = false;
  // A reader made before __xtr existed gets its id now (not while there is no bridge of rows: rowsBridge === false).
  if (reader !== undefined && reader.id === 0 && rowsBridge !== false && !reader.closed) openReader(reader);
  reading[0] = reader === undefined ? 0 : reader.id;
  reading[1] = runs = (runs + 1) | 0;
  try {
    return selector(store);
  } finally {
    lastReads = readMask;
    readState = ps;
    readMask = pm;
    inCall = pc;
    reading[0] = pr;
    reading[1] = pn;
  }
}

// Whether a field in `reads` changed after version `since`.
function stale(at, reads, since) {
  while (reads !== 0) {
    const low = reads & -reads;
    if (at[31 - Math.clz32(low)] > since) return true;
    reads ^= low;
  }
  return false;
}

// Results are compared by full value, so that a member that may write (a doubt) but changed nothing notifies nobody:
// arrays, plain (or null-prototype) records, Map and Set (the same entries in the same order), Date (its time) and typed
// arrays of the same type, recursively; Object.is for anything else (class instances and functions too). A value nested
// deeper than DEPTH, or cyclic, is different: the comparison ends instead of overflowing the stack.
const DEPTH = 64;
const getProto = Object.getPrototypeOf;
const isArray = Array.isArray;
const isView = ArrayBuffer.isView;
let path = []; // the objects of `a` being compared, outermost first (a cycle meets one again)

function same(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const outer = path;
  path = [];
  try {
    return equal(a, b);
  } finally {
    path = outer;
  }
}

function equal(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const proto = getProto(a);
  if (proto !== getProto(b) || path.length >= DEPTH || path.indexOf(a) !== -1) return false;
  if (proto === Date.prototype) return Object.is(a.getTime(), b.getTime());
  if (isView(a)) {
    if (proto === DataView.prototype || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const plain = proto === Object.prototype || proto === null;
  if (!plain && !isArray(a) && proto !== Map.prototype && proto !== Set.prototype) return false;
  path.push(a);
  try {
    if (isArray(a)) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        const x = a[i], y = b[i];
        // The same object (a row that did not change) needs no call. Numbers do: === is not Object.is for -0 and NaN.
        if (x === y && typeof x !== 'number') continue;
        if (!equal(x, y)) return false;
      }
      return true;
    }
    if (!plain) {
      // Map or Set: the same entries in the same order.
      if (a.size !== b.size) return false;
      const ia = a.entries(), ib = b.entries();
      for (let x = ia.next(), y = ib.next(); !x.done; x = ia.next(), y = ib.next()) {
        if (!equal(x.value[0], y.value[0]) || !equal(x.value[1], y.value[1])) return false;
      }
      return true;
    }
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!hasOwn.call(b, k)) return false;
      const x = a[k], y = b[k];
      if (x === y && typeof x !== 'number') continue;
      if (!equal(x, y)) return false;
    }
    return true;
  } finally {
    path.pop();
  }
}

function observe(store, selector, previous, who, soft, reader) {
  const st = stateOf(store, who);
  flush(st);
  let value = select(st, store, selector, reader), reads = lastReads, at = st.version;
  if (previous !== undefined && same(value, previous.value)) value = previous.value;
  // A selector that throws leaves `at` and `reads` as they were: the next get() runs it again.
  function get() {
    const v = st.version;
    if (at !== v) {
      flush(st);
      if (stale(st.at, reads, at)) {
        const next = select(st, store, selector, reader);
        reads = lastReads;
        if (!same(next, value)) value = next;
      }
      at = v;
    }
    return value;
  }
  // The value, or FAILED if the selector throws (`soft` listeners only).
  function attempt() {
    try {
      return get();
    } catch (e) {
      return FAILED;
    }
  }
  // After a notice in which the value changed since the last one it saw: cb(value, previous), or cb() if `soft`. A soft
  // listener's selector that throws calls cb() instead of throwing from the action (and from listen), every time; the
  // caller then reads get(), which throws again or gives the new value.
  function listen(cb) {
    let last = soft ? attempt() : get();
    const sub = {
      active: true,
      run() {
        const v = soft ? attempt() : get();
        if (Object.is(v, last) && v !== FAILED) return; // get() keeps an equal result's object; NaN and -0 by value
        const p = last;
        last = v;
        if (soft) cb();
        else cb(v, p);
      },
    };
    st.subs = st.subs.concat(sub);
    return function () {
      if (!sub.active) return;
      sub.active = false;
      st.subs = st.subs.filter((s) => s !== sub);
    };
  }
  return { get, listen };
}

/**
 * @internal The current result of `selector` (the same object while it is equal) and its notices, for `useStore`. A
 * selector that throws during a notice reaches React instead of the action: the listener is called, and get() throws
 * during the render (an error boundary catches it) unless the parent unmounts the component first. `reader`
 * (__rowReader): the rows the selector reads keep their objects between its results.
 */
function __observe(store, selector, previous, reader) {
  return observe(store, selector, previous, '__observe', true, reader);
}

/**
 * Calls `listener(value, previous)` when the result of `selector` changes. Returns the function that stops it. A row
 * that did not change is the same object from one result to the next.
 */
function subscribe(store, selector, listener) {
  const reader = __rowReader();
  let stop;
  try {
    stop = observe(store, selector, undefined, 'subscribe', false, reader).listen(listener);
  } catch (e) {
    __closeReader(reader);
    throw e;
  }
  return function () {
    stop();
    __closeReader(reader);
  };
}

// ---- Table<T>: the twin of the Rust runtime (src/compiler/table-runtime.ts) ----
// A Map from key to row keeps insertion order, keeps the place of a replaced key, removes in O(1) and compares keys by
// SameValueZero, as TsnTable does. A row is a frozen object with the declared fields in declaration order, the way the
// bridge builds a record (cpp/xtr_jsi.cpp, createValue: a missing optional field is an own property set to undefined);
// it is replaced on every change, never modified, so a row read before a change keeps what it read. The object given
// to set is never kept: extra keys are left out.

const TABLE = Symbol('xtr.table');
const sliceOf = Array.prototype.slice;

/** A table needs its row shape, which only the compiler knows: `new Table(...)` is rewritten to __storeTable's class. */
function Table(key) {
  throw new Error(`[xtr] new Table('${String(key)}') needs the xtrjs compiler or its Babel plugin (xtrjs/babel or the Metro transformer); xtrjs/runtime alone cannot build a table`);
}

/**
 * @internal The class of a table site: `fields`, the row type's fields in declaration order; `key`, the key field;
 * `i32s`, the names of the fields that are i32 (their -0 is stored as 0, as Rust has no -0). The key argument of `new`
 * is ignored.
 */
function __storeTable(fields, key, i32s) {
  const n = fields.length, ints = [];
  for (let i = 0; i < n; i++) ints.push(i32s.indexOf(fields[i]) !== -1);
  const shape = { fields: fields.slice(), ints, key };
  function XtrTable() {
    Object.defineProperty(this, TABLE, { value: { shape, rows: new Map() } });
  }
  XtrTable.prototype = Table.prototype;
  return XtrTable;
}

function tableOf(t) {
  const d = t == null ? undefined : t[TABLE];
  if (d === undefined) throw new TypeError('[xtr] not a Table');
  return d;
}

// A frozen row with the declared fields of `src`, or of `patch` where it has them (the key always from `src`).
function rowOf(shape, src, patch) {
  const fields = shape.fields, ints = shape.ints, o = {};
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    let v = patch !== undefined && f !== shape.key && hasOwn.call(patch, f) ? patch[f] : src[f];
    if (v === 0 && ints[i]) v = 0; // -0
    if (f === '__proto__') Object.defineProperty(o, f, { value: v, writable: true, enumerable: true, configurable: true });
    else o[f] = v;
  }
  return Object.freeze(o);
}

Object.defineProperty(Table.prototype, 'size', { get() { return tableOf(this).rows.size; }, configurable: true });
const tableMethods = {
  /** Inserts the row, or replaces the one with its key in the same place. */
  set(row) {
    const t = tableOf(this), r = rowOf(t.shape, row, undefined);
    t.rows.set(r[t.shape.key], r);
  },
  /** Changes some fields of a row (a new row in the same place); false if the key is not present. */
  patch(id, fields) {
    const t = tableOf(this), old = t.rows.get(id);
    if (old === undefined) return false;
    t.rows.set(id, rowOf(t.shape, old, fields));
    return true;
  },
  remove(id) { return tableOf(this).rows.delete(id); },
  clear() { tableOf(this).rows.clear(); },
  /** The rows in their order; a repeated key keeps its first place and its last value. */
  replaceAll(rows) {
    const t = tableOf(this), list = sliceOf.call(rows); // read before clearing: `rows` may come from this table
    t.rows.clear();
    for (let i = 0; i < list.length; i++) this.set(list[i]);
  },
  get(id) { return tableOf(this).rows.get(id); },
  has(id) { return tableOf(this).rows.has(id); },
  rows() { return __storeRows(Array.from(tableOf(this).rows.values())); },
  /** The rows of the ids that are present, in the order of `ids` (a repeated id gives its row again). */
  pick(ids) {
    const m = tableOf(this).rows, out = [];
    for (let i = 0; i < ids.length; i++) {
      const r = m.get(ids[i]);
      if (r !== undefined) out.push(r);
    }
    return __storeRows(out);
  },
};
Object.keys(tableMethods).forEach((k) => {
  Object.defineProperty(Table.prototype, k, { value: tableMethods[k], writable: true, configurable: true });
});

// A Rows is a frozen Array whose prototype is ROWS, inside the store and out of it alike (the bridge finishes the arrays
// it builds with __storeRows in Release): filter, slice and sort give a new Rows, frozen too, and never change their
// receiver (sort is the merge sort of Rust's tsn_sort_list, not Hermes's); map and the other read-only methods are
// Array.prototype's (map gives a plain array); push, sort from Array.prototype, splice… throw a TypeError.
const ROWS = Object.create(Array.prototype);
let warnedNaN = false;

/** @internal Finishes a new array of rows in place: the Rows prototype, then frozen. Returns the same array. */
function __storeRows(a) {
  Object.setPrototypeOf(a, ROWS);
  return Object.freeze(a);
}

const rowsMethods = {
  filter(p) {
    const out = [];
    for (let i = 0; i < this.length; i++) if (p(this[i], i)) out.push(this[i]);
    return __storeRows(out);
  },
  slice(start, end) { return __storeRows(sliceOf.call(this, start, end)); },
  // Bottom-up stable merge sort over positions, asking cmp(left, right) in the same order as tsn_sort_list (emit.ts)
  // and tsn_sort_try (table-runtime.ts), so that any comparator, even an inconsistent one, gives the same result in
  // Debug and in Release. A right element goes first only if cmp > 0: NaN counts as 0 (a tie).
  sort(cmp) {
    const v = this, n = v.length;
    let p = new Array(n), buf = new Array(n);
    for (let i = 0; i < n; i++) p[i] = buf[i] = i;
    for (let w = 1; w < n; w *= 2) {
      for (let lo = 0; lo < n; ) {
        const mid = Math.min(lo + w, n), hi = Math.min(lo + 2 * w, n);
        let i = lo, j = mid, k = lo;
        while (i < mid && j < hi) {
          const c = cmp(v[p[i]], v[p[j]]);
          if (c > 0) buf[k++] = p[j++];
          else {
            if (c !== c && !warnedNaN) {
              warnedNaN = true;
              console.warn('[xtr] a sort comparator returned NaN: it counts as a tie, and the order is not specified (docs/language.md)');
            }
            buf[k++] = p[i++];
          }
        }
        while (i < mid) buf[k++] = p[i++];
        while (j < hi) buf[k++] = p[j++];
        lo = hi;
      }
      const t = p;
      p = buf;
      buf = t;
    }
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = v[p[i]];
    return __storeRows(out);
  },
};
Object.keys(rowsMethods).forEach((k) => {
  Object.defineProperty(ROWS, k, { value: rowsMethods[k], writable: true, configurable: true });
});

exports.Store = Store;
exports.subscribe = subscribe;
exports.__storeClass = __storeClass;
exports.__storeFunction = __storeFunction;
exports.__observe = __observe;
exports.__rowReader = __rowReader;
exports.__closeReader = __closeReader;
exports.__openReader = __openReader;
exports.Table = Table;
exports.__storeTable = __storeTable;
exports.__storeRows = __storeRows;
exports.__storePersist = __storePersist;
// What xtrjs/store/persist (persist.cjs) needs of the core, which it requires as this same file: one copy of every
// store's state. Not public, not in index.d.cts, and not an enumerable export.
Object.defineProperty(exports, Symbol.for('xtr.store.core'), {
  value: Object.freeze({
    stateOf: stateOf,
    selecting: function () { return readState !== null; },
    versions: flush,
    notify: notify,
    stale: stale,
  }),
});

// The bridge (cpp/xtr_jsi.cpp, finishRows) finishes each new list of rows with __storeRows, which it looks up here
// when it builds one: it works whatever is evaluated first, this module or the native code (__xtr), and in every new
// runtime (a reload evaluates this module again). Not enumerable: it does not show up when the global object is listed.
if (typeof globalThis === 'object') {
  Object.defineProperty(globalThis, '__xtrStoreRows', { value: __storeRows, writable: true, configurable: true, enumerable: false });
}
