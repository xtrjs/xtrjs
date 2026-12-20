// The recommended configuration for .eslintrc (ESLint 8, the one in the React Native 0.89 template):
//
//   module.exports = {
//     root: true,
//     extends: ['@react-native', require.resolve('xtrjs/eslint/legacy')],
//   };
//
// .eslintrc only loads plugins by name, as `eslint-plugin-<name>` packages, and the XTR plugin ships inside
// the xtr package. When this file is loaded (before ESLint resolves its `plugins`), the name
// `eslint-plugin-xtrjs` starts resolving to ./index.cjs in this process; nothing else changes. With the flat config
// (eslint.config.js) this is not needed: import `xtrjs/eslint` and use `xtr.configs.recommended`.
'use strict';
const Module = require('node:module');
const path = require('node:path');

const NAME = 'eslint-plugin-xtrjs';
const PLUGIN = path.join(__dirname, 'index.cjs');

if (!Module._resolveFilename.__xtr) {
  const original = Module._resolveFilename;
  const resolver = function (request, ...rest) {
    if (request === NAME) return PLUGIN;
    return original.call(this, request, ...rest);
  };
  resolver.__xtr = true;
  Module._resolveFilename = resolver;
}

module.exports = require('./index.cjs').configs['recommended-legacy'];
