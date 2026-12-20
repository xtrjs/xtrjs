// `npm run docs:versions`: the documentation site with every version, as React Native does it, in build/site/.
//
//   /          the latest release line (the newest tag vX.Y.Z of the highest line with a stable release, or the
//              highest beta line while there is no stable one)
//   /next/     main, ahead of every release
//   /X.Y/      every other release line, from its newest tag
//
// Each version is built from its own sources (a git worktree of the tag), so an old version shows exactly the docs
// that shipped with it. With no tags yet the site has a single version, main, at /.
//
// XTR_DOCS_HOSTNAME (for example https://xtrjs.github.io/xtrjs) is the site's address: the version menu, the sitemap
// and the canonical links use it, and its path (/xtrjs; none on a domain of its own) goes before every link. Requires the tags in the checkout (in CI: fetch-depth: 0).
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = resolve(root, process.env.XTR_DOCS_OUT || 'build/site');
const hostname = (process.env.XTR_DOCS_HOSTNAME || '').replace(/\/$/, '');
const prefix = hostname ? new URL(hostname).pathname.replace(/\/$/, '') : '';

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

// ---- versions ----

/** vX.Y.Z or vX.Y.Z-beta.N (other tags are ignored). */
function parse(tag) {
  const m = /^v(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.(\d+))?$/.exec(tag);
  return m && { tag, line: `${m[1]}.${m[2]}`, nums: [+m[1], +m[2], +m[3]], pre: m[4] ? [m[4], +m[5]] : null };
}
/** Semantic-version order: a pre-release comes before its release. */
function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] - b.nums[i];
  if (!a.pre || !b.pre) return (a.pre ? -1 : 0) - (b.pre ? -1 : 0);
  return a.pre[0] === b.pre[0] ? a.pre[1] - b.pre[1] : a.pre[0] < b.pre[0] ? -1 : 1;
}

const tags = git('tag', '--list', 'v*').split('\n').filter(Boolean).map(parse).filter(Boolean).sort(compare);
const lines = new Map(); // line → newest tag of that line
for (const t of tags) lines.set(t.line, t);
const byLine = [...lines.values()].sort((a, b) => compare(b, a));
const latest = byLine.find((t) => !t.pre) ?? byLine[0];

const builds = [];
if (!latest) builds.push({ label: 'next', path: '/', ref: 'HEAD', dir: root });
else {
  builds.push({ label: 'next', path: '/next/', ref: 'HEAD', dir: root });
  for (const t of byLine) builds.push({ label: t.line, path: t === latest ? '/' : `/${t.line}/`, ref: t.tag, tag: t.tag });
}
const versions = builds.map(({ label, path }) => ({ label, path }));
console.log(`docs: ${versions.map((v) => `${v.label} → ${v.path}`).join(', ')}`);

// ---- build ----

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'xtr-docs-'));

try {
  // The root first: the other versions are folders inside it.
  for (const b of [...builds].sort((x, y) => x.path.length - y.path.length)) {
    let dir = b.dir;
    if (b.tag) {
      dir = join(work, b.tag);
      run('git', ['worktree', 'add', '--detach', '--force', dir, b.tag], { cwd: root });
      if (!existsSync(join(dir, 'docs-site/.vitepress/version.ts'))) {
        console.warn(`docs: ${b.tag} predates versioned docs; skipped`);
        continue;
      }
      run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: dir });
      run('npm', ['ci', '--no-audit', '--no-fund', '--prefix', 'docs-site'], { cwd: dir });
    }
    console.log(`\ndocs: building ${b.label} (${b.ref}) at ${b.path}`);
    run('npm', ['--prefix', 'docs-site', 'run', 'build'], {
      cwd: dir,
      env: {
        ...process.env,
        XTR_DOCS_BASE: prefix + b.path,
        XTR_DOCS_PATH: b.path,
        XTR_DOCS_VERSION: b.label,
        XTR_DOCS_VERSIONS: JSON.stringify(versions),
        XTR_DOCS_LATEST: latest?.line ?? '',
        XTR_DOCS_REF: b.ref,
        XTR_DOCS_HOSTNAME: hostname,
      },
    });
    cpSync(join(dir, 'docs-site/.vitepress/dist'), join(out, b.path), { recursive: true });
  }

  writeFileSync(
    join(out, 'robots.txt'),
    `User-agent: *\nAllow: /\nDisallow: /next/\n${hostname ? `Sitemap: ${hostname}/sitemap.xml\n` : ''}`,
  );
} finally {
  for (const b of builds) if (b.tag && existsSync(join(work, b.tag))) run('git', ['worktree', 'remove', '--force', join(work, b.tag)], { cwd: root });
  rmSync(work, { recursive: true, force: true });
}
console.log(`\ndocs: ${out}`);
