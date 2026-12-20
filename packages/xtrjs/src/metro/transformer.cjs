// babelTransformerPath for Metro: *.xtr.ts files go through core.ts (validation and the wrapper with a JS
// fallback, in both development and production: the build decides about native, see ../babel.cjs); everything else
// goes as is to React Native's Babel transformer, with the prelude check (TSN150: i32()/f64() used as values outside
// a *.xtr.ts, see ../prelude.ts) as one more plugin, even if babel.config.js does not include xtrjs/babel.
'use strict';
const { createHash } = require('node:crypto');
const { existsSync, readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
// require() of an ES module: Node >= 22.18 (require(esm) without a flag and, in the monorepo, type stripping of
// transform.ts). In the installed package transform.ts is compiled to transform.js.
const core = require(existsSync(path.join(__dirname, '../transform.js')) ? '../transform.js' : '../transform.ts');
const { checkPrelude } = require('../babel.cjs');
const { record } = require('./imports.cjs');
// Package sources (compiler, transform and integrations): they make up the cache key.
const SRC = path.join(__dirname, '..');

const UPSTREAM = '@react-native/metro-babel-transformer';

/** The transformer to delegate to: the one the config had (withXtr leaves it in the environment) or RN's. */
function upstream(projectRoot) {
  const id = process.env.XTR_UPSTREAM_TRANSFORMER || UPSTREAM;
  return require(require.resolve(id, { paths: [projectRoot || process.cwd(), __dirname] }));
}

// The compiler sources are part of the cache key: changing a rule invalidates what was transformed.
let sourcesKey;
function compilerKey() {
  if (sourcesKey) return sourcesKey;
  const h = createHash('sha256');
  for (const f of readdirSync(SRC, { recursive: true }).map(String).sort()) {
    if (/\.(ts|js|cjs)$/.test(f)) h.update(f).update(readFileSync(path.join(SRC, f)));
  }
  return (sourcesKey = h.digest('hex'));
}

exports.transform = function transform(args) {
  const { filename, src, options } = args;
  const abs = path.resolve(options.projectRoot || process.cwd(), filename);
  let updated;
  let imported = [];
  try {
    updated = core.transformSource(abs, src, { dev: false, imported: (f) => (imported = f) });
  } catch (e) {
    // The message carries the annotated errors, for the terminal and the red screen (see ../transform.ts).
    if (e instanceof core.XtrSubsetError) core.forBundler(e);
    throw e;
  }
  // The files this text was made from, for withXtr's cache stores (imports.cjs). At the end: no line moves.
  if (updated != null && imported.length) updated += record(options.projectRoot || process.cwd(), imported);
  if (updated != null) return upstream(options.projectRoot).transform({ ...args, src: updated });
  return upstream(options.projectRoot).transform({ ...args, plugins: [...(args.plugins || []), checkPrelude] });
};

exports.getCacheKey = function getCacheKey(opts) {
  const up = upstream(opts && opts.projectRoot);
  return [up.getCacheKey ? up.getCacheKey(opts) : '', compilerKey()].join('$');
};
