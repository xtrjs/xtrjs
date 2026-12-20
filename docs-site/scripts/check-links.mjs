// Checks every internal link of the built site (.vitepress/dist): the page exists and, with a #fragment, the id exists
// on that page. External links (http, https, mailto) are not followed: the site must build and work offline.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../.vitepress/dist');
if (!existsSync(DIST)) {
  console.error(`check-links: ${DIST} does not exist; run the build first`);
  process.exit(1);
}
const BASE = (process.env.XTR_DOCS_BASE || '/').replace(/\/?$/, '/');
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const pages = walk(DIST).filter((f) => f.endsWith('.html'));
const ids = new Map();
const idsOf = (file) => {
  if (!ids.has(file)) {
    const html = readFileSync(file, 'utf8');
    ids.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  }
  return ids.get(file);
};
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

let links = 0;
const broken = [];
for (const page of pages) {
  const html = readFileSync(page, 'utf8');
  for (const m of html.matchAll(/<a\s[^>]*?href="([^"]*)"/g)) {
    const href = decode(m[1]);
    if (/^(https?:|mailto:|tel:|javascript:)/i.test(href) || href === '') continue;
    links++;
    let [path, hash] = href.split('#');
    let target;
    if (path === '') target = page;
    else {
      path = decodeURIComponent(path.split('?')[0]);
      // With a base (/next/, /0.1/…) absolute links start with it; the files in dist do not.
      if (path.startsWith(BASE)) path = '/' + path.slice(BASE.length);
      target = path.startsWith('/') ? join(DIST, path) : resolve(dirname(page), path);
      if (target.endsWith('/') || (existsSync(target) && statSync(target).isDirectory())) target = join(target, 'index.html');
      else if (!/\.[a-z0-9]+$/i.test(target)) target += '.html';
    }
    const where = `${relative(DIST, page)}: ${href}`;
    if (!existsSync(target)) broken.push(`${where} (no such page)`);
    else if (hash && target.endsWith('.html') && !idsOf(target).has(decodeURIComponent(hash))) broken.push(`${where} (no #${decodeURIComponent(hash)} on ${relative(DIST, target)})`);
  }
}
if (broken.length) {
  console.error(`check-links: ${broken.length} broken of ${links} internal links in ${pages.length} pages:\n  ${broken.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-links: ${links} internal links in ${pages.length} pages, all resolve (pages and #anchors)`);
