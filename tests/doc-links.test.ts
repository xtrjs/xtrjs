// Links between markdown files must work where the files are read on their own (GitHub, an editor), not only in the
// built site: no site-absolute paths, the target is a tracked file or folder, and the #anchor is one of its headings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);
const known = new Set(files);
for (const f of files) for (let d = posix.dirname(f); d !== '.'; d = posix.dirname(d)) known.add(d);

const read = (f: string) => readFileSync(root + f, 'utf8');

/** The lines of a markdown file outside fenced code, with their numbers. */
function prose(text: string): [number, string][] {
  let fence = false;
  return text.split('\n').flatMap((line, i): [number, string][] => {
    if (line.trimStart().startsWith('```')) {
      fence = !fence;
      return [];
    }
    return fence ? [] : [[i + 1, line]];
  });
}

/** GitHub's heading ids. */
function anchors(f: string): Set<string> {
  const out = new Set<string>();
  const seen = new Map<string, number>();
  for (const [, line] of prose(read(f))) {
    for (const [, id] of line.matchAll(/<a id="([^"]+)"/g)) out.add(id!);
    const heading = /^#{1,6} (.*)/.exec(line)?.[1];
    if (heading === undefined) continue;
    const slug = heading
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
      .replace(/ /g, '-');
    const n = seen.get(slug) ?? 0;
    out.add(n ? `${slug}-${n}` : slug);
    seen.set(slug, n + 1);
  }
  return out;
}

test('markdown links resolve as GitHub renders them', () => {
  const broken: string[] = [];
  for (const f of files.filter((f) => f.endsWith('.md'))) {
    for (const [n, line] of prose(read(f))) {
      for (const [, href] of line.replace(/`[^`]*`/g, '`x`').matchAll(/\]\(([^)\s]+)[^)]*\)/g)) {
        if (/^[a-z]+:/i.test(href!)) continue;
        const [path = '', hash = ''] = href!.split('#');
        const target = path ? posix.normalize(posix.join(posix.dirname(f), path)).replace(/\/$/, '') : f;
        const ok = !path.startsWith('/') && known.has(target) && (!hash || !target.endsWith('.md') || anchors(target).has(hash));
        if (!ok) broken.push(`${f}:${n} ${href}`);
      }
    }
  }
  assert.deepEqual(broken, []);
});
