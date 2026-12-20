// The JavaScript core of `xtrjs/store`: wrapped members notify once per outermost action, only the subscribers whose
// reads changed, and only when the selector's result differs (by full value: arrays, plain records, Map, Set, Date and
// typed arrays, recursively; Object.is for anything else).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { Store, subscribe, __storeClass, __storeFunction, __observe } from '../packages/xtrjs/store/index.cjs';

function make() {
  class Market extends (Store as any) {
    #n = 0; #label = 'a';
    get n() { return this.#n; }
    get label() { return this.#label; }
    pair() { return [this.#n, this.#label]; }
    inc() { this.#n++; }
    twice() { (this as any).inc(); (this as any).inc(); }
    rename(s: string) { this.#label = s; }
    fail() { this.#n++; throw new RangeError('no'); }
  }
  return __storeClass(Market, {
    'get:n': [1, 0, 0], 'get:label': [2, 0, 0], 'm:pair': [3, 0, 0], 'm:inc': [1, 1, 1],
    'm:twice': [1, 1, 1], 'm:rename': [0, 2, 1], 'm:fail': [1, 1, 1],
  }) as any;
}

test('one notice per outermost action, with the new and the previous value', () => {
  const m = new (make())(), got: unknown[] = [];
  subscribe(m, (s: any) => s.n, (v, p) => got.push([v, p]));
  m.twice();
  assert.deepEqual(got, [[2, 0]]);
});
test('a subscriber runs its selector only when a field it read changed', () => {
  const m = new (make())(); let runs = 0;
  subscribe(m, (s: any) => (runs++, s.n), () => {});
  m.rename('b');
  assert.equal(runs, 1);
});
test('an equal array is not a change, and keeps the previous object', () => {
  const m = new (make())(), got: unknown[] = [];
  const o = __observe(m, (s: any) => s.pair());
  const first = o.get();
  subscribe(m, (s: any) => s.pair(), (v) => got.push(v));
  m.rename('a');
  assert.equal(got.length, 0);
  assert.equal(o.get(), first);
});
// Found by tests/table-diff.test.ts: listeners compared results with ===, so a NaN result notified on every action
// and a change between 0 and -0 notified nobody.
test('a NaN result is not a change; 0 and -0 are different results, for subscribe and __observe', () => {
  class Box extends (Store as any) {
    #x = 0; #y = 0;
    get x() { return this.#x; }
    put(v: number) { this.#x = v; }
    other() { this.#y++; }
  }
  __storeClass(Box, { 'get:x': [1, 0, 0], 'm:put': [1, 1, 1], 'm:other': [1, 1, 1] });
  const b: any = new Box(), got: unknown[] = [];
  let soft = 0;
  subscribe(b, (s: any) => s.x, (v) => got.push(v));
  __observe(b, (s: any) => s.x).listen(() => soft++);
  b.put(NaN);
  b.other();
  b.put(NaN);
  b.put(-0);
  b.put(0);
  assert.deepEqual(got, [NaN, -0, 0]);
  assert.equal(soft, 3);
});
test('an action that throws keeps what it wrote, notifies, and throws its own error', () => {
  const m = new (make())(), got: unknown[] = [];
  subscribe(m, (s: any) => s.n, (v) => got.push(v));
  assert.throws(() => m.fail(), RangeError);
  assert.deepEqual(got, [1]);
});
test('a selector that calls a writing member throws before it runs', () => {
  const m = new (make())();
  assert.throws(() => subscribe(m, (s: any) => s.inc(), () => {}), /Market\.inc changes the store/);
  assert.equal(m.n, 0);
});
test('a selector that reads another store throws', () => {
  const C = make(), a = new C(), b = new C();
  assert.throws(() => subscribe(a, () => b.n, () => {}), /reads another store/);
});
test('subscribers that keep changing the store: an error, not a hang', () => {
  const m = new (make())();
  subscribe(m, (s: any) => s.n, () => m.inc());
  assert.throws(() => m.inc(), /100 rounds/);
});
test('unsubscribing another subscriber during a notice: it is not called', () => {
  const m = new (make())(), got: string[] = [];
  let offB = () => {};
  subscribe(m, (s: any) => s.n, () => { got.push('a'); offB(); });
  offB = subscribe(m, (s: any) => s.n, () => got.push('b'));
  m.inc();
  assert.deepEqual(got, ['a']);
});
test('a subscriber that throws: the others are notified, the state stays, the error comes out', () => {
  const m = new (make())(), got: unknown[] = [];
  subscribe(m, (s: any) => s.n, () => { throw new Error('mine'); });
  subscribe(m, (s: any) => s.n, (v) => got.push(v));
  assert.throws(() => m.inc(), /mine/);
  assert.deepEqual([got, m.n], [[1], 1]);
});
test('a wrapped function notifies the store it receives once', () => {
  const m = new (make())(), got: unknown[] = [];
  const f = __storeFunction((s: any) => { s.inc(); s.inc(); }, [0]);
  subscribe(m, (s: any) => s.n, (v) => got.push(v));
  f(m);
  assert.deepEqual(got, [2]);
});
test('members keep name and length; the store shows no keys', () => {
  const C = make();
  assert.deepEqual([C.prototype.rename.name, C.prototype.rename.length, Object.keys(new C())], ['rename', 1, []]);
});
test('a change made before observing does not make the selector run again later', () => {
  const m = new (make())(); let runs = 0;
  m.inc();
  const o = __observe(m, (s: any) => (runs++, s.n));
  m.rename('b');
  assert.deepEqual([o.get(), runs], [1, 1]);
});
test('__observe keeps the previous object when the new result is equal', () => {
  const m = new (make())(), previous = { value: [0, 'a'] };
  assert.equal(__observe(m, (s: any) => s.pair(), previous).get(), previous.value);
});
test('after the 100-rounds error, the next action notifies normally', () => {
  const m = new (make())(), got: unknown[] = [];
  let loop = true;
  subscribe(m, (s: any) => s.n, () => { if (loop) m.inc(); });
  assert.throws(() => m.inc(), /100 rounds/);
  loop = false;
  const n = m.n;
  subscribe(m, (s: any) => s.n, (v, p) => got.push([v, p]));
  m.inc();
  m.rename('b');
  assert.deepEqual(got, [[n + 1, n]]);
});
test('after a selector reads another store, both stores notify normally', () => {
  const C = make(), a = new C(), b = new C(), got: unknown[] = [];
  assert.throws(() => subscribe(a, () => b.n, () => {}), /reads another store/);
  // The same error during a notice: the selector reads the other store only after a change.
  const stop = subscribe(a, (s: any) => (s.n > 0 ? b.n : 0), () => {});
  subscribe(a, (s: any) => s.n, (v, p) => got.push(['a', v, p]));
  assert.throws(() => a.inc(), /reads another store/);
  stop();
  a.inc();
  subscribe(b, (s: any) => s.n, (v, p) => got.push(['b', v, p]));
  b.inc();
  const c = new C();
  subscribe(c, (s: any) => s.n, (v, p) => got.push(['c', v, p]));
  c.twice();
  // `a` notified its other subscriber in the failed notice, and notifies normally afterwards.
  assert.deepEqual(got, [['a', 1, 0], ['a', 2, 1], ['b', 1, 0], ['c', 2, 0]]);
});
test('after a selector throws during a notice, the next action notifies normally', () => {
  const m = new (make())(), got: unknown[] = [], other: unknown[] = [];
  subscribe(m, (s: any) => { if (s.n === 1) throw new Error('selector'); return s.n; }, (v, p) => got.push([v, p]));
  subscribe(m, (s: any) => s.n, (v) => other.push(v));
  assert.throws(() => m.inc(), /selector/);
  m.inc();
  assert.deepEqual([got, other], [[[2, 0]], [1, 2]]);
});
test('__observe: a selector that throws during a notice calls the listener, and the action does not throw', () => {
  const m = new (make())(); let calls = 0, runs = 0;
  const o = __observe(m, (s: any) => { runs++; if (s.n === 1) throw new Error('selector'); return s.n; });
  o.listen(() => calls++);
  m.inc();
  assert.equal(calls, 1);
  // The failed run is not taken as the current value: get() runs the selector again and throws again.
  runs = 0;
  assert.throws(() => o.get(), /selector/);
  assert.equal(runs, 1);
});
test('__observe: after a failed notice, an action that makes the selector work again notifies', () => {
  const m = new (make())(), got: unknown[] = [];
  const o = __observe(m, (s: any) => { if (s.n === 1) throw new Error('selector'); return s.n; });
  o.listen(() => got.push('notice'));
  m.inc();
  m.inc();
  assert.deepEqual([got, o.get()], [['notice', 'notice'], 2]);
});
test('__observe: a selector that fails when listening starts does not throw from listen', () => {
  const m = new (make())(); let fail = false, calls = 0;
  const o = __observe(m, (s: any) => { if (fail) throw new Error('selector'); return s.n; });
  o.get();
  fail = true;
  m.inc(); // nobody listens yet: get() runs the selector at listen()
  const stop = o.listen(() => calls++);
  assert.throws(() => o.get(), /selector/);
  fail = false;
  m.inc();
  assert.deepEqual([calls, o.get()], [1, 2]);
  stop();
});
test('subscribe: a selector that throws during a notice still throws from the action, after the others are notified', () => {
  const m = new (make())(), other: unknown[] = []; let calls = 0;
  subscribe(m, (s: any) => { if (s.n === 1) throw new Error('selector'); return s.n; }, () => calls++);
  subscribe(m, (s: any) => s.n, (v) => other.push(v));
  assert.throws(() => m.inc(), /selector/);
  assert.deepEqual([calls, other], [0, [1]]);
});

/** A store with a member that is not sure (`peek`) but calls one that is, and one that throws after calling it. */
function counter() {
  class Counter extends (Store as any) {
    #n = 0;
    get n() { return this.#n; }
    inc() { this.#n++; }
    peek() { (this as any).inc(); return this.#n; }
    broken() { (this as any).inc(); throw new Error('broken'); }
  }
  return new (__storeClass(Counter, { 'get:n': [1, 0, 0], 'm:inc': [1, 1, 1], 'm:peek': [1, 1, 0], 'm:broken': [1, 1, 0] }) as any)();
}

test('in a selector only the outermost call is checked: the members it calls pass straight through, as in native code', () => {
  const c = counter(), got: unknown[] = [];
  subscribe(c, (s: any) => s.n, (v) => got.push(v));
  const stop = subscribe(c, (s: any) => s.peek(), () => {});
  stop();
  // It wrote without a notice (a member that is not sure is not refused), and the check is back for the next call.
  assert.deepEqual([c.n, got], [1, []]);
  assert.throws(() => subscribe(c, (s: any) => s.inc(), () => {}), /Counter\.inc changes the store/);
});

test('in a selector, a call that throws leaves the check on for the next one', () => {
  const c = counter();
  assert.throws(() => subscribe(c, (s: any) => s.broken(), () => {}), /broken/);
  assert.throws(() => subscribe(c, (s: any) => s.inc(), () => {}), /Counter\.inc changes the store/);
  const f = __storeFunction(function fails(s: any) { s.inc(); throw new Error('fails'); }, [0], [0]);
  assert.throws(() => subscribe(c, (s: any) => f(s), () => {}), /fails/);
  assert.throws(() => subscribe(c, (s: any) => s.inc(), () => {}), /Counter\.inc changes the store/);
});

test('a wrapped function that surely writes the store throws in a selector before it runs; one that may not runs', () => {
  const c = counter(), got: unknown[] = [];
  subscribe(c, (s: any) => s.n, (v) => got.push(v));
  const bump = __storeFunction(function bump(s: any) { s.inc(); return s.n; }, [0], [1]);
  const maybe = __storeFunction(function maybe(s: any) { s.inc(); return s.n; }, [0], [0]);
  assert.throws(() => subscribe(c, (s: any) => bump(s), () => {}), /^Error: \[xtr\] bump changes the store: a selector only reads$/);
  assert.equal(c.n, 0);
  subscribe(c, (s: any) => maybe(s), () => {})();
  assert.deepEqual([c.n, got], [1, []]);
  // Outside selectors, a function that calls another (and a member) is one action: one notice.
  const twice = __storeFunction(function twice(s: any) { bump(s); return bump(s); }, [0], [1]);
  twice(c);
  assert.deepEqual([c.n, got], [3, [3]]);
});

/** A store whose `value()` returns what `make()` builds each time, and whose `touch()` may write (a doubt) but does not. */
function box(make: () => unknown) {
  class Box extends (Store as any) {
    #make = make;
    value() { return this.#make(); }
    touch() {}
    swap(f: () => unknown) { this.#make = f; }
  }
  return new (__storeClass(Box, { 'm:value': [1, 0, 0], 'm:touch': [1, 1, 0], 'm:swap': [0, 1, 1] }) as any)();
}

/** How many notices an equal-or-not result gives: one `touch()` with `a` built again, then a swap to `b`. */
function notices(a: () => unknown, b: () => unknown) {
  const s = box(a), got: unknown[] = [];
  const o = __observe(s, (x: any) => x.value());
  const first = o.get();
  subscribe(s, (x: any) => x.value(), (v) => got.push(v));
  s.touch();
  const touched = got.length, kept = o.get() === first;
  s.swap(b);
  return { touched, kept, swapped: got.length - touched };
}

test('results are compared by full value: nested records and arrays, Map, Set, Date and typed arrays', () => {
  const nested = () => ({ a: { b: [1, { c: 'x' }] }, d: [[1, 2], []] });
  const bare = () => Object.assign(Object.create(null), { k: [1] });
  const map = () => new Map<unknown, unknown>([['k', { x: [1] }], [2, new Date(3)]]);
  const set = () => new Set([1, 'a']);
  const date = () => new Date(5);
  const typed = () => ({ xs: new Float64Array([1, NaN]) });
  for (const [name, f] of Object.entries({ nested, bare, map, set, date, typed })) {
    // Built again but equal: no notice, and the previous object stays.
    assert.deepEqual(notices(f, f), { touched: 0, kept: true, swapped: 0 }, name);
  }
  const changed: [string, () => unknown, () => unknown][] = [
    ['deep value', nested, () => ({ a: { b: [1, { c: 'y' }] }, d: [[1, 2], []] })],
    ['extra key', bare, () => Object.assign(Object.create(null), { k: [1], j: 1 })],
    ['map value', map, () => new Map<unknown, unknown>([['k', { x: [2] }], [2, new Date(3)]])],
    ['map order', () => new Map([['a', 1], ['b', 2]]), () => new Map([['b', 2], ['a', 1]])],
    ['set order', set, () => new Set(['a', 1])],
    ['date', date, () => new Date(6)],
    ['typed type', () => new Float64Array([1]), () => new Float32Array([1])],
    ['-0', () => [0], () => [-0]],
  ];
  for (const [name, a, b] of changed) assert.deepEqual(notices(a, b), { touched: 0, kept: true, swapped: 1 }, name);
});

test('class instances and functions compare by identity: a new one each time is a change', () => {
  class P { x = 1; }
  assert.equal(notices(() => new P(), () => new P()).touched, 1);
  assert.equal(notices(() => () => 1, () => () => 1).touched, 1);
});

test('a cyclic or very deep result is different, without overflowing the stack', () => {
  const cyclic = () => { const o: any = { a: 1 }; o.self = o; o.list = [o, o]; return o; };
  assert.equal(notices(cyclic, cyclic).touched, 1);
  const deep = () => { let o: any = 0; for (let i = 0; i < 100000; i++) o = [o]; return o; };
  assert.equal(notices(deep, deep).touched, 1);
});

test('a doubtful write that changed nothing notifies nobody, also when a listener makes another one', () => {
  const s = box(() => [{ id: 1, price: 2 }]);
  let calls = 0;
  subscribe(s, (x: any) => x.value(), () => { calls++; s.touch(); });
  s.touch();
  s.swap(() => [{ id: 1, price: 3 }]);
  assert.equal(calls, 1);
});

test('types: a store without a constructor of its own can be created, and `Store` itself cannot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-store-types-'));
  const file = join(dir, 'app.ts');
  writeFileSync(
    file,
    [
      "import { Store, subscribe } from 'xtrjs/store';",
      'class Plain extends Store { n = 0; }',
      'class WithCtor extends Store { constructor(public label: string) { super(); } }',
      'const a = new Plain(), b = new WithCtor("x");',
      'subscribe(a, (s) => s.n, (v: number) => v);',
      'subscribe(b, (s) => s.label, (v: string) => v);',
      '// @ts-expect-error abstract',
      'new Store();',
    ].join('\n'),
  );
  const program = ts.createProgram([file], { strict: true, noEmit: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, types: [], paths: { 'xtrjs/store': [fileURLToPath(new URL('../packages/xtrjs/store/index.d.cts', import.meta.url))] } });
  const errors = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  assert.deepEqual(errors, []);
});
