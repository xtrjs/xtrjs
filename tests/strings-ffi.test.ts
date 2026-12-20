// Strings through the registry's C ABI (what the JSI bridge uses): XTR_STRING16 parameters and results without loss
// (lone surrogates included), the exact error message in message16 and XtrHost.string_op. The real bridge
// (xtr_jsi.cpp) is compiled against the JSI headers in tests/registry.test.ts; its run through Hermes is on device.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const CPP = join(root, 'packages/xtrjs/cpp');
const FIX = join(root, 'tests/fixtures/ffi_strings.ts');

let binary: string | undefined;
function bin(): string {
  if (binary) return binary;
  const out = mkdtempSync(join(tmpdir(), 'xtr-str-'));
  const r = compileCrate([FIX], out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const exe = join(out, 'strings_test');
  const cc = spawnSync('cc', ['-std=c11', '-Wall', '-Werror', '-O1', '-I', CPP, join(root, 'tests/c/strings_test.c'), join(out, 'target/release/libxtr_out.a'), '-o', exe], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return (binary = exe);
}

const hex = (s: string) => (s.length ? Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.') : '-');
function invoke(host: string, fn: string, ...args: (string | number)[]): string {
  const r = spawnSync(bin(), [host, fn, ...args.map((a) => (typeof a === 'number' ? `i:${a}` : hex(a)))], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${fn}: status ${r.status} ${r.stderr}`);
  return r.stdout.trim();
}

const TEXTS = ['', 'abc', 'ñandú', '😀', '\uD800', 'a\uDC00\uD800b', '\u0000x\u0000', 'x'.repeat(5000)];

test('string parameters and results: the same UTF-16 units on the round trip (lone surrogates and NUL included)', () => {
  for (const s of TEXTS) {
    assert.equal(invoke('none', 'echo', s), `ret s:${hex(s)}`);
    assert.equal(invoke('none', 'length', s), `ret n:${s.length}`);
    assert.equal(invoke('none', 'join', s, '😀\uDBFF', -7), `ret s:${hex(`${s}|😀\uDBFF|-7`)}`);
  }
});

test('an error with a computed message carries the exact message in message16 (and in UTF-8, with U+FFFD for a lone surrogate)', () => {
  assert.equal(invoke('none', 'fails', 'ñ\uD800'), `err 4 ${hex('bad: ñ\uD800')} bad: ñ�`);
  assert.equal(invoke('none', 'fails', ''), 'ret s:-');
});

test('an error of a custom class arrives with XTR_CUSTOM_ERROR (50): message16 is its payload and message, its message', () => {
  const payload = `{"c":"Failure","a":[["s",${JSON.stringify('ñ\uD800"')}],["f","bfe0000000000000"]]}`.replace('\\ud800', '\uD800');
  assert.equal(invoke('none', 'failsCustom', 'ñ\uD800"'), `err 50 ${hex(payload)} failure: ñ�"`);
});

if (process.platform === 'darwin') {
  test('Apple: toUpperCase and normalize of non-ASCII text call CoreFoundation, as Hermes does, without asking the host (with or without one)', () => {
    // The "js" host of strings_test.c would mark its result (H9…, H1…): it is not called.
    for (const h of ['js', 'plain', 'none']) {
      assert.equal(invoke(h, 'upper', 'ñ'), `ret s:${hex('Ñ')}`, h);
      assert.equal(invoke(h, 'upper', 'abc'), `ret s:${hex('ABC')}`, h);
      assert.equal(invoke(h, 'upper', 'straße\uD800'), `ret s:${hex('STRASSE\uD800')}`, h);
      assert.equal(invoke(h, 'nfd', 'é\uD800'), `ret s:${hex('e\u0301\uD800')}`, h);
      assert.equal(invoke(h, 'nfd', 'abc'), `ret s:${hex('abc')}`, h);
    }
  });
} else {
  test('outside Apple: toUpperCase and normalize of non-ASCII text are asked of the host (string_op); without a host, uppercase with Rust\'s tables', () => {
    assert.equal(invoke('js', 'upper', 'ñ'), `ret s:${hex('H9ñ')}`);
    assert.equal(invoke('js', 'upper', 'abc'), `ret s:${hex('ABC')}`, 'ASCII: no host');
    assert.equal(invoke('js', 'nfd', 'é\uD800'), `ret s:${hex('H1é\uD800')}`);
    assert.equal(invoke('js', 'nfd', 'abc'), `ret s:${hex('abc')}`);
    assert.equal(invoke('plain', 'upper', 'ñandú'), `ret s:${hex('ÑANDÚ')}`);
    assert.equal(invoke('none', 'upper', 'straße\uD800'), `ret s:${hex('STRASSE\uD800')}`);
    assert.match(invoke('none', 'nfd', 'é'), /^err 1 \(null\) .*needs the JavaScript runtime/);
  });
}

test('e.message and e.name of what the host threw are asked of the host', () => {
  assert.equal(invoke('js', 'captureHost', '!x'), `ret s:${hex('TypeError/msg1')}`);
  assert.equal(invoke('js', 'captureHost', 'x'), `ret s:${hex('no error')}`);
});

test('ABI 10 lives in a single place: xtr_abi.h; the generated registry repeats the number', () => {
  const h = readFileSync(join(CPP, 'xtr_abi.h'), 'utf8');
  assert.match(h, /#define XTR_ABI_VERSION 10\n/);
  assert.match(h, /#define XTR_STRING16 36\n/);
});
