// Names, the page map and the markdown plugins of the site. The page map is the one place that says which markdown file
// of the repository is which page: the rewrites of the config and the link rewriting below both use it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type MarkdownIt from 'markdown-it';
import { ref } from './version';

export const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO = resolve(SITE, '..');

export type Names = { brand: string; brandExpansion: string; package: string; cli: string; extension: string; repoUrl: string | null };
export const names: Names = JSON.parse(readFileSync(join(SITE, 'site.config.json'), 'utf8'));

/** English slugs for the measurement notes (the files keep their names in the repository). */
const MEASUREMENTS: Record<string, string> = {
  'devices-2026-12-13.md': 'device-round-2026-12-13.md',
  'praca-device-2026-12-13.md': 'praca-on-device-2026-12-13.md',
  'boundary-strings-typed-2026-12-13.md': 'boundary-copies-2026-12-13.md',
  'panics-2026-12-13.md': 'panic-inventory-2026-12-13.md',
  'imports-2026-12-13.md': 'imports-2026-12-13.md',
  'hermes-platform-2026-12-12.md': 'hermes-platform-calls-2026-12-12.md',
  'checks-device-2026-12-12.md': 'device-checks-2026-12-12.md',
  'store-phones-2026-12-17.md': 'store-phones-2026-12-17.md',
};

/** Top-level docs/ files that are pages (the others are not part of the site). */
const DOCS = ['quick-start.md', 'installation.md', 'ai-setup.md', 'your-first-file.md', 'stores.md', 'debugging.md', 'how-it-works.md', 'getting-started.md', 'tooling.md', 'troubleshooting.md', 'language.md', 'store.md', 'store-when-not.md', 'js-support.md', 'boundary.md', 'crash-reporting.md', 'roadmap.md'];

/** The URL path (as a .md path under the site) of a markdown file of the repository, or undefined if it is not a page. */
export function pageOf(repoPath: string): string | undefined {
  if (repoPath.startsWith('docs-site/pages/')) return repoPath.slice('docs-site/pages/'.length);
  if (repoPath.startsWith('docs/errors/') && repoPath.endsWith('.md')) return repoPath.slice('docs/'.length);
  if (repoPath.startsWith('docs/measurements/')) {
    const m = MEASUREMENTS[repoPath.slice('docs/measurements/'.length)];
    return m && `measurements/${m}`;
  }
  if (repoPath === 'CONTRIBUTING.md') return 'contributing.md';
  const top = repoPath.startsWith('docs/') ? repoPath.slice('docs/'.length) : '';
  return DOCS.includes(top) ? top : undefined;
}

/** srcExclude for srcDir = the repository: everything that is not docs/ or docs-site/pages/, and the non-pages inside. */
export function excluded(): string[] {
  const out = readdirSync(REPO).filter((e) => e !== 'docs' && e !== 'docs-site' && !pageOf(e)).map((e) => (statSync(join(REPO, e)).isDirectory() ? `${e}/**` : e));
  for (const e of readdirSync(join(REPO, 'docs'))) {
    const p = `docs/${e}`;
    if (statSync(join(REPO, p)).isDirectory()) {
      if (e !== 'errors' && e !== 'measurements') out.push(`${p}/**`);
    } else if (!pageOf(p)) out.push(p);
  }
  for (const e of readdirSync(join(REPO, 'docs/measurements'))) if (!pageOf(`docs/measurements/${e}`)) out.push(`docs/measurements/${e}`);
  for (const e of readdirSync(SITE)) if (e !== 'pages') out.push(`docs-site/${e}${statSync(join(SITE, e)).isDirectory() ? '/**' : ''}`);
  return out;
}

// ---- names ----

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TODAY = { package: 'xtrjs', cli: 'xtr', extension: '.xtr.ts' };

/** The names of code (commands, import paths, the file suffix) as configured; the identity while they are today's. */
export function codeNames(s: string): string {
  if (names.extension !== TODAY.extension) {
    const bare = names.extension.replace(/\.ts$/, '');
    s = s.replace(/\.xtr\.ts\b/g, names.extension).replace(/\.xtr(?=['"`)\s,;]|$)/gm, bare);
  }
  if (names.cli !== TODAY.cli) s = s.replace(/\b((?:npx|pnpm|yarn|bunx) )xtr\b/g, `$1${names.cli}`).replace(/^(\s*)xtr (?=init|doctor|build|compile|symbolicate|--)/gm, `$1${names.cli} `).replace(/`xtr (?=init|doctor|build|compile|symbolicate)/g, '`' + names.cli + ' ');
  if (names.package !== TODAY.package) {
    s = s
      .replace(/(['"`/])xtrjs(?=\/)/g, `$1${names.package}`)
      .replace(/(['"])xtrjs\1/g, `$1${names.package}$1`)
      .replace(/\bxtrjs-(?=<version>|\*|\d)/g, `${names.package}-`)
      .replace(/(npm (?:i|install) )xtrjs\b/g, `$1${names.package}`);
  }
  return s;
}

/** The brand in prose: whole-word "XTR" (not XTR_BUILD, XTRDisabled or code). */
export const brandText = (s: string) => (names.brand === 'XTR' ? s : s.replace(/\bXTR\b(?![_A-Za-z])/g, names.brand));

// ---- markdown ----

/** GitHub's heading ids, so the anchors the markdown files use on their own (#closures) work on the site. */
export function githubSlug(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

let diagnostics: Record<string, string[]> | undefined;
function diagnosticsOf(file: string): string[] {
  if (!diagnostics) {
    const dir = join(SITE, 'examples/rejections');
    const files = readdirSync(dir).filter((f) => f.endsWith('-before.xtr.ts')).map((f) => join(dir, f));
    diagnostics = JSON.parse(execFileSync(process.execPath, [join(SITE, 'scripts/diagnostics.ts'), ...files], { cwd: REPO, encoding: 'utf8', maxBuffer: 16 << 20 }));
  }
  const d = diagnostics![file];
  if (!d) throw new Error(`xtr-diagnostics: no such example ${file}`);
  return d;
}

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function markdownPlugins(md: MarkdownIt): void {
  // Links: relative links are written for the files in the repository (they work on their own on GitHub). Resolve
  // them from the file's real place: to the page's URL if the target is a page, else to the repository (a plain span
  // with the path, or a link if repoUrl is set).
  md.core.ruler.push('xtr-links-and-names', (state) => {
    const env = state.env as { path?: string; realPath?: string };
    const from = env.realPath ?? env.path;
    for (const block of state.tokens) {
      if (block.type === 'fence' && block.info.trim() !== 'xtr-diagnostics') block.content = codeNames(block.content);
      if (block.type !== 'inline' || !block.children) continue;
      const kids = block.children;
      for (let i = 0; i < kids.length; i++) {
        const t = kids[i];
        if (t.type === 'text') t.content = brandText(codeNames(t.content));
        else if (t.type === 'code_inline') t.content = codeNames(names.package === TODAY.package ? t.content : t.content.replace(/^xtrjs(?=\/)/, names.package));
        else if (t.type === 'link_open' && from) {
          const href = t.attrGet('href') ?? '';
          if (/^([a-z]+:|#|\/)/i.test(href)) continue;
          const [path, hash = ''] = href.split('#');
          const abs = resolve(dirname(from), decodeURIComponent(path));
          const rel = relative(REPO, abs).split('\\').join('/');
          if (rel.startsWith('..')) continue;
          const page = abs.endsWith('.md') ? pageOf(rel) : rel === 'docs/measurements' ? 'measurements/index.md' : undefined;
          if (page) {
            t.attrSet('href', `/${page}${hash ? '#' + hash : ''}`);
            continue;
          }
          const close = kids.findIndex((k, j) => j > i && k.type === 'link_close');
          if (names.repoUrl) {
            t.attrSet('href', `${names.repoUrl.replace(/\/$/, '')}/blob/${ref}/${rel}`);
            continue;
          }
          t.type = 'html_inline';
          t.content = `<span class="repo-path" title="${html(rel)} (in the repository)">`;
          if (close > 0) {
            kids[close].type = 'html_inline';
            kids[close].content = '</span>';
          }
        }
      }
    }
  });

  // ```xtr-diagnostics with a path under examples/: the compiler's own messages for that file, computed at build time.
  const fence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const t = tokens[idx];
    const src = (t as { src?: [string, string] }).src;
    if (src && existsSync(src[0]) && statSync(src[0]).isFile()) {
      // An included example (`<<< @/…`, optionally `#region`): read it here so region markers are dropped and the names
      // follow the config, as in written code blocks (VitePress itself reads included files only at render time).
      t.content = codeNames(snippet(readFileSync(src[0], 'utf8'), src[1]));
      delete (t as { src?: unknown }).src;
      env.includes?.push(src[0]);
    }
    if (t.info.trim() !== 'xtr-diagnostics') return fence(tokens, idx, options, env, self);
    const file = join(SITE, 'examples', t.content.trim());
    const lines = diagnosticsOf(file).map((l) => brandText(codeNames(l)));
    return `<div class="language-text vp-adaptive-theme xtr-diagnostics"><span class="lang">compiler</span><pre class="shiki"><code>${lines.map((l) => `<span class="line">${html(l)}</span>`).join('\n')}</code></pre></div>\n`;
  };
}

/** The text of an example file, or of one `// #region name` … `// #endregion` in it, without the marker lines. */
export function snippet(text: string, region?: string): string {
  const marker = /^\s*\/\/ #(end)?region\b/;
  let lines = text.replace(/\r\n/g, '\n').split('\n');
  if (region) {
    const from = lines.findIndex((l) => new RegExp(`^\\s*// #region ${region}\\s*$`).test(l));
    if (from < 0) throw new Error(`[docs] no region ${region}`);
    let depth = 0;
    let to = from + 1;
    for (; to < lines.length; to++) {
      if (/^\s*\/\/ #region\b/.test(lines[to])) depth++;
      else if (/^\s*\/\/ #endregion\b/.test(lines[to]) && depth-- === 0) break;
    }
    lines = lines.slice(from + 1, to);
    const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length));
    lines = lines.map((l) => l.slice(indent));
  }
  return lines.filter((l) => !marker.test(l)).join('\n').replace(/\n+$/, '') + '\n';
}
