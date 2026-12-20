// console and errors together. A console that throws is, in JS, just another exception: the surrounding catch takes
// it, it goes through the finally blocks and, if nobody catches it, it leaves the function. Natively the host returns
// the class of the thrown value and the number of the stored exception (XTR_HOST_THROW), XTR code treats it as an error
// of that class (catch, instanceof, finally, throw e) and, if it leaves the exported function, the bridge rethrows the original exception.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import * as fx from './fixtures/console_errors.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const CPP = join(root, 'packages/xtrjs/cpp');
const FIXTURE = join(root, 'tests/fixtures/console_errors.ts');

const METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;
const CLASSES: Record<number, (m: string) => unknown> = {
  2: (m) => new Error(m),
  4: (m) => new RangeError(m),
  7: (m) => new TypeError(m),
  8: (m) => new URIError(m),
  9: (m) => m, // a value that is not an error
};
const CODE: Record<string, number> = { Error: 2, EvalError: 3, RangeError: 4, ReferenceError: 5, SyntaxError: 6, TypeError: 7, URIError: 8 };

const hex = (x: number) => (Number.isNaN(x) ? 'n:nan' : `n:${new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0')}`);
function serializes(v: unknown): string {
  if (typeof v === 'number') return hex(v);
  if (typeof v === 'boolean') return `b:${v ? 1 : 0}`;
  if (typeof v === 'string') return `s:${Buffer.from(v, 'utf8').toString('hex')}`;
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
    const ta = v as unknown as { constructor: { name: string }; length: number; [i: number]: number };
    return `a:${ta.constructor.name}:${Array.from({ length: ta.length }, (_, i) => hex(ta[i])).join(',')}`;
  }
  throw new Error(`unexpected argument: ${String(v)}`);
}

/** The function in JS with a console that throws, on its call number `n`, a value of class `cls`. */
function inJs(f: (x: number) => number, x: number, n: number, cls: number): string[] {
  const lines: string[] = [];
  const thrown: unknown[] = [];
  const c = console as unknown as Record<string, (...a: unknown[]) => void>;
  const orig = Object.fromEntries(METHODS.map((m) => [m, c[m]]));
  let calls = 0;
  for (const m of METHODS) {
    c[m] = (...args: unknown[]) => {
      lines.push([m, ...args.map(serializes)].join('|'));
      if (++calls === n) {
        const e = CLASSES[cls]('consoleLog');
        thrown.push(e);
        throw e;
      }
    };
  }
  try {
    lines.push(`ret 0 ${hex(f(x))}`);
  } catch (e) {
    const k = thrown.indexOf(e);
    if (k >= 0) lines.push(`err ${((k + 1) << 8) | cls} (null)`);
    else lines.push(`err ${CODE[(e as Error).name]} ${(e as Error).message}`);
  } finally {
    for (const m of METHODS) c[m] = orig[m];
  }
  return lines;
}

let bin: string | undefined;
function binary(): string {
  if (bin) return bin;
  const out = mkdtempSync(join(tmpdir(), 'xtr-console-errors-'));
  const r = compileCrate([FIXTURE], out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  bin = join(out, 'console_test');
  const cc = spawnSync('cc', ['-std=c11', '-Wall', '-Werror', '-O1', '-I', CPP, join(root, 'tests/c/console_test.c'), join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}

function inNative(name: string, x: number, n: number, cls: number): string[] {
  const r = spawnSync(binary(), ['addCall', name, String(x), String(n), String(cls)], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exited with ${r.status} / ${r.signal}: ${r.stderr}`);
  return r.stdout.trim().split('\n');
}

const FUNCTIONS = Object.entries(fx) as [string, (x: number) => number][];

test('a console that throws inside an XTR try: catch, instanceof, finally and throw e as in JS', () => {
  let cases = 0;
  for (const [name, f] of FUNCTIONS) {
    for (const x of [0.5, 2]) {
      for (const n of [0, 1, 2, 3, 4]) {
        for (const cls of n === 0 ? [2] : Object.keys(CLASSES).map(Number)) {
          assert.deepEqual(inNative(name, x, n, cls), inJs(f, x, n, cls), `${name}(${x}), the console throws on call ${n} (class ${cls})`);
          cases++;
        }
      }
    }
  }
  assert.ok(cases > 100);
});

test('an error thrown after console leaves with its class and its message (no throwing console)', () => {
  assert.deepEqual(inNative('afterConsole', 2, 0, 2), ['log|s:6265666f7265|n:4000000000000000', 'err 4 big']);
  assert.deepEqual(inNative('catchAfterConsole', 2, 0, 2).at(-1), 'ret 0 n:3ff0000000000000');
});
