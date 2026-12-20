// Every TSN code the compiler emits has a status (by design or pending) and a page in
// docs/errors/ whose status matches; and there are no pages for codes that no longer exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODES, help } from '../packages/xtrjs/src/compiler/codes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const sources = ['packages/xtrjs/src/compiler', 'packages/xtrjs/src/metro', 'packages/xtrjs/src'].flatMap((d) =>
  readdirSync(join(root, d)).filter((f) => /\.(ts|cjs)$/.test(f) && f !== 'codes.ts').map((f) => readFileSync(join(root, d, f), 'utf8')),
);
const emittedOnes = new Set(sources.flatMap((s) => [...s.matchAll(/'(TSN\d{3})'/g)].map((m) => m[1])));
const pages = new Set(readdirSync(join(root, 'docs/errors')).filter((f) => /^TSN\d{3}\.md$/.test(f)).map((f) => f.slice(0, 6)));

test('every emitted code has a status in codes.ts and a page in docs/errors', () => {
  assert.ok(emittedOnes.size > 30, `${emittedOnes.size} codes found`);
  for (const c of emittedOnes) {
    assert.ok(c in CODES, `${c} has no status in codes.ts`);
    assert.ok(pages.has(c), `${c} has no docs/errors/${c}.md`);
  }
});

test('no statuses or pages for codes the compiler no longer emits', () => {
  assert.deepEqual(Object.keys(CODES).filter((c) => !emittedOnes.has(c)), []);
  assert.deepEqual([...pages].filter((c) => !emittedOnes.has(c)), []);
});

test('the status of each page matches the one in codes.ts', () => {
  for (const c of pages) {
    const md = readFileSync(join(root, 'docs/errors', `${c}.md`), 'utf8');
    const state = /\*\*Status:\*\* (by design|pending)/.exec(md)?.[1];
    assert.equal(state, CODES[c], c);
    assert.equal(md.includes('Contributions are welcome'), CODES[c] === 'pending', `${c}: invitation to contribute`);
  }
});

test('the index (docs/errors/README.md) has one row per page, with its title and status', () => {
  const md = readFileSync(join(root, 'docs/errors/README.md'), 'utf8');
  const rows = new Map<string, { title: string; state: string }>();
  for (const line of md.split('\n')) {
    const m = /^\| \[(TSN\d{3})\]\(\1\.md\) \| (.*) \| (by design|pending) \|$/.exec(line);
    if (m) rows.set(m[1], { title: m[2].replaceAll('\\|', '|'), state: m[3] });
  }
  assert.deepEqual([...rows.keys()].sort(), [...pages].sort());
  for (const c of pages) {
    const h1 = readFileSync(join(root, 'docs/errors', `${c}.md`), 'utf8').split('\n')[0];
    assert.equal(`# ${c}: ${rows.get(c)!.title}`, h1, `${c}: title in the index`);
    assert.equal(rows.get(c)!.state, CODES[c], `${c}: status in the index`);
  }
});

test('help(): absolute path to the existing page; pending codes invite contributions; TSxxxx has no help', () => {
  const page = join(root, 'docs/errors/TSN003.md');
  assert.equal(help('TSN003'), `see ${page}`);
  assert.ok(existsSync(page));
  assert.equal(help('TSN099'), `not supported yet — contributions welcome, see ${join(root, 'docs/errors/TSN099.md')}`);
  assert.equal(help('TS2322'), undefined);
});
