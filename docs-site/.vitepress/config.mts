// The documentation website. Its pages are the markdown files of ../docs (the single source: they also read well on
// their own) plus the site-only pages in ../pages. Names come from ../site.config.json. Which version of the docs a
// build is comes from version.ts (scripts/build-docs.mjs builds them all into one site).
import { defineConfig, type DefaultTheme } from 'vitepress';
import { SITE, brandText, codeNames, excluded, githubSlug, markdownPlugins, names, pageOf } from './site';
import { banner, base, hostname, isRoot, versionMenu } from './version';

const B = names.brand;

const learn: DefaultTheme.SidebarItem[] = [
  { text: 'Quick start', link: '/quick-start' },
  { text: 'Installation', link: '/installation' },
  { text: 'Set up with an AI agent', link: '/ai-setup' },
  { text: 'Your first .xtr.ts file', link: '/your-first-file' },
  { text: 'Stores', link: '/stores' },
  { text: 'Debugging', link: '/debugging' },
];

const examples: DefaultTheme.SidebarItem[] = [
  { text: 'Overview', link: '/examples/' },
  { text: 'Word count and top words', link: '/examples/word-count' },
  { text: 'Geometry over columns', link: '/examples/geometry' },
  { text: 'State in an exported class', link: '/examples/stateful-class' },
  { text: 'JSON with a typed shape', link: '/examples/json' },
  { text: 'Async: off the JavaScript thread', link: '/examples/async' },
  { text: 'Imports between files', link: '/examples/imports' },
  { text: 'Enums, spread and rest', link: '/examples/enums-spread' },
  { text: 'Errors and crash reports', link: '/examples/errors' },
  { text: 'What to write instead', link: '/examples/fixes' },
];

const deepDive: DefaultTheme.SidebarItem[] = [
  { text: `How ${B} works`, link: '/how-it-works' },
  { text: 'Crossing the boundary', link: '/boundary' },
  { text: 'Memory', link: '/performance/memory' },
  { text: 'App size', link: '/performance/app-size' },
  { text: 'Performance', link: '/performance/' },
  { text: 'Case study: Praça', link: '/performance/praca' },
  { text: 'Crash reporting', link: '/crash-reporting' },
  { text: 'Design decisions', link: '/decisions/' },
  { text: 'Measurement notes', link: '/measurements/' },
];

const reference: DefaultTheme.SidebarItem[] = [
  { text: 'Language', link: '/language' },
  { text: 'Store API and behaviour', link: '/store' },
  { text: 'When not to use a store', link: '/store-when-not' },
  { text: 'JavaScript support', link: '/js-support' },
  { text: 'Error codes', link: '/errors/README' },
  { text: 'Setup in detail', link: '/getting-started' },
  { text: 'Tooling', link: '/tooling' },
  { text: 'Troubleshooting', link: '/troubleshooting' },
];

const community: DefaultTheme.SidebarItem[] = [
  { text: 'Contributing', link: '/contributing' },
  { text: 'Roadmap', link: '/roadmap' },
];

const sidebar: DefaultTheme.SidebarItem[] = [
  { text: 'Learn', items: learn },
  { text: 'Examples', collapsed: true, items: examples },
  { text: 'Deep dive', items: deepDive },
  { text: 'Reference', items: reference },
  { text: 'Community', items: community },
];

export default defineConfig({
  srcDir: '..',
  srcExclude: excluded(),
  rewrites: (page) => pageOf(page) ?? page,
  title: B,
  description: `${B} compiles a typed subset of TypeScript to Rust for React Native: the same file runs as JavaScript in Debug and natively in Release.`,
  lang: 'en',
  base,
  // /getting-started, not /getting-started.html: GitHub Pages serves the .html file at that address.
  cleanUrls: true,
  // Only the latest release (at the root) has a sitemap and is indexed; /next/ and older versions are not.
  ...(isRoot && hostname ? { sitemap: { hostname: `${hostname}/` } } : {}),
  lastUpdated: false,
  head: [
    ['meta', { name: 'theme-color', content: '#3a5ccc' }],
    ['link', { rel: 'icon', href: 'data:,' }],
    ...(isRoot ? [] : [['meta', { name: 'robots', content: 'noindex' }] as [string, Record<string, string>]]),
  ],
  markdown: {
    anchor: { slugify: githubSlug },
    theme: { light: 'github-light', dark: 'github-dark' },
    config: markdownPlugins,
  },
  // The brand in titles and in the frontmatter of the home page (the markdown plugin does the body).
  transformPageData(pageData) {
    const fix = (v: unknown): unknown =>
      typeof v === 'string' ? brandText(codeNames(v)) : Array.isArray(v) ? v.map(fix) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)])) : v;
    pageData.title = brandText(pageData.title);
    pageData.description = brandText(pageData.description);
    pageData.frontmatter = fix(pageData.frontmatter) as Record<string, unknown>;
    if (isRoot && hostname) {
      const path = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');
      pageData.frontmatter.head ??= [];
      (pageData.frontmatter.head as unknown[]).push(['link', { rel: 'canonical', href: `${hostname}/${path}` }]);
    }
  },
  themeConfig: {
    siteTitle: B,
    nav: [
      { text: 'Learn', items: [...learn, { text: 'Examples', link: '/examples/' }] },
      { text: 'Deep dive', items: deepDive },
      { text: 'Reference', items: reference },
      { text: 'Community', items: community },
      ...versionMenu(),
    ],
    sidebar,
    outline: { level: [2, 3] },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: 'https://github.com/xtrjs/xtrjs' }],
    footer: {
      message: `${B} is in public beta. Released under the MIT License. <a href="https://www.linkedin.com/in/juanpaternina/">Hire me</a> · <a href="https://www.buymeacoffee.com/juanpaternina">Buy Me a Coffee</a>`,
      copyright: 'Copyright © 2026 Juan Paternina',
    },
    docFooter: { prev: 'Previous', next: 'Next' },
    // Read by theme/index.ts.
    xtrBanner: banner(),
  },
  vite: {
    // Pages outside this folder (../docs) must still resolve Vue from this package's node_modules, and so must Vue's
    // own estree-walker (2): the repository's node_modules has another major version (3, through vitest), without the
    // default export Vue's compiler imports.
    build: { chunkSizeWarningLimit: 4096 },
    resolve: {
      alias: [
        { find: /^vue(\/.*)?$/, replacement: `${SITE}/node_modules/vue$1` },
        { find: /^estree-walker$/, replacement: `${SITE}/node_modules/estree-walker` },
      ],
      dedupe: ['vue'],
    },
    server: { watch: { ignored: ['**/target/**', '**/build/**', '**/.xtr/**', '**/Pods/**', '**/examples/rn-bench/**'] } },
  },
});
