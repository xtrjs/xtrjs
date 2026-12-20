// XTR integration with Metro:
//
//   const { withXtr } = require('xtrjs/metro');
//   module.exports = withXtr(mergeConfig(getDefaultConfig(__dirname), config));
//
// It sets the transformer, keeps .xtr/ out of the bundle, and wraps the cache stores (imports.cjs): a *.xtr.ts made
// from imported *.xtr.ts files that changed since is transformed again, not read from the cache.
'use strict';
const os = require('node:os');
const path = require('node:path');
const { wrapStore } = require('./imports.cjs');

const TRANSFORMER = path.join(__dirname, 'transformer.cjs');

function withXtr(config) {
  const transformer = config.transformer || {};
  const previous = transformer.babelTransformerPath;
  // Metro workers inherit the main process environment: that is how they know whom to delegate to.
  if (previous && previous !== TRANSFORMER) process.env.XTR_UPSTREAM_TRANSFORMER = previous;
  const resolver = config.resolver || {};
  const blocked = resolver.blockList == null ? [] : Array.isArray(resolver.blockList) ? resolver.blockList : [resolver.blockList];
  const root = config.projectRoot || process.cwd();
  const cacheStores = withFreshImports(root, config.cacheStores);
  return {
    ...config,
    ...(cacheStores === undefined ? {} : { cacheStores }),
    // .xtr/ (output of `cli.ts build`: Rust crate, cargo target, pod) is not app code.
    resolver: { ...resolver, blockList: [...blocked, /[\\/]\.xtr[\\/]/] },
    transformer: { ...transformer, babelTransformerPath: TRANSFORMER },
  };
}

/**
 * The cache stores, wrapped so that a cached *.xtr.ts made from imported files that changed since is a miss
 * (imports.cjs). A list, the function form (`(MetroCache) => [...]`), or none: Metro's default, a FileStore in the
 * temporary folder, as metro-config makes it.
 */
function withFreshImports(root, stores) {
  const wrap = (list) => (Array.isArray(list) ? list.map((s) => wrapStore(root, s)) : list);
  if (Array.isArray(stores)) return wrap(stores);
  if (typeof stores === 'function') return (cache) => wrap(stores(cache));
  if (stores != null) return stores;
  let MetroCache;
  try {
    MetroCache = require(require.resolve('metro-cache', { paths: [root, __dirname] }));
  } catch {
    return undefined;
  }
  return wrap([new MetroCache.FileStore({ root: path.join(os.tmpdir(), 'metro-cache') })]);
}

module.exports = { withXtr, TRANSFORMER };
