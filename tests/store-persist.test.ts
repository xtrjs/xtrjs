// persist() and flush() (store/persist.cjs, `xtrjs/store/persist`): when a store is loaded and saved, what a file that cannot be read becomes,
// names, failed writes, flush, the background, and what a store that is not persisted pays. In Node with a fake clock
// (node:test's mock timers) and the in-memory files of store/files.cjs, over tests/fixtures/store-saved.xtr.ts as Debug
// compiles it; then the same scenarios through the real bridge in Release (tests/bridge.ts), in Hermes 0.5 and 0.9, with
// the native files of cpp/xtr_files.cpp: the native class (its save and load) and the twin must print the same lines.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { hermes } from './hermes.ts';
import { linked, runner } from './bridge.ts';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const STORE = join(root, 'packages/xtrjs/store');
const FIXTURE = join(root, 'tests/fixtures/store-saved.xtr.ts');
const SOURCE = readFileSync(FIXTURE, 'utf8');
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

// ---- A world: the core, its files and the fixture's classes, as one app run ----

const compiledText = new Map<string, string>();
function compiled(src: string, dev = true): string {
  const key = `${dev}\0${src}`;
  let js = compiledText.get(key);
  if (js === undefined) {
    js = ts.transpileModule(transformSource(FIXTURE, src, { dev })!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    compiledText.set(key, js);
  }
  return js;
}

type World = { core: any; files: any; fmt: any; Todos: any; Prefs: any; m: Record<string, any> };

/**
 * A new run of the app: the core evaluated again (no store is persisted yet). `disk`: the run whose files it finds (the
 * same in-memory folder); otherwise an empty one. `src`: another version of the fixture.
 */
function world(options: { disk?: World; src?: string } = {}): World {
  const drop = ['index.cjs', 'persist.cjs', ...(options.disk ? [] : ['files.cjs'])];
  for (const f of drop) delete require.cache[join(STORE, f)];
  // xtrjs/store and xtrjs/store/persist, as one object (the compiled module requires the first).
  const store = require(join(STORE, 'index.cjs'));
  const core = { ...store, ...require(join(STORE, 'persist.cjs')) };
  const files = require(join(STORE, 'files.cjs')).files();
  const fmt = require(join(STORE, 'format.cjs'));
  const module = { exports: {} as Record<string, any> };
  new Function('require', 'module', 'exports', compiled(options.src ?? SOURCE))((s: string) => (s === 'xtrjs/store' ? store : require(s)), module, module.exports);
  return { core, files, fmt, Todos: module.exports.Todos, Prefs: module.exports.Prefs, m: module.exports };
}

/** Every write of `w`'s files, as [time, name]. */
function writes(w: World): [number, string][] {
  const out: [number, string][] = [];
  const write = w.files.write;
  w.files.write = (name: string, body: ArrayBuffer) => {
    out.push([Date.now(), name]);
    return write.call(w.files, name, body);
  };
  return out;
}

let logs: string[] = [];
const original = { warn: console.warn, error: console.error };
beforeEach(() => {
  logs = [];
  console.warn = (...a: unknown[]) => logs.push(`warn ${a.map(String).join(' ')}`);
  console.error = (...a: unknown[]) => logs.push(`error ${a.map(String).join(' ')}`);
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
});
afterEach(() => {
  console.warn = original.warn;
  console.error = original.error;
  mock.timers.reset();
  delete (globalThis as any).__DEV__;
  delete (globalThis as any).nativeModuleProxy;
});

// In steps of 1 ms: mock.timers.tick(n) runs every timer due within n with Date.now() already at the end.
const tick = (ms: number) => {
  for (let i = 0; i < ms; i++) mock.timers.tick(1);
};

/** Records what `keep` sets aside in `w`'s files (a kept file has a reserved name: read() refuses it): [name, bytes]. */
function kept(w: World): [string, Uint8Array][] {
  const out: [string, Uint8Array][] = [];
  const keep = w.files.keep;
  w.files.keep = (name: string) => {
    const bytes = new Uint8Array(w.files.read(name));
    const as = keep.call(w.files, name);
    out.push([as, bytes]);
    return as;
  };
  return out;
}

/** A run that saved `todos` with two rows, a title and a hovered row (Transient), then flushed. */
function saved(): World {
  const w = world();
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  t.add('milk');
  t.add('eggs');
  t.rename('home');
  t.hover(2);
  w.core.flush(t);
  return w;
}

// ---- Loading ----

test('persist loads at once: the first read has the saved state, and a Transient field the constructor value', () => {
  const w = world({ disk: saved() });
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  assert.deepEqual([t.count, t.size, t.title, t.textOf(1), t.textOf(2), t.hovered], [2, 2, 'home', 'milk', 'eggs', -1]);
  assert.deepEqual(logs, []);
});

test('loading is one action: one notice, after changes made before persist; none without a file', () => {
  const w = world({ disk: saved() });
  const t = new w.Todos();
  const seen: unknown[] = [];
  w.core.subscribe(t, (s: any) => [s.count, s.title], (v: unknown) => seen.push(v));
  t.add('before');
  t.rename('before');
  seen.length = 0;
  w.core.persist(t, { name: 'todos' });
  assert.deepEqual(seen, [[2, 'home']]);
  const p = new w.Prefs();
  let notices = 0;
  w.core.subscribe(p, (s: any) => s.theme, () => notices++);
  w.core.persist(p, { name: 'prefs' });
  assert.equal(notices, 0);
});

test('a loaded state is not written again; changes made before persist with no file are saved', () => {
  const w = world({ disk: saved() });
  const log = writes(w);
  w.core.persist(new w.Todos(), { name: 'todos' });
  const p = new w.Prefs();
  p.setTheme('dark');
  w.core.persist(p, { name: 'prefs' });
  tick(10_000);
  assert.deepEqual(log, [[1000, 'prefs']]);
  const again = world({ disk: w });
  const q = new again.Prefs();
  again.core.persist(q, { name: 'prefs' });
  assert.equal(q.theme, 'dark');
});

// ---- When it is saved ----

test('saved 1 s after the last change, at most 5 s after the first unsaved one', () => {
  const w = world();
  const log = writes(w);
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  t.add('a');
  tick(999);
  assert.deepEqual(log, []);
  tick(1);
  assert.deepEqual(log, [[1000, 'todos']]);
  tick(200);
  t.add('b'); // 1200
  tick(500);
  t.add('c'); // 1700
  tick(999);
  assert.equal(log.length, 1);
  tick(1); // 2700
  assert.equal(log.length, 2);
  // A change every 400 ms from 3000 to 8600: saved at 8000 (5 s after 3000), then 1 s after the last one (8600).
  tick(300);
  for (let at = 3000; at <= 8600; at += 400) {
    t.add('x');
    tick(400);
  }
  tick(2000);
  assert.deepEqual(log.map((x) => x[0]), [1000, 2700, 8000, 9600]);
});

test('an action that only writes a Transient field or nothing saved is not a change; reading is not either', () => {
  const w = world();
  const log = writes(w);
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  t.hover(3);
  void t.title;
  void t.textOf(1);
  tick(10_000);
  assert.deepEqual(log, []);
});

test('what onMismatch or anything else does to the store after persist is saved like any change', () => {
  const w = world({ disk: saved() });
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  t.rename('office');
  tick(1000);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.title, 'office');
});

// ---- Names ----

test('the name is checked first, with the messages of the files themselves', () => {
  const w = world();
  for (const name of ['', 'a b', '.x', 'x.tmp', 'X.OLD', 'x.old-2', 'é', 'a'.repeat(65), 42, undefined]) {
    let expected = '';
    try {
      w.files.write(name, new ArrayBuffer(0));
    } catch (e) {
      expected = (e as Error).message;
    }
    assert.ok(expected, String(name));
    assert.throws(() => w.core.persist(new w.Todos(), { name }), { message: expected });
    // Before anything else: also for something that is not a store.
    assert.throws(() => w.core.persist({}, { name }), { message: expected });
  }
  assert.throws(() => w.core.persist(new w.Todos()), /\[xtr\] persist: the options must be an object with a name/);
  assert.throws(() => w.core.persist(new w.Todos(), { name: 'ok', onMismatch: 1 }), /onMismatch must be a function/);
  assert.throws(() => w.core.persist({}, { name: 'ok' }), /the first argument is not a Store/);
});

test('two stores under one name, also one that differs only in case: an error without __DEV__', () => {
  const w = world();
  w.core.persist(new w.Todos(), { name: 'todos' });
  assert.throws(() => w.core.persist(new w.Todos(), { name: 'todos' }), /^Error: \[xtr\] persist: another store is already saved as "todos": create each persisted store once, at the top level of a module \(not inside a component\), with a name of its own$/);
  assert.throws(() => w.core.persist(new w.Prefs(), { name: 'TODOS' }), /another store is already saved as "todos".*"TODOS".*only in case/);
  const t = new w.Todos();
  w.core.persist(t, { name: 'other' });
  assert.throws(() => w.core.persist(t, { name: 'third' }), /\[xtr\] persist: this store is already saved as "other"/);
});

test('with __DEV__ (Fast Refresh) the new store replaces the old one: it gets its unsaved changes, and the old one stops saving', () => {
  (globalThis as any).__DEV__ = true;
  const w = world();
  const log = writes(w);
  const a = new w.Todos();
  w.core.persist(a, { name: 'todos' });
  a.rename('unsaved');
  const b = new w.Todos();
  w.core.persist(b, { name: 'todos' });
  assert.equal(b.title, 'unsaved');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^warn \[xtr\] persist: another store was saved as "todos": this one replaces it/);
  a.rename('old');
  tick(10_000);
  assert.deepEqual(log, [[0, 'todos']]); // the old store's changes, before the new one loaded
  assert.throws(() => w.core.flush(a), /\[xtr\] flush: "todos" is not saved: another store took its name/);
  b.rename('new');
  tick(1000);
  assert.equal(log.length, 2);
});

test('flush and persist with something that is not persisted or not a store', () => {
  const w = world();
  assert.throws(() => w.core.flush(new w.Todos()), /\[xtr\] flush: this store is not saved: call persist\(store, \{ name \}\) first/);
  assert.throws(() => w.core.flush({}), /\[xtr\] flush: the first argument is not a Store/);
  class Hand extends w.core.Store {}
  assert.throws(() => w.core.persist(new Hand(), { name: 'hand' }), /\[xtr\] persist: Hand is not a store class made by the xtrjs compiler/);
});

// ---- flush ----

test('flush writes at once and synchronously, and the timer is not needed any more', () => {
  const w = world();
  const log = writes(w);
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  w.core.flush(t); // no file yet: flush writes the store as it is
  w.core.flush(t); // already on disk
  assert.deepEqual(log, [[0, 'todos']]);
  t.add('a');
  w.core.flush(t);
  w.core.flush(t);
  assert.deepEqual(log, [[0, 'todos'], [0, 'todos']]);
  tick(10_000);
  assert.equal(log.length, 2);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.textOf(1), 'a');
});

test('flush throws the reason of a failed write; the store stays unsaved until a write succeeds', () => {
  const w = world();
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  w.files.failWrites('disk full');
  t.add('a');
  assert.throws(() => w.core.flush(t), { message: '[xtr] could not write "todos": disk full' });
  tick(10_000);
  assert.deepEqual(logs, []); // already thrown: no second report of the same failure
  w.files.failWrites(null);
  w.core.flush(t);
  assert.notEqual(w.files.read('todos'), null);
});

// ---- Failed writes ----

test('a failed write is reported once per streak, also with no later change, and retried with the next change', () => {
  const w = world();
  const log = writes(w);
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  w.files.failWrites('disk full');
  t.add('a');
  tick(1000); // written (fails)
  assert.deepEqual(logs, []);
  tick(1000); // its result is asked for
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^error \[xtr\] could not write "todos": disk full \(persist tries again with the next change, when the app leaves the foreground, or with flush\)$/);
  tick(60_000);
  assert.equal(log.length, 1); // no retry without a change
  t.add('b');
  tick(2000);
  t.add('c');
  tick(2000);
  assert.equal(log.length, 3);
  assert.equal(logs.length, 1); // the same streak
  w.files.failWrites(null);
  t.add('d');
  tick(2000);
  assert.equal(log.length, 4);
  w.files.failWrites('again');
  t.add('e');
  tick(2000);
  assert.equal(logs.length, 2); // a new streak
  w.files.failWrites(null);
  w.core.flush(t); // nothing was lost
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.deepEqual([u.size, u.textOf(5)], [5, 'e']);
});

// ---- A file that cannot be read ----

/** A run whose `todos` file is `bytes`. */
function withFile(bytes: ArrayBuffer): World {
  const w = world();
  w.files.write('todos', bytes);
  return world({ disk: w });
}

function validFile(): ArrayBuffer {
  return saved().files.read('todos');
}

test('a damaged file is kept aside before onMismatch, which gets the cause and no old data', () => {
  const w = withFile(new Uint8Array([1, 2, 3]).buffer);
  const aside = kept(w);
  const t = new w.Todos();
  const calls: unknown[] = [];
  w.core.persist(t, {
    name: 'todos',
    onMismatch(problem: any, old: unknown) {
      calls.push([problem.kind, problem.keptAs, typeof problem.detail, old, w.files.read('todos'), aside.length]);
    },
  });
  assert.deepEqual(calls, [['damaged', 'todos.old', 'string', undefined, null, 1]]);
  assert.deepEqual(aside, [['todos.old', new Uint8Array([1, 2, 3])]]);
  assert.deepEqual([t.count, t.title], [0, '']);
  assert.deepEqual(logs, []);
});

test('an incompatible file gives onMismatch the old data, and what it does is saved', () => {
  const src = SOURCE.replace('#count: i32 = 0;', "#count: string = '';").replace('this.#count++;', "this.#count += '+';").replace('id: this.#count,', 'id: this.#count.length,').replace('get count(): i32', 'get count(): string');
  const old = world({ src });
  const o = new old.Todos();
  old.core.persist(o, { name: 'todos' });
  o.add('milk');
  o.rename('home');
  old.core.flush(o);
  const w = world({ disk: old });
  const log = writes(w);
  const t = new w.Todos();
  let got: any;
  w.core.persist(t, {
    name: 'todos',
    onMismatch(problem: any, data: any) {
      got = [problem.kind, problem.keptAs, problem.detail, data.count, data.title, data.todos];
      t.rename(data.title);
      for (const row of data.todos) t.add(row.text);
    },
  });
  assert.deepEqual(got, ['incompatible', 'todos.old', 'count: string in the file, i32 in the app', '+', 'home', [{ id: 1, text: 'milk', done: false }]]);
  assert.deepEqual(log, [[0, 'todos']]); // written before persist returned
  tick(10_000);
  assert.equal(log.length, 1);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.deepEqual([u.title, u.textOf(1)], ['home', 'milk']);
});

/** A run whose `todos` file is a valid one of a version where `count` was a string (incompatible), titled 'home'. */
function olderFile(): World {
  const src = SOURCE.replace('#count: i32 = 0;', "#count: string = '';").replace('this.#count++;', "this.#count += '+';").replace('id: this.#count,', 'id: this.#count.length,').replace('get count(): i32', 'get count(): string');
  const old = world({ src });
  const o = new old.Todos();
  old.core.persist(o, { name: 'todos' });
  o.add('milk');
  o.rename('home');
  old.core.flush(o);
  return world({ disk: old });
}

test('what onMismatch rescues is on disk when persist returns, also when it ran inside an action', () => {
  const w = olderFile();
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos', onMismatch: (_p: any, old: any) => t.rename(old.title) });
  const one = world({ disk: w });
  const u = new one.Todos();
  one.core.persist(u, { name: 'todos' });
  assert.equal(u.title, 'home');
  // Inside an action: the write holds the state at the end of the action.
  const x = olderFile();
  const log = writes(x);
  const v = new x.Todos();
  const setup = x.core.__storeFunction((s: any) => {
    x.core.persist(s, { name: 'todos', onMismatch: (_p: any, old: any) => s.rename(old.title) });
    assert.deepEqual(log, []);
    s.add('after');
  }, [0]);
  setup(v);
  assert.deepEqual(log, [[0, 'todos']]);
  const two = world({ disk: x });
  const y = new two.Todos();
  two.core.persist(y, { name: 'todos' });
  assert.deepEqual([y.title, y.textOf(1)], ['home', 'after']);
});

test('a failed write of what onMismatch rescued is tried again 1 s later by itself', () => {
  const w = olderFile();
  w.files.failWrites('disk full');
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos', onMismatch: (_p: any, old: any) => t.rename(old.title) });
  w.files.failWrites(null);
  const log = writes(w);
  tick(999);
  assert.deepEqual(log, []);
  tick(1);
  assert.deepEqual(log, [[1000, 'todos']]);
  tick(10_000);
  assert.equal(logs.length, 1);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.title, 'home');
});

test('a failed write of what onMismatch rescued is reported, not thrown, and written again like any other', () => {
  const w = olderFile();
  w.files.failWrites('disk full');
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos', onMismatch: (_p: any, old: any) => t.rename(old.title) });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^error \[xtr\] could not write "todos": disk full \(persist tries again/);
  w.files.failWrites(null);
  t.hover(1);
  w.core.__persistBackground();
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.title, 'home');
});

test('onMismatch that throws after changing the store: what it did is written 1 s later, and the file stays kept', () => {
  const w = olderFile();
  const log = writes(w);
  const aside = kept(w);
  const t = new w.Todos();
  assert.throws(() => w.core.persist(t, { name: 'todos', onMismatch: () => { t.rename('half'); throw new Error('boom'); } }), /^Error: boom$/);
  assert.deepEqual([log, aside.length], [[], 1]);
  tick(1000);
  assert.deepEqual(log, [[1000, 'todos']]);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.title, 'half');
});

test('a file of a newer version is kept aside too, so that the newer app can get it back', () => {
  const f = new Uint8Array(validFile());
  f[8] = 2; // the format's version
  const w = withFile(f.buffer);
  const aside = kept(w);
  let kind = '';
  w.core.persist(new w.Todos(), { name: 'todos', onMismatch: (p: any) => { kind = p.kind; } });
  assert.equal(kind, 'newer');
  assert.deepEqual(aside, [['todos.old', f]]);
});

test('without onMismatch: one warning that names the kept file, and the constructor values', () => {
  const w = withFile(new Uint8Array(40).buffer);
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^warn \[xtr\] persist: the file "todos" is damaged \(.+\): the store starts with its constructor's values, and the file was kept as "todos.old"$/);
  assert.equal(t.count, 0);
});

test('onMismatch that throws: the error comes out of persist, the file is already kept, and the store is saved', () => {
  const w = withFile(new Uint8Array([9]).buffer);
  const log = writes(w);
  const aside = kept(w);
  const t = new w.Todos();
  assert.throws(() => w.core.persist(t, { name: 'todos', onMismatch: () => { throw new Error('boom'); } }), /^Error: boom$/);
  assert.equal(aside.length, 1);
  t.add('a');
  tick(1000);
  assert.deepEqual(log, [[1000, 'todos']]);
});

test('a file that can be neither read nor kept aside is left as it is: the store is not saved, and says why', () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const w = withFile(bytes.buffer);
  w.files.keep = () => { throw new Error('[xtr] could not keep "todos": Permission denied (errno 13)'); };
  const log = writes(w);
  const t = new w.Todos();
  let called = false;
  w.core.persist(t, { name: 'todos', onMismatch: () => { called = true; } });
  assert.equal(called, false);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^error \[xtr\] persist: the file "todos" is damaged \(.+\) and could not be kept aside \(\[xtr\] could not keep "todos": Permission denied \(errno 13\)\): it is left as it is, and this store is not saved until the app starts again$/);
  t.add('a');
  tick(10_000);
  assert.deepEqual(log, []);
  assert.deepEqual(new Uint8Array(w.files.read('todos')), bytes);
  assert.throws(() => w.core.flush(t), /\[xtr\] flush: "todos" is not saved: the file is damaged/);
});

test('a field that cannot be saved: persist throws an error that names it', () => {
  const src = SOURCE.replace("#theme: string = 'light';", "#theme: string = 'light';\n  #onChange: () => void = () => {};");
  const w = world({ src });
  assert.throws(() => w.core.persist(new w.Prefs(), { name: 'prefs' }), (e: Error) => e instanceof TypeError && /^\[xtr\] persist: onChange cannot be saved: a function; mark the field Transient<T> to leave it out$/.test(e.message));
});

// ---- Without storage ----

test('a build without files (an old binary): one warning with the reason, and the stores work without saving', () => {
  (globalThis as any).nativeModuleProxy = { Xtr: {} };
  const w = world();
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  w.core.persist(new w.Prefs(), { name: 'prefs' });
  t.add('a');
  tick(10_000);
  assert.equal(t.count, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^warn \[xtr\] persist: stores are not saved in this build \(the native module "Xtr" was built with an older version of xtrjs, without files: rebuild the app \(Xcode or Gradle\)\): "todos" starts with its constructor's values$/);
  assert.throws(() => w.core.flush(t), /\[xtr\] flush: "todos" is not saved: the native module "Xtr" was built with an older version/);
  assert.throws(() => w.core.persist(new w.Todos(), { name: 'todos' }), /another store is already saved as "todos"/);
});

// ---- Nothing is left unsaved ----

test('what a subscriber writes during the notice of the load is saved', () => {
  const w = world({ disk: saved() });
  const t = new w.Todos();
  w.core.subscribe(t, (s: any) => s.count, () => t.rename('normalized'));
  w.core.persist(t, { name: 'todos' });
  assert.equal(t.title, 'normalized');
  tick(1000);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.title, 'normalized');
});

test('what the store did before persist is saved, also when the file could not be read; flush always leaves the file', () => {
  const w = withFile(new Uint8Array([1, 2, 3]).buffer);
  const t = new w.Todos();
  t.add('before');
  w.core.persist(t, { name: 'todos' });
  w.core.flush(t);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.deepEqual([u.count, u.textOf(1)], [1, 'before']);
  // A file kept aside is replaced by the store's state 1 s later, without any change.
  const x = withFile(new Uint8Array([4]).buffer);
  const log = writes(x);
  x.core.persist(new x.Todos(), { name: 'todos' });
  tick(1000);
  assert.deepEqual(log, [[1000, 'todos']]);
  // No file and no change: flush writes the constructor's state.
  const y = world();
  const p = new y.Prefs();
  y.core.persist(p, { name: 'prefs' });
  y.core.flush(p);
  assert.notEqual(y.files.read('prefs'), null);
});

test('going to the background less than 1 s after a failed write writes again', () => {
  const w = world();
  const log = writes(w);
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  w.files.failWrites('disk full');
  t.add('a');
  tick(1000); // fails; its check is 1 s away
  w.files.failWrites(null);
  w.core.__persistBackground();
  assert.equal(log.length, 2);
  assert.equal(logs.length, 1); // the failure, reported when it was found
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.textOf(1), 'a');
});

/**
 * A store class with a native save and load of its own (as the Release wrapper gives one): `load` returns `cause`, the
 * twin's shape is { title: 'string' }.
 */
function nativeClass(w: World, cause: number, load = function (): number { return cause; }): any {
  const fmt = w.fmt;
  class Native extends w.core.Store {}
  w.core.__storeClass(Native, {}, [[['#title', 'string']], 1]);
  const save = function (name: string) { return w.files.write(name, fmt.encode({ title: 'string' }, { title: 'x' })); };
  Object.defineProperty(Native, Symbol.for('xtr.native'), { value: [save, load] });
  return Native;
}

test('native code and a stale JavaScript shape disagree: the native cause stands, without old data, and the file is kept', () => {
  const w = world();
  const file = w.fmt.encode({ title: 'string' }, { title: 'old' }); // the twin reads it well
  w.files.write('n', file);
  const aside = kept(w);
  const Native = nativeClass(w, 2);
  let got: unknown[] = [];
  w.core.persist(new Native(), { name: 'n', onMismatch: (p: any, old: unknown) => { got = [p.kind, p.detail, old]; } });
  assert.deepEqual(got, ['incompatible', "the native code reads it as incompatible, and this module's JavaScript as readable: its text may be stale (clear Metro's cache)", undefined]);
  assert.deepEqual(aside, [['n.old', new Uint8Array(file)]]);
  // The twin finds another cause than native code: the native one stands as well.
  w.files.write('m', new Uint8Array([1]).buffer);
  w.core.persist(new (nativeClass(w, 3))(), { name: 'm', onMismatch: (p: any, old: unknown) => { got = [p.kind, p.detail, old]; } });
  assert.deepEqual(got, ['newer', "the native code reads it as newer, and this module's JavaScript as damaged: its text may be stale (clear Metro's cache)", undefined]);
});

test('a result of native code outside its causes: one error, the file is left as it is, and the store is not saved', () => {
  const w = world();
  const file = new Uint8Array([7, 7]);
  w.files.write('n', file.buffer);
  const log = writes(w);
  const s = new (nativeClass(w, 7))();
  w.core.persist(s, { name: 'n' });
  assert.deepEqual(logs, ['error [xtr] persist: the native code of the store read the file "n" with a result it should not give (7): its JavaScript and its native code may come from different versions of xtrjs (rebuild the app); the file is left as it is, and the store "n" is not saved until the app starts again']);
  assert.throws(() => w.core.flush(s), /^Error: \[xtr\] flush: "n" is not saved: the file could not be read$/);
  assert.deepEqual([new Uint8Array(w.files.read('n')), log], [file, []]);
});

test('a change after a save, then the check of that save, then flush: flush writes the change', () => {
  const w = world();
  const log = writes(w);
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  t.add('a');
  tick(1000); // the save of 'a' starts; its result is checked 1 s later
  tick(500);
  t.add('b'); // a change while that check is pending: the store is not clean after it
  tick(500); // the check: the save of 'a' succeeded, but 'b' is not on disk
  assert.deepEqual(log, [[1000, 'todos']]);
  w.core.flush(t);
  assert.deepEqual(log, [[1000, 'todos'], [2000, 'todos']]);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.size, 2);
});

test('a store file past 4 GiB: the same message as native code, reported, and thrown by flush', () => {
  const w = world();
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  const encode = w.fmt.encode;
  w.fmt.encode = () => { throw new RangeError('[xtr] persist: the store file would be larger than 4 GiB'); };
  try {
    t.add('a');
    tick(1000);
    assert.deepEqual(logs, ['error [xtr] could not write "todos": the store file would be larger than 4 GiB (persist tries again with the next change, when the app leaves the foreground, or with flush)']);
    assert.throws(() => w.core.flush(t), /^Error: \[xtr\] could not write "todos": the store file would be larger than 4 GiB$/);
  } finally {
    w.fmt.encode = encode;
  }
});

test('a file that exists but cannot be read: one error, the file is left as it is, nothing is saved this run, and flush throws why', () => {
  const w = world();
  w.files.write('todos', w.fmt.encode({ title: 'string' }, { title: 'x' }));
  const log = writes(w);
  const read = w.files.read;
  w.files.read = () => { throw new Error('[xtr] could not read "todos": Operation not permitted (errno 1)'); };
  const t = new w.Todos();
  t.rename('before');
  w.core.persist(t, { name: 'todos', onMismatch: () => assert.fail('not a mismatch') });
  assert.deepEqual(logs, ['error [xtr] could not read "todos": Operation not permitted (errno 1); the file is left as it is, and the store "todos" is not saved until the app starts again']);
  t.rename('after');
  tick(10_000);
  w.core.__persistBackground();
  assert.deepEqual(log, []);
  assert.throws(() => w.core.flush(t), /^Error: \[xtr\] flush: "todos" is not saved: the file could not be read$/);
  assert.equal(t.title, 'after');
  assert.equal(logs.length, 1);
  w.files.read = read;
  assert.ok(w.files.read('todos') !== null);
});

test('any error out of the native load is the same: the store is not saved, and the app starts', () => {
  const w = world();
  w.files.write('n', new Uint8Array([1]).buffer);
  const s = new (nativeClass(w, 0, () => { throw new Error('[xtr] Rust panic: index out of bounds'); }))();
  w.core.persist(s, { name: 'n' });
  assert.deepEqual(logs, ['error [xtr] Rust panic: index out of bounds; the file is left as it is, and the store "n" is not saved until the app starts again']);
  assert.throws(() => w.core.flush(s), /is not saved: the file could not be read$/);
});

test('in a web page, one warning that the files are in memory; none in Node or with jsdom', () => {
  const vm = require('node:vm');
  const warns: string[] = [];
  const ctx = vm.createContext({ window: {}, document: {}, console: { warn: (...a: unknown[]) => warns.push(a.join(' ')), error: () => {} }, setTimeout, clearTimeout });
  delete require.cache[join(STORE, 'files.cjs')];
  const module = { exports: {} as any };
  vm.runInContext(`(function (module, exports, require) {${readFileSync(join(STORE, 'index.cjs'), 'utf8')}\n})`, ctx)(module, module.exports, (x: string) => require(x.startsWith('./') ? join(STORE, x) : x));
  const p = { exports: {} as any };
  vm.runInContext(`(function (module, exports, require) {${readFileSync(join(STORE, 'persist.cjs'), 'utf8')}\n})`, ctx)(p, p.exports, (x: string) => (x === './index.cjs' ? module.exports : require(x.startsWith('./') ? join(STORE, x) : x)));
  const core = { ...module.exports, ...p.exports };
  const m = { exports: {} as Record<string, any> };
  new Function('require', 'module', 'exports', compiled(SOURCE))((x: string) => (x === 'xtrjs/store' ? module.exports : require(x)), m, m.exports);
  core.persist(new m.exports.Todos(), { name: 'todos' });
  core.persist(new m.exports.Prefs(), { name: 'prefs' });
  assert.deepEqual(warns, ['[xtr] persist: in a web page xtrjs keeps the files of stores in memory, not on disk: "todos" starts with its constructor\'s values every time the page loads']);
  // jsdom: a window and a document over Node.
  (globalThis as any).window = {};
  (globalThis as any).document = {};
  try {
    const w = world();
    w.core.persist(new w.Todos(), { name: 'todos' });
    assert.deepEqual(logs, []);
  } finally {
    delete (globalThis as any).window;
    delete (globalThis as any).document;
  }
});

// ---- Random sequences (fixed seeds) ----

/**
 * Native-like files over memoryFiles(): writes queue and end only when `step()`, `drain()`, read, keep or wait run them,
 * a queued write of a name is replaced by a newer one, and `setFail` makes the writes queued from then on fail.
 */
function queuedFiles() {
  const mem = require(join(STORE, 'files.cjs')).memoryFiles();
  const disk = new Map<string, ArrayBuffer>(), names = new Map<string, any>(), queue: any[] = [];
  let seq = 0, failing: string | null = null;
  const slot = (n: string) => {
    let x = names.get(n);
    if (!x) names.set(n, (x = { slot: names.size, ok: 0, failure: '', unreported: null }));
    return x;
  };
  const run = (job: any) => {
    const x = slot(job.name);
    if (job.fail) x.unreported = x.failure = `[xtr] could not write "${job.name}": ${job.fail}`;
    else { disk.set(job.name, job.body); x.ok = Math.max(x.ok, job.seq); x.unreported = null; }
  };
  const drain = (name?: string) => {
    for (let i = 0; i < queue.length; ) if (name === undefined || queue[i].name === name) run(queue.splice(i, 1)[0]); else i++;
  };
  return Object.assign({}, mem, {
    kind: 'native',
    disk,
    read(name: string) { drain(name); const b = disk.get(name); return b === undefined ? null : b.slice(0); },
    write(name: string, body: ArrayBuffer) {
      const x = slot(name), job = queue.find((j) => j.name === name);
      seq++;
      if (job) Object.assign(job, { body: body.slice(0), seq, fail: failing });
      else queue.push({ name, body: body.slice(0), seq, fail: failing });
      return seq * 65536 + x.slot;
    },
    wait(t: number) {
      const name = [...names.entries()].find(([, x]) => x.slot === t % 65536)![0];
      drain(name);
      if (slot(name).ok < Math.floor(t / 65536)) throw new Error(slot(name).failure);
    },
    failed(name: string) { const x = names.get(name); if (!x) return null; const e = x.unreported; x.unreported = null; return e; },
    keep(name: string) { drain(name); disk.set(`${name}.old`, disk.get(name)!); disk.delete(name); return `${name}.old`; },
    step() { if (queue.length) run(queue.shift()); },
    drain() { drain(); },
    setFail(m: string | null) { failing = m; },
  });
}

test('random sequences: after flush the file is the store, and no change is ever left without a save', () => {
  mock.timers.reset();
  let NOW = 0, id = 0, timers: any[] = [];
  const saved = { now: Date.now, set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  Date.now = () => NOW;
  (globalThis as any).setTimeout = (f: () => void, ms: number) => { const t = { at: NOW + ms, f, id: ++id, unref() {} }; timers.push(t); return t; };
  (globalThis as any).clearTimeout = (t: any) => { timers = timers.filter((x) => x !== t); };
  const run = (ms: number) => {
    const end = NOW + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      if (!timers.length || timers[0].at > end) break;
      const t = timers.shift();
      NOW = t.at;
      t.f();
    }
    NOW = end;
  };
  const problems: string[] = [];
  try {
    for (let seed = 1; seed <= 400 && problems.length < 3; seed++) {
      let x = seed;
      const r = () => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff), x / 0x7fffffff);
      NOW = 0;
      timers = [];
      const fake = queuedFiles();
      (globalThis as any).__turboModuleProxy = (n: string) => (n === 'Xtr' ? { files: () => fake } : null);
      (globalThis as any).__DEV__ = true;
      const w = world();
      const shape = w.core.__storePersist(new w.Todos()).shape;
      const onDisk = () => {
        const b = fake.disk.get('todos');
        if (b === undefined) return 'none';
        const d = w.fmt.decode(shape, b.slice(0));
        if (d.ok === undefined) return d.cause;
        const o = d.ok as any, out = [o.count, o.todos.size, o.title];
        for (let i = 1; i <= o.count; i++) out.push(o.todos.get(i)?.text ?? '');
        return JSON.stringify(out);
      };
      const now = (t: any) => {
        const out = [t.count, t.size, t.title];
        for (let i = 1; i <= t.count; i++) out.push(t.textOf(i));
        return JSON.stringify(out);
      };
      const trace: string[] = [];
      let failed = false;
      // The first run, with a file left by an earlier one, or one that cannot be read.
      const start = r();
      if (start < 0.2) fake.disk.set('todos', new Uint8Array([1, 2, 3]).buffer);
      else if (start < 0.5) { const o = new w.Todos(); o.add('earlier'); fake.disk.set('todos', w.fmt.encode(shape, w.core.__storePersist(o).read(o))); }
      const make = () => {
        const t = new w.Todos();
        if (r() < 0.5) { t.add('before'); trace.push('before'); }
        // A subscriber that writes a saved field in the notices: of the load, and of actions.
        if (r() < 0.5) w.core.subscribe(t, (s: any) => s.count, (v: number) => { if (v % 2 === 0 && t.title !== `even ${v}`) t.rename(`even ${v}`); });
        const onMismatch = r() < 0.5 ? (p: any) => { t.rename(`mismatch ${p.kind}`); } : undefined;
        w.core.persist(t, { name: 'todos', onMismatch });
        return t;
      };
      let t = make();
      for (let i = 0; i < 60; i++) {
        const k = r();
        if (k < 0.22) { t.add(`a${i}`); trace.push('add'); }
        else if (k < 0.3) { t.rename(`r${i}`); trace.push('rename'); }
        else if (k < 0.34) { t.hover(i); trace.push('hover'); }
        else if (k < 0.52) { const ms = Math.floor(r() * 3000); run(ms); trace.push(`tick ${ms}`); }
        else if (k < 0.6) { fake.step(); trace.push('step'); }
        else if (k < 0.7) {
          trace.push('flush');
          try {
            w.core.flush(t);
            if (onDisk() !== now(t)) problems.push(`seed ${seed}: after flush, ${onDisk()} on disk, ${now(t)} in the store; ${trace.join(', ')}`);
          } catch { trace.push('(threw)'); }
        }
        else if (k < 0.77) { w.core.__persistBackground(); trace.push('background'); }
        else if (k < 0.85) { const f = r() < 0.5 ? 'full' : null; if (f) failed = true; fake.setFail(f); trace.push(`fail ${f}`); }
        else if (k < 0.92) { fake.drain(); trace.push('drain'); }
        else { t = make(); trace.push('replaced'); } // Fast Refresh
      }
      // No failure left, no change: every change made has a save on its way, or the background writes it.
      fake.setFail(null);
      fake.drain();
      run(20_000);
      fake.drain();
      if (!failed && onDisk() !== now(t)) problems.push(`seed ${seed}: without a failure, ${onDisk()} on disk, ${now(t)} in the store; ${trace.join(', ')}`);
      w.core.__persistBackground();
      fake.drain();
      run(2000);
      if (onDisk() !== now(t)) problems.push(`seed ${seed}: at the end, ${onDisk()} on disk, ${now(t)} in the store; ${trace.join(', ')}`);
      delete (globalThis as any).__turboModuleProxy;
    }
  } finally {
    Date.now = saved.now;
    globalThis.setTimeout = saved.set;
    globalThis.clearTimeout = saved.clear;
    delete (globalThis as any).__turboModuleProxy;
    delete require.cache[join(STORE, 'files.cjs')];
  }
  assert.deepEqual(problems, []);
});

// ---- Where persist is called ----

test('persist inside an action: the load joins its one notice', () => {
  const w = world({ disk: saved() });
  const t = new w.Todos();
  const seen: unknown[] = [];
  w.core.subscribe(t, (s: any) => [s.count, s.title], (v: unknown) => seen.push(v));
  const setup = w.core.__storeFunction((s: any) => {
    w.core.persist(s, { name: 'todos' });
    s.rename(`${s.title}!`);
  }, [0]);
  setup(t);
  assert.deepEqual(seen, [[2, 'home!']]);
});

test('persist inside a notice: the load is one more round of that notice', () => {
  const w = world({ disk: saved() });
  const t = new w.Todos();
  const seen: unknown[] = [];
  w.core.subscribe(t, (s: any) => s.count, (v: unknown) => {
    seen.push(v);
    if (seen.length === 1) w.core.persist(t, { name: 'todos' });
  });
  t.add('x');
  assert.deepEqual(seen, [1, 2]);
});

test('persist inside a selector throws: a selector only reads', () => {
  const w = world();
  const t = new w.Todos();
  assert.throws(() => w.core.subscribe(t, (s: any) => w.core.persist(s, { name: 'todos' }), () => {}), /\[xtr\] persist: a selector only reads: create each persisted store once, at the top level of a module/);
  w.core.persist(t, { name: 'todos' }); // nothing was registered
});

test('persist during a render: the first render already has the loaded state, with no warning from React', () => {
  const w = world({ disk: saved() });
  const React = require('react');
  const TestRenderer = require('react-test-renderer');
  const { useStore } = require('../packages/xtrjs/react/index.cjs');
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const renders: string[] = [];
  function App() {
    const [t] = React.useState(() => {
      const s = new w.Todos();
      w.core.persist(s, { name: 'todos' });
      return s;
    });
    const title = useStore(t, (s: any) => s.title);
    renders.push(title);
    return title;
  }
  let r: any;
  React.act(() => { r = TestRenderer.create(React.createElement(App)); });
  assert.deepEqual(renders, ['home']);
  React.act(() => r.unmount());
  assert.deepEqual(logs.filter((l) => !/react-test-renderer is deprecated/.test(l)), []);
});

test('persist in a render under StrictMode with __DEV__: the second call replaces the store React keeps, and the warning says so', () => {
  (globalThis as any).__DEV__ = true;
  const w = world({ disk: saved() });
  const log = writes(w);
  const React = require('react');
  const TestRenderer = require('react-test-renderer');
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  let kept: any;
  function App() {
    const [t] = React.useState(() => {
      const s = new w.Todos();
      w.core.persist(s, { name: 'todos' });
      return s;
    });
    kept = t;
    return t.title;
  }
  let r: any;
  React.act(() => { r = TestRenderer.create(React.createElement(React.StrictMode, null, React.createElement(App))); });
  assert.equal(r.toJSON(), 'home');
  const warnings = logs.filter((l) => l.startsWith('warn '));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /in Release it is an error\. Create each persisted store once, at the top level of a module \(not inside a component\), with a name of its own: in development, React's StrictMode runs a component's code twice and keeps the first store$/);
  assert.deepEqual(log, [[0, 'todos']]); // the first store, written before the second one loads
  kept.rename('lost in development');
  tick(10_000);
  assert.equal(log.length, 1);
  React.act(() => r.unmount());
});

// ---- Cost and timers ----

test('a store that is not persisted creates no timer and calls nothing of persist', () => {
  delete require.cache[require.resolve('xtrjs/store/lifecycle')]; // loaded by another test's native-like files
  const w = world();
  let timers = 0;
  const set = globalThis.setTimeout;
  (globalThis as any).setTimeout = (...a: any[]) => { timers++; return (set as any)(...a); };
  try {
    const t = new w.Todos();
    for (let i = 0; i < 1000; i++) t.add('x');
    tick(10_000);
    assert.equal(timers, 0);
    w.core.persist(new w.Prefs(), { name: 'prefs' });
    for (let i = 0; i < 1000; i++) t.add('x');
    assert.equal(timers, 0);
  } finally {
    globalThis.setTimeout = set;
  }
  assert.equal(require.cache[require.resolve('xtrjs/store/lifecycle')], undefined); // in memory: no lifecycle
});

/** Runs `body` in a new Node process (real timers), after the fixture as Debug compiles it; its output. */
function child(body: string, args: string[] = [], env: Record<string, string> = {}): { out: string; ms: number } {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-persist-'));
  writeFileSync(join(dir, 'fixture.cjs'), compiled(SOURCE).replaceAll("require(\"xtrjs/store\")", `require(${JSON.stringify(join(STORE, 'index.cjs'))})`));
  writeFileSync(join(dir, 'main.cjs'), `const core = { ...require(${JSON.stringify(join(STORE, 'index.cjs'))}), ...require(${JSON.stringify(join(STORE, 'persist.cjs'))}) };\nconst { Todos, Prefs } = require('./fixture.cjs');\n${body}\n`);
  const start = Date.now();
  const r = spawnSync(process.execPath, [...args, join(dir, 'main.cjs')], { encoding: 'utf8', env: { ...process.env, ...env }, cwd: dir });
  const ms = Date.now() - start;
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { out: r.stdout + r.stderr, ms };
}

test('the timers of persist never keep Node alive', () => {
  mock.timers.reset();
  const { out, ms } = child(`
    const files = require(${JSON.stringify(join(STORE, 'files.cjs'))}).files();
    const t = new Todos(), p = new Prefs();
    core.persist(t, { name: 'todos' });
    core.persist(p, { name: 'prefs' });
    t.add('a'); // a save in 1 s
    files.failWrites('disk full');
    p.setTheme('dark');
    core.__persistBackground(); // a failed write, whose result is asked for in 1 s
  `);
  assert.equal(out, '');
  assert.ok(ms < 900, `${ms} ms`);
});

test('a persisted store lives until the runtime ends, also with no reference to it; a replaced one is collected', () => {
  mock.timers.reset();
  const { out } = child(`
    const files = require(${JSON.stringify(join(STORE, 'files.cjs'))}).files();
    (function () { const t = new Todos(); core.persist(t, { name: 'todos' }); t.add('kept'); })();
    globalThis.__DEV__ = true;
    console.warn = () => {};
    let old = new Prefs();
    core.persist(old, { name: 'prefs' });
    const ref = new WeakRef(old);
    old = null;
    core.persist(new Prefs(), { name: 'prefs' });
    setTimeout(() => {
      gc();
      setTimeout(() => {
        gc();
        console.log(files.read('todos') !== null, ref.deref() === undefined);
      }, 50);
    }, 1200);
  `, ['--expose-gc']);
  assert.equal(out, 'true true\n');
});

// ---- The background (React Native) ----

test('in React Native the first persist adds one listener: going to the background or inactive saves at once', () => {
  mock.timers.reset();
  const fake = mkdtempSync(join(tmpdir(), 'xtr-rn-'));
  mkdirSync(join(fake, 'react-native'));
  writeFileSync(join(fake, 'react-native/index.js'), `
    console.log('react-native loaded');
    const listeners = [];
    module.exports = { AppState: { addEventListener(type, f) { listeners.push([type, f]); return { remove() {} }; } }, listeners };
  `);
  const { out } = child(`
    const F = require(${JSON.stringify(join(STORE, 'files.cjs'))});
    const disk = Object.assign(F.memoryFiles(), { kind: 'native' });
    globalThis.__turboModuleProxy = (name) => (name === 'Xtr' ? { files: () => disk } : null);
    console.log('imported');
    const t = new Todos(), p = new Prefs();
    core.persist(t, { name: 'todos' });
    core.persist(p, { name: 'prefs' });
    const rn = require('react-native');
    console.log(rn.listeners.length, rn.listeners[0][0]);
    t.add('a');
    p.setTheme('dark');
    rn.listeners[0][1]('background');
    console.log(disk.read('todos') !== null, disk.read('prefs') !== null);
    t.add('b');
    rn.listeners[0][1]('inactive');
    console.log(new Uint8Array(disk.read('todos')).length > 0);
    rn.listeners[0][1]('active');
  `, ['--conditions=react-native'], { NODE_PATH: fake });
  assert.equal(out, 'imported\nreact-native loaded\n1 change\ntrue true\ntrue\n');
});

test('xtrjs/store/lifecycle: react-native under the react-native condition, a module without it elsewhere', () => {
  const at = (conditions: string[]) => {
    const r = spawnSync(process.execPath, [...conditions, '-p', "require.resolve('xtrjs/store/lifecycle')"], { cwd: STORE, encoding: 'utf8' });
    return r.stdout.trim();
  };
  assert.equal(at(['--conditions=react-native']), join(STORE, 'lifecycle.native.cjs'));
  assert.equal(at([]), join(STORE, 'lifecycle.cjs'));
  assert.doesNotMatch(readFileSync(join(STORE, 'lifecycle.cjs'), 'utf8'), /react-native'\)/);
  assert.doesNotMatch(readFileSync(join(STORE, 'index.cjs'), 'utf8'), /require\('react-native'\)/);
  assert.doesNotMatch(readFileSync(join(STORE, 'persist.cjs'), 'utf8'), /require\('react-native'\)/);
});

// ---- erase() ----

/** Whether `name` has no kept file left in `w`: keep() then takes the first one. */
function noKept(w: World, name: string): boolean {
  w.files.wait(w.files.write(name, new ArrayBuffer(1)));
  const as = w.files.keep(name);
  w.files.wait(w.files.remove(name));
  return as === `${name}.old`;
}

test('erase removes the file and the kept ones, keeps the state, notifies nobody, and the next change saves again', () => {
  const w = olderFile(); // a file kept aside, then the store written
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos', onMismatch: (_p: any, old: any) => t.rename(old.title) });
  let notices = 0;
  w.core.subscribe(t, (s: any) => [s.title, s.size], () => notices++);
  assert.ok(w.files.read('todos') !== null);
  w.core.erase(t);
  assert.equal(w.files.read('todos'), null);
  assert.ok(noKept(w, 'todos'));
  assert.deepEqual([t.title, notices], ['home', 0]);
  const log = writes(w);
  tick(10_000);
  w.core.__persistBackground();
  assert.deepEqual(log, []); // nothing changed since: nothing is written by itself
  t.add('tea');
  tick(1000);
  assert.deepEqual(log, [[11_000, 'todos']]);
  w.core.erase(t);
  // After it the store counts as saved: flush, the background and a Fast Refresh replacement write nothing.
  w.core.flush(t);
  w.core.__persistBackground();
  (globalThis as any).__DEV__ = true;
  w.core.persist(new w.Todos(), { name: 'todos' });
  tick(10_000);
  assert.deepEqual([log.slice(1), w.files.read('todos')], [[], null]);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.equal(u.size, 0);
});

test('after an erase, the next change saves as usual, and flush writes it', () => {
  const w = world();
  const log = writes(w);
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  t.add('milk');
  w.core.flush(t);
  w.core.erase(t);
  w.core.flush(t);
  assert.equal(w.files.read('todos'), null);
  t.add('tea');
  tick(1000);
  assert.equal(log.length, 2);
  w.core.erase(t);
  t.rename('home');
  w.core.flush(t);
  assert.equal(log.length, 3);
  const again = world({ disk: w });
  const u = new again.Todos();
  again.core.persist(u, { name: 'todos' });
  assert.deepEqual([u.title, u.textOf(1)], ['home', 'milk']);
});

test('reset then erase leaves nothing on disk: the pending save is cancelled; also after a failed write, and with no file', () => {
  const w = world();
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  w.core.erase(t); // nothing there yet
  t.add('milk');
  w.core.flush(t);
  t.rename('signed out');
  w.core.erase(t);
  tick(10_000);
  w.core.__persistBackground();
  assert.equal(w.files.read('todos'), null);
  // A write that failed: erase still removes, and what failed is not written later.
  w.files.failWrites('disk full');
  t.add('x');
  tick(2000); // the save, then its check
  assert.equal(logs.length, 1);
  w.files.failWrites(null);
  w.core.erase(t);
  tick(10_000);
  w.core.__persistBackground();
  assert.equal(w.files.read('todos'), null);
  assert.equal(logs.length, 1);
});

test('erase inside an action, from a subscriber and from onMismatch', () => {
  // Inside an action: everything the action changes, before or after the call, is saved 1 s after the action ends.
  for (const after of [true, false]) {
    const w = world();
    const log = writes(w);
    const t = new w.Todos();
    w.core.persist(t, { name: 'todos' });
    const signOut = w.core.__storeFunction((s: any) => { s.rename('before'); w.core.erase(s); if (after) s.add('after'); }, [0]);
    signOut(t);
    tick(1000);
    assert.deepEqual(log.map((l) => l[1]), ['todos']);
    const again = world({ disk: w });
    const u = new again.Todos();
    again.core.persist(u, { name: 'todos' });
    assert.deepEqual([u.title, u.size], ['before', after ? 1 : 0]);
  }
  // From a subscriber, during the notice of the action that changed the store: that change is not saved.
  const x = world();
  const xlog = writes(x);
  const u = new x.Todos();
  x.core.persist(u, { name: 'todos' });
  x.core.subscribe(u, (s: any) => s.title, (v: string) => { if (v === 'signed out') x.core.erase(u); });
  u.rename('signed out');
  tick(10_000);
  assert.deepEqual(xlog, []);
  // From onMismatch: the kept file is removed too, and nothing is rescued.
  const y = olderFile();
  const ylog = writes(y);
  const v = new y.Todos();
  y.core.persist(v, { name: 'todos', onMismatch: () => y.core.erase(v) });
  tick(10_000);
  assert.deepEqual([ylog, y.files.read('todos')], [[], null]);
  assert.ok(noKept(y, 'todos'));
});

test('erase after a file that could not be read or kept aside: it is removed, and the store is saved from then on', () => {
  const w = world();
  w.files.write('todos', w.fmt.encode({ title: 'string' }, { title: 'x' }));
  const read = w.files.read;
  w.files.read = () => { throw new Error('[xtr] could not read "todos": Operation not permitted (errno 1)'); };
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  w.files.read = read;
  w.core.erase(t);
  assert.equal(w.files.read('todos'), null);
  t.add('milk');
  tick(1000);
  assert.ok(w.files.read('todos') !== null);
  // Could not be kept aside.
  const x = world();
  x.files.write('todos', new Uint8Array([1, 2, 3]).buffer);
  x.files.keep = () => { throw new Error('[xtr] could not keep "todos" aside: Permission denied (errno 13)'); };
  const u = new x.Todos();
  x.core.persist(u, { name: 'todos' });
  assert.throws(() => x.core.flush(u), /could not be kept aside$/);
  x.core.erase(u);
  u.add('tea');
  x.core.flush(u);
  const again = world({ disk: x });
  const z = new again.Todos();
  again.core.persist(z, { name: 'todos' });
  assert.equal(z.textOf(1), 'tea');
});

test('erase: the errors of flush, a binary without remove, and a removal that fails keeps what was not saved', () => {
  const w = world();
  const Plain = class extends w.core.Store {};
  assert.throws(() => w.core.erase(new Plain()), /^Error: \[xtr\] erase: this store is not saved: call persist\(store, \{ name \}\) first$/);
  (globalThis as any).__DEV__ = true;
  const t = new w.Todos();
  w.core.persist(t, { name: 'todos' });
  w.core.persist(new w.Todos(), { name: 'todos' });
  assert.throws(() => w.core.erase(t), /^Error: \[xtr\] erase: "todos" is not saved: another store took its name$/);
  const x = world();
  const old = new x.Todos();
  const remove = x.files.remove;
  x.files.remove = undefined;
  x.core.persist(old, { name: 'todos' });
  assert.throws(() => x.core.erase(old), /^Error: \[xtr\] erase: the native module "Xtr" was built with an older version of xtrjs, without erase: rebuild the app \(Xcode or Gradle\)$/);
  x.files.remove = () => { throw new Error('[xtr] could not erase "todos": Input/output error (errno 5)'); };
  old.add('milk');
  assert.throws(() => x.core.erase(old), /^Error: \[xtr\] could not erase "todos": Input\/output error \(errno 5\)$/);
  x.files.remove = remove;
  tick(1000);
  assert.ok(x.files.read('todos') !== null, 'the change is saved as before');
  // A removal that failed halfway (the file gone, then an error), with nothing unsaved: flush writes the store again.
  x.core.flush(old);
  x.files.remove = (name: string) => {
    remove.call(x.files, name);
    throw new Error('[xtr] could not erase "todos": Input/output error (errno 5)');
  };
  assert.throws(() => x.core.erase(old), /could not erase/);
  x.files.remove = remove;
  x.core.flush(old);
  assert.ok(x.files.read('todos') !== null, 'flush returned with the file on disk');
});

// ---- Release: the native class and the twin through the real bridge ----

/** The modules (J: Debug, N: Release), the core's own modules for its require(), console, a fake clock and the files. */
function bridgeScript(build: 'J' | 'N', body: string): string {
  const mod = (f: string) => `function (module, exports, require) {\n${readFileSync(join(STORE, f), 'utf8')}\n}`;
  return `${linked([FIXTURE])}
const M = ${build}['store-saved'];
const SOURCES = { './files.cjs': ${mod('files.cjs')}, './format.cjs': ${mod('format.cjs')}, './bytes.cjs': ${mod('bytes.cjs')}, './persist.cjs': ${mod('persist.cjs')} };
const LOADED = { './index.cjs': { exports: store } }; // xtrjs/store/persist requires the core as ./index.cjs
let listener = null;
globalThis.require = function (s) {
  if (s === 'xtrjs/store/lifecycle') return function (f) { listener = f; };
  if (LOADED[s]) return LOADED[s].exports;
  const module = { exports: {} };
  LOADED[s] = module;
  SOURCES[s](module, module.exports, globalThis.require);
  return module.exports;
};
// xtrjs/store and xtrjs/store/persist, as one object.
const core = Object.assign({}, store, globalThis.require('./persist.cjs'));
globalThis.nativeModuleProxy = { Xtr: { files: function () { return files; } } };
globalThis.console = { warn: function () { print('warn', Array.prototype.join.call(arguments, ' ')); }, error: function () { print('error', Array.prototype.join.call(arguments, ' ')); }, log: print };
let NOW = 0, seq = 0;
const timers = [];
Date.now = function () { return NOW; };
globalThis.setTimeout = function (f, ms) { const t = { at: NOW + ms, f: f, id: ++seq }; timers.push(t); return t; };
globalThis.clearTimeout = function (t) { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
function tick(ms) {
  const end = NOW + ms;
  for (;;) {
    timers.sort(function (a, b) { return a.at - b.at || a.id - b.id; });
    const t = timers[0];
    if (t === undefined || t.at > end) break;
    timers.shift();
    NOW = t.at;
    t.f();
  }
  NOW = end;
}
const fmt = globalThis.require('./format.cjs');
function attempt(f) { try { f(); return 'ok'; } catch (e) { return e.message; } }
${body}
done();
`;
}

/** Runs one script per runtime, in order, in one process whose files live in `dir`. */
function runtimes(version: string, dir: string, scripts: string[]): string {
  const bin = runner(FIXTURE, version, { files: true });
  const sdir = mkdtempSync(join(tmpdir(), 'xtr-persist-js-'));
  const paths = scripts.map((s, i) => {
    const p = join(sdir, `s${i}.js`);
    writeFileSync(p, s);
    return p;
  });
  const r = spawnSync(bin, paths, { encoding: 'utf8', env: { ...process.env, XTR_FILES_DIR: dir } });
  if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  return r.stdout;
}

// The first run: every way to save, and every kind of file that cannot be read. The second: what was saved.
const FIRST = `
const t = new M.Todos();
print('fresh', attempt(function () { core.persist(t, { name: 'todos' }); }), t.count);
t.add('milk'); t.add('eggs'); t.rename('home'); t.hover(2);
tick(999); print('at 999', files.read('todos') === null);
tick(1); print('at 1000', files.read('todos') !== null);
t.add('bread');
print('flush', attempt(function () { core.flush(t); }), files.read('todos') !== null);
const p = new M.Prefs();
core.persist(p, { name: 'prefs' });
p.setTheme('dark');
listener('background');
print('background', files.read('prefs') !== null);
print('invalid', attempt(function () { core.persist(new M.Todos(), { name: 'a b' }); }));
print('twice', attempt(function () { core.persist(new M.Prefs(), { name: 'TODOS' }); }));
files.write('broken', new Uint8Array([1, 2, 3]).buffer);
const b = new M.Todos();
core.persist(b, { name: 'broken', onMismatch: function (problem, old) { print('broken', problem.kind, problem.keptAs, problem.detail, old, files.read('broken')); } });
const shape = Object.assign({}, core.__storePersist(new M.Todos()).shape, { count: 'string' });
files.write('older', fmt.encode(shape, { todos: [{ id: 1, text: 'tea', done: true }], title: 'old', count: '+' }, files));
const o = new M.Todos();
core.persist(o, { name: 'older', onMismatch: function (problem, old) { print('older', problem.kind, problem.keptAs, problem.detail, JSON.stringify(old)); o.rename(old.title); } });
tick(1000);
const v2 = new Uint8Array(files.read('todos')); v2[8] = 2;
files.write('newer', v2.buffer);
core.persist(new M.Todos(), { name: 'newer' });
`;
const SECOND = `
const t = new M.Todos(), p = new M.Prefs(), o = new M.Todos();
core.persist(t, { name: 'todos' }); core.persist(p, { name: 'prefs' }); core.persist(o, { name: 'older' });
print('loaded', t.count, t.size, t.title, t.textOf(1), t.textOf(3), t.hovered, p.theme, o.title);
`;

for (const v of VERSIONS) {
  test(`Hermes ${v}, Release: the native class and the twin save, load and report alike, and read each other's files`, { skip: hermes(v) ? false : `Hermes ${v} is not installed` }, (t) => {
    const out: Record<string, string> = {};
    for (const [a, b] of [['J', 'J'], ['N', 'N'], ['J', 'N'], ['N', 'J']] as const) {
      const dir = mkdtempSync(join(tmpdir(), 'xtr-persist-files-'));
      out[a + b] = runtimes(v, dir, [bridgeScript(a, FIRST), bridgeScript(b, SECOND)]);
      for (const f of ['broken.old', 'older.old', 'newer.old']) assert.ok(existsSync(join(dir, f)), `${a + b}: ${f}`);
    }
    assert.match(out.NN, /^fresh ok 0\nat 999 true\nat 1000 true\nflush ok true\nbackground true\ninvalid \[xtr\] invalid file name "a b": .*\ntwice \[xtr\] persist: another store is already saved as "todos".*\nbroken damaged broken.old .+ undefined null\nolder incompatible older.old count: string in the file, i32 in the app \{"todos":\[\{"id":1,"text":"tea","done":true\}\],"title":"old","count":"\+"\}\nwarn \[xtr\] persist: the file "newer" was made by a newer version of the app .*\n=== runtime 2\nloaded 3 3 home milk bread -1 dark old\n$/);
    // N is really the native class, with Rust's save and load; J the twin.
    const which = (b: 'J' | 'N') => runtimes(v, mkdtempSync(join(tmpdir(), 'xtr-persist-files-')), [bridgeScript(b, "print(typeof core.__storePersist(new M.Todos()).save, typeof core.__storePersist(new M.Todos()).read, M.__xtrN === true);")]);
    assert.equal(which('N'), 'function undefined true\n');
    assert.equal(which('J'), 'undefined function false\n');
    t.diagnostic(out.NN);
    assert.equal(out.JJ, out.NN);
    assert.equal(out.JN, out.NN);
    assert.equal(out.NJ, out.NN);
  });

  test(`Hermes ${v}, Release: killed right after persist rescued an old file, the next start has the rescue, in both builds`, { skip: hermes(v) ? false : `Hermes ${v} is not installed` }, () => {
    const bin = runner(FIXTURE, v, { files: true });
    for (const b of ['J', 'N'] as const) {
      const dir = mkdtempSync(join(tmpdir(), 'xtr-persist-kill-'));
      const sdir = mkdtempSync(join(tmpdir(), 'xtr-persist-js-'));
      const first = join(sdir, 'first.js'), second = join(sdir, 'second.js');
      writeFileSync(first, bridgeScript(b, `
        const shape = Object.assign({}, core.__storePersist(new M.Todos()).shape, { count: 'string' });
        files.write('todos', fmt.encode(shape, { todos: [{ id: 1, text: 'tea', done: true }], title: 'old', count: '+' }, files));
        const t = new M.Todos();
        core.persist(t, { name: 'todos', onMismatch: function (problem, old) { t.rename(old.title); } });
        files.wait(files.write('reached', new ArrayBuffer(1))); // stdout is not flushed before the kill
        for (;;) {}
      `));
      writeFileSync(second, bridgeScript(b, `const t = new M.Todos(); core.persist(t, { name: 'todos' }); print('title', t.title);`));
      const env = { ...process.env, XTR_FILES_DIR: dir };
      const r = spawnSync(bin, [first], { encoding: 'utf8', env, timeout: 3000, killSignal: 'SIGKILL' });
      assert.equal(r.signal, 'SIGKILL');
      assert.ok(existsSync(join(dir, 'reached')), `${b}: persist returned before the kill`);
      const s = spawnSync(bin, [second], { encoding: 'utf8', env });
      assert.equal(s.stdout, 'title old\n', `${b}: ${s.stdout}${s.stderr}`);
    }
  });

  test(`Hermes ${v}, Release: erase leaves the folder empty, and the next change saves again, in both builds`, { skip: hermes(v) ? false : `Hermes ${v} is not installed` }, () => {
    const bin = runner(FIXTURE, v, { files: true });
    for (const b of ['J', 'N'] as const) {
      const dir = mkdtempSync(join(tmpdir(), 'xtr-persist-erase-'));
      const sdir = mkdtempSync(join(tmpdir(), 'xtr-persist-js-'));
      const first = join(sdir, 'first.js'), second = join(sdir, 'second.js');
      writeFileSync(first, bridgeScript(b, `
        const shape = Object.assign({}, core.__storePersist(new M.Todos()).shape, { count: 'string' });
        files.wait(files.write('todos', fmt.encode(shape, { todos: [], title: 'old', count: '+' }, files)));
        const t = new M.Todos();
        core.persist(t, { name: 'todos', onMismatch: function (problem, old) { t.rename(old.title); } });
        t.add('milk');
        core.erase(t);
        print('erased', t.title, t.size);
      `));
      writeFileSync(second, bridgeScript(b, `const t = new M.Todos(); core.persist(t, { name: 'todos' }); print('loaded', t.size); t.add('tea'); core.flush(t);`));
      const env = { ...process.env, XTR_FILES_DIR: dir };
      const one = spawnSync(bin, [first], { encoding: 'utf8', env });
      assert.equal(one.stdout, 'erased old 1\n', `${b}: ${one.stdout}${one.stderr}`);
      assert.deepEqual(readdirSync(dir), [], b);
      const two = spawnSync(bin, [second], { encoding: 'utf8', env });
      assert.equal(two.stdout, 'loaded 0\n', `${b}: ${two.stdout}${two.stderr}`);
      assert.deepEqual(readdirSync(dir), ['todos'], b);
    }
  });

  test(`Hermes ${v}, Release: a file that cannot be read is reported once, left as it is, and flush throws, in both builds`, { skip: hermes(v) ? false : `Hermes ${v} is not installed` }, () => {
    const body = `
      const t = new M.Todos();
      core.persist(t, { name: 'todos' });
      t.add('a');
      tick(6000);
      print('flush', attempt(function () { core.flush(t); }));
    `;
    const out = (['J', 'N'] as const).map((b) => {
      const dir = mkdtempSync(join(tmpdir(), 'xtr-persist-unreadable-'));
      writeFileSync(join(dir, 'todos'), 'x');
      chmodSync(join(dir, 'todos'), 0o000);
      try {
        return runtimes(v, dir, [bridgeScript(b, body)]);
      } finally {
        chmodSync(join(dir, 'todos'), 0o600);
        assert.equal(readFileSync(join(dir, 'todos'), 'utf8'), 'x');
      }
    });
    assert.equal(out[1], 'error [xtr] could not read "todos": Permission denied (errno 13); the file is left as it is, and the store "todos" is not saved until the app starts again\nflush [xtr] flush: "todos" is not saved: the file could not be read\n');
    assert.equal(out[0], out[1]);
  });

  test(`Hermes ${v}, Release: a folder that refuses writes is reported once, and flush throws the reason, in both builds`, { skip: hermes(v) ? false : `Hermes ${v} is not installed` }, () => {
    const body = `
      const t = new M.Todos();
      core.persist(t, { name: 'todos' });
      t.add('a');
      tick(2000);
      t.add('b');
      tick(2000);
      print('flush', attempt(function () { core.flush(t); }));
      tick(5000);
    `;
    const out = (['J', 'N'] as const).map((b) => {
      const dir = mkdtempSync(join(tmpdir(), 'xtr-persist-ro-'));
      chmodSync(dir, 0o500);
      try {
        return runtimes(v, dir, [bridgeScript(b, body)]);
      } finally {
        chmodSync(dir, 0o700);
      }
    });
    assert.match(out[1], /^error \[xtr\] could not write "todos": Permission denied \(errno 13\) \(persist tries again with the next change, when the app leaves the foreground, or with flush\)\nflush \[xtr\] could not write "todos": Permission denied \(errno 13\)\n$/);
    assert.equal(out[0], out[1]);
  });
}

