// Debug and Release save to the same file: random sequences with a fixed seed over the six versions of one store in
// tests/fixtures/store-persist-diff.xtr.ts, through the real process: Hermes, the bridge (tests/bridge.ts), the compiled
// crate, and the files of cpp/xtr_files.cpp in a temporary folder. Each sequence is a run of app starts on one folder.
// Each start picks a build (Debug: the file's JavaScript and the twin, format.cjs; Release: the native class, whose save
// and load are Rust's) and a version, and does a random list of things: actions before and after persist(), time
// passing (the saves 1 s after a change, at most 5 s after the first), flush(), erase(), going to the background, a worker made
// slow so that a second save waits behind the first, and an end: the script ends, or the process is killed (now, after a
// random number of microseconds from another thread, or at the nth time the files worker passes a step of a write or of
// keep() or of erase(), during the load, inside onMismatch, or with a second save queued), as a SIGKILL or as a power cut (the hooks
// of tests/c/boundary_jsi.cpp: a write renamed into place before its bytes were synced is lost, one whose folder was
// not synced after the rename becomes the file it replaced).
//
// What is checked, inside the process:
// - a shadow store of the same version in the other build gets the same actions, loads the same file by itself (the
//   other build's load, without persist), and must hold the same bytes: after the load, at every save, at the end; and
//   the same cause when the file cannot be read;
// - what persist passes to onMismatch is the twin's cause, detail and old data for that file.
// Outside it, between starts, against a model of the files: every save started prints the bytes it saves, and every
// flush() that returns prints the store's bytes, and so does persist() when onMismatch returns (it writes the store and
// waits). When the app starts again the file must be exactly one of the saves started, not older than the last of those
// writes that were waited for, and not older than the file found at an earlier start; it may be missing only if no save
// was ever done, or if the file before was kept aside since with nothing waited for after. A file loaded by the version
// that wrote it gives back exactly its bytes. The kept files (<name>.old, .old-2, .old-3) are modelled whole: after each
// start they are exactly what keep() makes of the ones before (the file found at the start, the order, the oldest
// dropped), up to the step of keep() where the process was killed; a file that was neither read nor kept is still there.
// After erase() returns the folder holds nothing of the store, and only the saves after it count; killed in it, the file
// is gone at every step and the kept files left are the newest ones, in their order.
//
// One test per Hermes version installed (0.5 and 0.9), sharing the time. XTR_PERSIST_DIFF_SEED=n runs that one sequence,
// with a trace; XTR_PERSIST_DIFF_SECONDS=s is the time of the whole file, builds included (by default 52), each version
// ending by its share; a sequence starts only if it fits. A failure prints its seed, the command that runs it again and the last starts of the sequence. Kills
// race with the worker, so the same seed does the same things, but not always to the same bytes on disk.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/store-persist-diff.xtr.ts', import.meta.url));
const STORE = fileURLToPath(new URL('../packages/xtrjs/store/', import.meta.url));
const CLASSES = ['V0', 'V1', 'V2', 'V3', 'V4', 'V5'];
const NAME = 'p';
const BASE_SEED = 2026;
const ONE = process.env.XTR_PERSIST_DIFF_SEED === undefined ? undefined : Number(process.env.XTR_PERSIST_DIFF_SEED);
const SECONDS = Number(process.env.XTR_PERSIST_DIFF_SECONDS ?? 52);
const PARALLEL = 4;

// Everything this file creates, also what tests/bridge.ts and tests/hermes.ts create in tmpdir(), lives in one folder,
// deleted at the end, on a failure and on an interrupt.
const BEGIN = Date.now();
const ROOT = mkdtempSync(join(tmpdir(), 'xtr-persist-diff-'));
process.env.TMPDIR = ROOT;
const HERMES = ['260318099.0.5', '260318099.0.9'];
const INSTALLED = HERMES.filter((v) => hermes(v));
const clean = () => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
const children = new Set<ChildProcess>(); // the harnesses running now, killed with the test
process.on('exit', clean);
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.once(s, () => {
    for (const c of children) c.kill('SIGKILL');
    clean();
    process.exit(130);
  });
}
after(clean);

// ---- the script of one start ----

const mod = (f: string) => `function (module, exports, require) {\n${readFileSync(join(STORE, f), 'utf8')}\n}`;

/** What every start runs before its own steps: BUILD, VERSION and the steps' functions. */
async function prelude(): Promise<string> {
  const { linked } = await import('./bridge.ts');
  return `
const CLASSES = ${JSON.stringify(CLASSES)}, NAME = ${JSON.stringify(NAME)};
function u8(x) { return x instanceof Uint8Array ? x : new Uint8Array(x); }
function hex(x) { const u = u8(x); let s = ''; for (let i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s; }
// Release's saves, seen before the modules take them: what each one saves, then the save itself.
const NATIVE = {};
let onSave = null;
(function () {
  const x = globalThis.__xtr;
  CLASSES.forEach(function (c) {
    const save = x[c + '__persist__save'];
    NATIVE[c] = { save: save, load: x[c + '__persist__load'], bytes: x[c + '__persist__bytes'] };
    x[c + '__persist__save'] = function (name) { onSave(this, u8(NATIVE[c].bytes.call(this))); return save.call(this, name); };
  });
})();
${linked([FIXTURE])}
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
const fmt = globalThis.require('./format.cjs');
const real = files;
// Debug's files: the native object, each write seen first.
const seen = {
  kind: 'native',
  read: function (n) { return real.read(n); },
  write: function (n, b) { onSave(null, u8(b)); return real.write(n, b); },
  wait: function (t) { return real.wait(t); },
  failed: function (n) { return real.failed(n); },
  keep: function (n) { return real.keep(n); },
  remove: function (n) { return real.remove(n); },
  crc32c: function (b, f, t) { return real.crc32c(b, f, t); },
  units: function (s) { return real.units(s); },
  strings: function (e, u) { return real.strings(e, u); },
};
globalThis.nativeModuleProxy = { Xtr: { files: function () { return BUILD === 'J' ? seen : real; } } };
globalThis.console = { warn: function () { say('BAD warn', Array.prototype.join.call(arguments, ' ')); }, error: function () { say('BAD error', Array.prototype.join.call(arguments, ' ')); }, log: say };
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
// A value as text, for old data: every number exactly, Maps, Sets, Dates and typed arrays by content.
function show(v) {
  if (v === undefined) return 'u';
  if (v === null || typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (v instanceof Date) return 'D' + show(v.getTime());
  if (v instanceof Map) return 'M{' + Array.from(v.entries()).map(function (e) { return show(e[0]) + ':' + show(e[1]); }).join(',') + '}';
  if (v instanceof Set) return 'S{' + Array.from(v.values()).map(show).join(',') + '}';
  if (ArrayBuffer.isView(v)) return Object.prototype.toString.call(v) + '[' + Array.from(v).map(show).join(',') + ']';
  if (Array.isArray(v)) return '[' + v.map(show).join(',') + ']';
  return '{' + Object.keys(v).map(function (k) { return JSON.stringify(k) + ':' + show(v[k]); }).join(',') + '}';
}
const M = (BUILD === 'J' ? J : N)['store-persist-diff'], O = (BUILD === 'J' ? N : J)['store-persist-diff'];
if (BUILD === 'N' && M.__xtrN !== true) say('BAD Release runs the twin');
if (BUILD === 'J' && O.__xtrN !== true) say('BAD the shadow does not run natively');
const CAUSES = ['ok', 'damaged', 'incompatible', 'newer'];
// The bytes a store of build b would save now.
function bytesOf(s, b) {
  if (b === 'N') return hex(NATIVE[VERSION].bytes.call(s));
  const i = core.__storePersist(s);
  return hex(fmt.encode(i.shape, i.read(s), real));
}
const OTHER = BUILD === 'J' ? 'N' : 'J';
const st = new M[VERSION](), sh = new O[VERSION]();
let loaded = false;
watch(NAME);
onSave = function (s, b) {
  const h = hex(b), o = bytesOf(sh, OTHER);
  say('save', h);
  if (o !== h) say('BAD the shadow would save', o);
};
function A(k, a, s) { st.act(k, a, s); sh.act(k, a, s); }
function T(ms) { tick(ms); }
function F() {
  try { core.flush(st); } catch (e) { say('BAD flush threw', e.message); return; }
  say('flushed', bytesOf(st, BUILD));
}
function B() { listener('background'); }
function E() {
  say('erase');
  try { core.erase(st); } catch (e) { say('BAD erase threw', e.message); return; }
  say('erased');
}
// The shadow reads the file by itself, with the other build's load, before persist reads it.
function load() {
  const file = real.read(NAME);
  if (file === null) return 'none';
  if (OTHER === 'N') return CAUSES[NATIVE[VERSION].load.call(sh, u8(file))];
  const r = fmt.decode(core.__storePersist(sh).shape, file, real);
  if (r.ok === undefined) return r.cause;
  core.__storePersist(sh).write(sh, r.ok);
  return 'ok';
}
// persist(), with what onMismatch does: 0 nothing, 1 an action, 2 the process dies there.
function P(then) {
  const file = real.read(NAME), cause = load();
  let problem = null;
  core.persist(st, { name: NAME, onMismatch: function (p, old) {
    problem = p;
    say('mismatch', p.kind, p.keptAs);
    if (p.kind !== cause) say('BAD the shadow read the file as', cause, 'and persist as', p.kind);
    const r = fmt.decode(core.__storePersist(new J['store-persist-diff'][VERSION]()).shape, file, real);
    if (r.cause !== p.kind || r.detail !== p.detail || show(r.old) !== show(old)) say('BAD onMismatch got', p.kind, p.detail, show(old), 'and the twin reads', r.cause, r.detail, show(r.old));
    if (then === 1) A(1, 3, 'after');
    if (then === 2) die(false);
  } });
  const kind = problem === null ? (file === null ? 'none' : 'ok') : problem.kind;
  if (problem === null && cause !== kind) say('BAD the shadow read the file as', cause, 'and persist as', kind);
  say('load', kind, bytesOf(st, BUILD));
  check('the load');
}
function check(when) {
  const a = bytesOf(st, BUILD), b = bytesOf(sh, OTHER);
  if (a !== b) say('BAD after', when, 'the shadow holds', b, 'and the store', a);
}
function X() { check('the end'); say('end'); done(); }
`;
}

// ---- a random sequence ----

function prng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s;
  };
  const r = (k: number) => next() % k;
  return { r, pick: <T>(a: readonly T[]): T => a[r(a.length)], chance: (p: number) => next() / 2 ** 32 < p };
}

const WRITE_STEPS = ['open', 'chunk', 'written', 'synced-file', 'synced', 'renamed', 'synced-folder', 'done'];
const KEEP_STEPS = ['rotate-1', 'rotate-1', 'rotate-2', 'rotate-2', 'kept'];
// erase() (cpp/xtr_files.cpp, removeFiles): killed at each step, as a SIGKILL only (a power cut is not modelled for it).
const REMOVE_STEPS = ['removed', 'removed-tmp', 'removed-old', 'removed-old-2', 'removed-old-3', 'removed-synced'];
/** The kept files a removal killed after `step` leaves. */
const KEPT_LEFT: Record<string, number> = { removed: 0, 'removed-tmp': 0, 'removed-old': 1, 'removed-old-2': 2, 'removed-old-3': 3, 'removed-synced': 3 };
const WORDS = ['a', 'b', 'é', '€', '\uD800', 'x'.repeat(40), '', 'name', '😀', 'z'];

type Start = { build: 'J' | 'N'; version: string; steps: string[]; end: string };

/** One start, after `previous` (the version of the start before), with `kept` files kept aside in the folder. */
function plan(rnd: ReturnType<typeof prng>, previous: string | undefined, kept: number): Start {
  const build = rnd.chance(0.5) ? 'J' : 'N';
  const act = () => `A(${rnd.r(16)},${rnd.r(40) - 8},${JSON.stringify(rnd.pick(WORDS))})`;
  const steps: string[] = [];
  const power = () => rnd.chance(0.4);
  for (let i = rnd.chance(0.3) ? rnd.r(4) : 0; i > 0; i--) steps.push(act());
  // How it ends: which kill, and where.
  // With three files kept, a kill in the rotation of keep() is likelier: otherwise it is rare.
  const kind = kept >= 3 && rnd.chance(0.25) ? 'keep' : rnd.pick(['end', 'end', 'die', 'dieIn', 'step', 'step', 'keep', 'mismatch', 'loaded', 'queued', 'erase'] as const);
  // To kill inside keep(), another version (it may not read the file); with three files kept, during the rotation too.
  const version = previous !== undefined && kind !== 'keep' && rnd.chance(0.4) ? previous : rnd.pick(CLASSES.filter((c) => kind !== 'keep' || c !== previous));
  if (kind === 'keep') steps.push(`killAt(${JSON.stringify(kept >= 3 ? rnd.pick(KEEP_STEPS) : 'kept')},1,${power()})`);
  steps.push(`P(${kind === 'mismatch' ? 2 : rnd.r(2)})`);
  if (kind === 'loaded') return { build, version, steps: [...steps, `die(${power()})`], end: 'killed after the load' };
  const n = 3 + rnd.r(25);
  const at = rnd.r(n); // always one of the steps: a planned kill is never left out
  let end = 'X()';
  for (let i = 0; i < n; i++) {
    if (i === at) {
      if (kind === 'dieIn') steps.push(`dieIn(${rnd.r(4000)},${power()})`);
      if (kind === 'step') steps.push(`killAt(${JSON.stringify(rnd.pick(WRITE_STEPS))},${1 + rnd.r(3)},${power()})`);
      if (kind === 'erase') {
        steps.push(`killAt(${JSON.stringify(rnd.pick(REMOVE_STEPS))},1,false)`, 'E()');
        end = '';
        break;
      }
      if (kind === 'queued') {
        // The worker sleeps at the start of each write: the next save waits behind it, and is replaced by the one after.
        // Killed during the first write, or later: in the second (open, renamed, done), or after a random time while
        // flush waits for the queue, so that any of the queued saves may be the one that lands.
        steps.push(`slowAt('open',${20 + rnd.r(40)})`, act(), 'B()', act(), 'B()', act(), rnd.chance(0.5) ? 'B()' : 'T(1000)');
        const later = rnd.r(5);
        if (later === 0) steps.push(`die(${power()})`);
        else steps.push(later === 4 ? `dieIn(${5000 + rnd.r(120000)},${power()})` : `killAt(${JSON.stringify(['open', 'renamed', 'done'][later - 1])},2,${power()})`, 'F()', 'X()');
        end = '';
        break;
      }
      if (kind === 'die') {
        steps.push(`die(${power()})`);
        end = '';
        break;
      }
    }
    const k = rnd.r(21);
    steps.push(k < 11 ? act() : k < 15 ? `T(${rnd.pick([50, 999, 1000, 1500, 2600, 5000])})` : k < 17 ? 'F()' : k < 20 ? 'B()' : 'E()');
  }
  if (end && rnd.chance(0.3)) steps.push(rnd.chance(0.5) ? 'F()' : 'B()');
  if (end) steps.push(end);
  return { build, version, steps, end: kind };
}

// ---- the model of the folder, checked between starts ----

type Body = { i: number; hex: string; version: string };

class Model {
  bodies: Body[] = [];
  floor = 0; // the oldest save the file may still be
  absent = true; // the file may be missing
  trace: string[] = [];

  /** The file found when the app starts: one of the saves allowed. Returns the save, undefined if none, or the problem. */
  found(file: string | null): Body | undefined | string {
    if (file === null) return this.absent ? undefined : `the file is missing, but a save since ${this.floor} was on disk`;
    const b = this.bodies.find((x) => x.i >= this.floor && x.hex === file);
    if (b === undefined) {
      const older = this.bodies.findLast((x) => x.hex === file);
      return older === undefined ? `the file is no state that was ever saved: ${file.slice(0, 200)}` : `the file is save ${older.i}, older than save ${this.floor} (the last flush, or the file at an earlier start)`;
    }
    this.floor = b.i;
    this.absent = false;
    return b;
  }
}

const read = (f: string) => (existsSync(f) ? readFileSync(f).toString('hex') : null);
function keptFiles(dir: string): Map<string, string> {
  return new Map(readdirSync(dir).filter((f) => f.startsWith(`${NAME}.old`)).map((f) => [f, read(join(dir, f))!]));
}
const KEPT = [`${NAME}.old`, `${NAME}.old-2`, `${NAME}.old-3`];

/**
 * The kept files after keep() of `file` (cpp/xtr_files.cpp): after the newest kept file; with the last one taken, the
 * others move down first (the oldest is dropped) and the file takes the last name. `until`: the step where it was killed
 * (rotate-1, rotate-2), or the end. Returns the files and the name the file was kept as (undefined if it was not).
 */
function keep(before: Map<string, string>, file: string, until?: string): { after: Map<string, string>; as?: string } {
  const after = new Map(before);
  let highest = -1;
  KEPT.forEach((n, i) => {
    if (after.has(n)) highest = i;
  });
  if (highest < 2) {
    after.set(KEPT[highest + 1], file);
    return { after, as: KEPT[highest + 1] };
  }
  for (let i = 1; i < 3; i++) {
    if (after.has(KEPT[i])) after.set(KEPT[i - 1], after.get(KEPT[i])!);
    after.delete(KEPT[i]);
    if (until === `rotate-${i}`) return { after };
  }
  after.set(KEPT[2], file);
  return { after, as: KEPT[2] };
}
const shownKept = (m: Map<string, string>) => KEPT.filter((n) => m.has(n)).map((n) => `${n}=${m.get(n)!.slice(0, 24)}…`).join(' ') || 'none';

type Stats = { sequences: number; starts: number; kills: number; power: number; saves: number; flushes: number; mismatches: number; keepKills: number; converted: number; erases: number; eraseKills: number; by: Record<string, number> };

function run(bin: string, dir: string, script: string): Promise<{ out: string; err: string; code: number | null; signal: string | null }> {
  const f = join(dir, '..', `${Math.random().toString(36).slice(2)}.js`);
  writeFileSync(f, script);
  return new Promise((resolve, reject) => {
    const p = spawn(bin, [f], { env: { ...process.env, XTR_FILES_DIR: dir, ASAN_OPTIONS: 'detect_container_overflow=0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(p);
    let out = '', err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 60_000);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code, signal) => {
      children.delete(p);
      clearTimeout(timer);
      rmSync(f, { force: true });
      resolve({ out, err, code, signal });
    });
  });
}

/** One sequence: `starts` app starts on a new folder. Throws with a trace on the first problem. */
async function sequence(bin: string, pre: string, seed: number, stats: Stats, version: string): Promise<void> {
  const rnd = prng(seed);
  const work = mkdtempSync(join(ROOT, `seq-${seed}-`));
  const dir = join(work, 'files');
  mkdirSync(dir);
  const model = new Model();
  let previous: string | undefined;
  const starts = 6 + rnd.r(14);
  const fail = (why: string) => {
    throw new Error(`Hermes ${version}, seed ${seed}: ${why}\nrepeat: XTR_PERSIST_DIFF_SEED=${seed} node --test --test-name-pattern="Hermes ${version}" tests/store-persist-diff.test.ts\n${model.trace.slice(-12).join('\n')}`);
  };
  try {
    for (let k = 0; k <= starts; k++) {
      const file = read(join(dir, NAME));
      const keptBefore = keptFiles(dir);
      const at = model.found(file);
      if (typeof at === 'string') fail(`start ${k}: ${at}`);
      if (k === starts) break; // the last check of the folder
      const s = plan(rnd, previous, keptBefore.size);
      previous = s.version;
      const from = model.bodies.length;
      const r = await run(bin, dir, `const BUILD = '${s.build}', VERSION = '${s.version}';\n${pre}\n${s.steps.join(';\n')};\n`);
      stats.starts++;
      const lines = r.out.split('\n').filter((l) => l.length > 0);
      const short = (l: string) => (l.length > 120 ? `${l.slice(0, 120)}…` : l);
      model.trace.push(`start ${k}: ${s.build} ${s.version}, file ${file === null ? 'missing' : `save ${(at as Body | undefined)?.i} of ${(at as Body | undefined)?.version}`}; ${s.steps.join('; ')}`);
      model.trace.push(...lines.map((l) => `  ${short(l)}`));
      const killed = lines.find((l) => l.startsWith('kill '));
      if (r.signal === 'SIGKILL' && killed !== undefined) {
        const [, why, power] = killed.split(' ');
        stats.kills++;
        if (power) stats.power++;
        stats.by[why] = (stats.by[why] ?? 0) + 1;
      } else if (r.code !== 0 || lines.at(-1) !== 'end') {
        fail(`start ${k} ended with ${r.signal ?? r.code}:\n${r.out}\n${r.err}`);
      }
      const bad = lines.find((l) => l.startsWith('BAD'));
      if (bad) fail(`start ${k}: ${bad}`);
      let keptAs: string | undefined;
      // What this start put on disk for good: the newest flush that returned, or the save persist waits for after
      // onMismatch returns. Applied after a keep (which comes before every save of the start).
      let durable: number | undefined;
      // erase() returned (`erased`), or was killed at a step: only the saves after it count, and the file may be missing.
      const killedIn = killed !== undefined && /^kill removed/.test(killed) ? killed.split(' ')[1] : undefined;
      let erasedAt: number | undefined;
      let erasing = false; // an erase() started and did not return: killed in it at another step (a timer)
      let cleared = false; // erase() returned and nothing was saved since: the store counts as saved, with no file
      for (const l of lines) {
        const [what, a, b] = l.split(' ');
        if (what === 'erase') {
          erasing = true;
          continue;
        }
        if (what === 'erased') {
          erasing = false;
          erasedAt = model.bodies.length;
          cleared = true;
          durable = undefined; // what was on disk before is gone
          stats.erases++;
          continue;
        }
        if (what === 'save') {
          cleared = false;
          model.bodies.push({ i: model.bodies.length, hex: a, version: s.version });
          stats.saves++;
        } else if (what === 'flushed') {
          // A flush after an erase with no change since writes nothing: the file stays missing.
          if (cleared) continue;
          const last = model.bodies.findLast((x) => x.hex === a);
          if (last === undefined) fail(`start ${k}: flush returned with a state no save started`);
          durable = Math.max(durable ?? 0, last!.i);
          stats.flushes++;
        } else if (what === 'mismatch') {
          keptAs = b;
          stats.mismatches++;
        } else if (what === 'load') {
          if ((a === 'none') !== (file === null)) fail(`start ${k}: loaded "${a}", and the file is ${file === null ? 'missing' : 'there'}`);
          // The version that wrote a file reads back exactly its bytes.
          if (a === 'ok' && (at as Body).version === s.version && b !== file) fail(`start ${k}: ${s.version} read its own file as ${short(b)}`);
          if (a === 'ok' && (at as Body).version !== s.version) stats.converted++;
          // onMismatch returned: persist wrote the store as it left it, and waited until it was on disk.
          if (a !== 'ok' && a !== 'none') {
            const saved = model.bodies.findLast((x) => x.i >= from && x.hex === b);
            if (saved === undefined) fail(`start ${k}: onMismatch returned, and persist returned before the store was on disk`);
            durable = Math.max(durable ?? 0, saved!.i);
          }
        }
      }
      // The kept files: exactly what keep() makes of the ones before, when this start kept the file (onMismatch ran,
      // or it was killed in keep()), up to the step where it was killed; otherwise unchanged.
      const inKeep = killed !== undefined && /^kill (rotate-1|rotate-2|kept)/.test(killed) ? killed.split(' ')[1] : undefined;
      const want = file !== null && (keptAs !== undefined || inKeep !== undefined) ? keep(keptBefore, file, inKeep) : { after: keptBefore, as: undefined };
      // An erase after persist: no kept file left; killed in it, the ones its order had not reached (oldest first).
      if (erasedAt !== undefined) want.after = new Map();
      if (killedIn !== undefined) {
        const gone = KEPT_LEFT[killedIn];
        for (let i = 0; i < gone; i++) want.after.delete(KEPT[i]);
        // The kept files that remain are the newest ones: none of .old, .old-2 survives a step past it.
        stats.eraseKills++;
      }
      const kept = keptFiles(dir);
      const unfinished = erasing && killedIn === undefined;
      if (unfinished) {
        // Killed in erase() by a timer: the removal got to some step. The kept files are those before less the oldest
        // ones it reached, and none of them went before the file did.
        const gone = KEPT.filter((n) => want.after.has(n) && !kept.has(n)).length;
        for (let i = 0; i < gone; i++) want.after.delete(KEPT[i]);
        if (gone > 0 && read(join(dir, NAME)) !== null) fail(`start ${k}: erase() was killed after it removed kept files, and the file is still there`);
      }
      if (shownKept(kept) !== shownKept(want.after) || [...kept].some(([n, v]) => want.after.get(n) !== v)) fail(`start ${k}: the kept files are ${shownKept(kept)}, not ${shownKept(want.after)}`);
      if (keptAs !== undefined && keptAs !== want.as) fail(`start ${k}: onMismatch was told the file is kept as ${keptAs}, and it is ${want.as}`);
      const keptNow = want.as !== undefined;
      if (keptNow) {
        // Kept before any save of this start: from here the file may be missing, and only newer saves count.
        model.floor = from;
        model.absent = true;
        if (keptAs === undefined) stats.keepKills++;
      }
      if (erasedAt !== undefined) {
        model.floor = erasedAt;
        model.absent = true;
      }
      if (killedIn !== undefined) {
        // Killed in erase(): the file went first, at the step "removed"; it is missing from there on.
        model.floor = model.bodies.length;
        model.absent = true;
        durable = undefined; // the flushes before it are gone with the file
        if (read(join(dir, NAME)) !== null) fail(`start ${k}: killed at ${killedIn} of erase(), and the file is still there`);
      }
      if (durable !== undefined) {
        model.floor = Math.max(model.floor, durable);
        model.absent = false;
      }
      const loadedOk = lines.some((l) => l.startsWith('load ok'));
      if (unfinished) model.absent = true; // the file may be gone, or still the one before
      const erased = erasedAt !== undefined || killedIn !== undefined || unfinished;
      if (file !== null && !loadedOk && !keptNow && !erased && read(join(dir, NAME)) !== file) fail(`start ${k}: the file was neither read, nor kept aside, but it is gone`);
    }
    stats.sequences++;
    if (ONE !== undefined) console.log(model.trace.join('\n'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

for (const version of HERMES) {
  test(`Hermes ${version}: random sequences in both builds, six versions, one file, kills and power cuts`, { skip: INSTALLED.includes(version) ? false : `Hermes ${version} is not installed`, timeout: (SECONDS + 600) * 1000 }, async (t) => {
    const { runner } = await import('./bridge.ts');
    const built = Date.now();
    const bin = runner(FIXTURE, version, { files: true });
    const pre = await prelude();
    const stats: Stats = { sequences: 0, starts: 0, kills: 0, power: 0, saves: 0, flushes: 0, mismatches: 0, keepKills: 0, converted: 0, erases: 0, eraseKills: 0, by: {} };
    const start = Date.now();
    t.diagnostic(`built in ${((start - built) / 1000).toFixed(1)} s`);
    if (ONE !== undefined) {
      await sequence(bin, pre, ONE, stats, version);
    } else {
      // The time, builds included, is SECONDS from the start of the file: what is left of it is shared by this version
      // and the ones after it. A sequence starts only if one as long as the longest so far still fits.
      const left = INSTALLED.length - INSTALLED.indexOf(version);
      const deadline = start + Math.max(0, BEGIN + SECONDS * 1000 - start) / left;
      let next = BASE_SEED, failed = false, longest = 0;
      const lane = async () => {
        while (!failed && Date.now() + longest < deadline) {
          const a = Date.now();
          try {
            await sequence(bin, pre, next++, stats, version);
          } catch (e) {
            failed = true; // the other lanes stop after their sequence
            throw e;
          }
          longest = Math.max(longest, Date.now() - a);
        }
      };
      // Every lane ends its sequence before the test ends (and the folder is deleted); then the first failure.
      const ends = await Promise.allSettled(Array.from({ length: PARALLEL }, lane));
      const failure = ends.find((x) => x.status === 'rejected');
      if (failure) throw (failure as PromiseRejectedResult).reason;
    }
    t.diagnostic(`seeds ${BASE_SEED}…, ${((Date.now() - start) / 1000).toFixed(1)} s: ${JSON.stringify(stats)}`);
    // Every path came up, once there were enough starts for each to be all but certain (a slow machine does fewer).
    if (ONE === undefined && stats.starts >= 300) {
      for (const k of ['kills', 'power', 'saves', 'flushes', 'mismatches', 'keepKills', 'erases', 'eraseKills'] as const) assert.ok(stats[k] > 0, `${k}: ${JSON.stringify(stats)}`);
    }
  });
}
