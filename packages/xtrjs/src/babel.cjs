// XTR's Babel plugin (the default integration): in babel.config.js, `plugins: ['xtrjs/babel']`.
//
// It only touches *.xtr.ts files, before Babel parses them (parserOverride): it validates the subset and
//   - for a bundler (Metro, in development and production) adds the wrapper that uses global.__xtr.<fn>
//     if its fingerprint matches the file's, and otherwise the JS function (see ../transform.ts). Whether
//     there is native code is decided by the app build (XTR_BUILD: auto = Release only; always = Debug too),
//     not by the bundle: a Debug build without native code installs nothing and uses JS, so the bundle does
//     not depend on XTR_BUILD or on Metro's cache;
//   - in Jest and other tools leaves them as they are (plus module-local f64()/i32() at the end).
//   In both cases every JSON.parse checks the type the way native code does (see withCheckedJson in ../transform.ts).
// The added text goes at the end and `export` is replaced with spaces: lines and columns do not change.
//
// In other files (not in node_modules or .d.ts files) it rejects value uses of i32/f64 that reach the prelude
// global (TSN150, ../prelude.ts): they do not exist there and would throw a ReferenceError at run time. A name the
// file declares itself (a function, a parameter, an import from 'xtrjs/runtime') is fine, and so are types
// (`x: i32`). It only costs comparing the name of each identifier; the scope is checked when the name matches.
//
// Mode (development or production):
//   1. the `mode` option ('js' | 'native'), if given;
//   2. a bundler (caller.name === 'metro' or a caller with isDev, such as Expo): 'native' (the wrapper);
//   3. anything else (babel-jest, etc.): JS unless envName === 'production'. Jest uses envName 'test'.
'use strict';
const path = require('node:path');
const { existsSync } = require('node:fs');

// require() of an ES module (Node >= 22.18). In the installed package transform.ts is compiled to .js.
const core = require(existsSync(path.join(__dirname, 'transform.js')) ? './transform.js' : './transform.ts');
const prelude = require(existsSync(path.join(__dirname, 'prelude.js')) ? './prelude.js' : './prelude.ts');

const MODES = new Set(['js', 'native']);

function decideMode(api, options) {
  if (options.mode !== undefined) {
    if (!MODES.has(options.mode)) throw new Error(`xtrjs/babel: mode must be 'js' or 'native' (got ${JSON.stringify(options.mode)})`);
    return options.mode;
  }
  // api.caller and api.env register the value in Babel's configuration cache.
  const bundler = api.caller((c) => Boolean(c && (c.name === 'metro' || c.bundler === 'metro' || typeof c.isDev === 'boolean')));
  if (bundler) return 'native';
  return api.env() === 'production' ? 'native' : 'js';
}

// A subset error is not thrown from parserOverride: there Babel appends its own (unannotated) code
// frame to the message and Metro showed every error three times. It is stored per file and thrown
// when traversal of the program starts, where Babel only prepends the file name.
const pendingItems = new Map();

const NAMES = new Set(prelude.PRELUDE_VALUES);
// TypeScript nodes that contain values (anything else starting with TS is a type, and is erased).
const TS_VALUE = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'TSParameterProperty',
  'TSEnumDeclaration',
  'TSEnumBody',
  'TSEnumMember',
  'TSModuleDeclaration',
  'TSModuleBlock',
  'TSExportAssignment',
  'TSImportEqualsDeclaration',
]);

/** Is the identifier inside a type or a `declare` declaration (both erased)? Only called when the name matches. */
function inType(p) {
  for (let q = p.parentPath; q; q = q.parentPath) {
    const n = q.node;
    if (n.declare === true) return true;
    if (n.type.startsWith('TS') && !TS_VALUE.has(n.type)) return true;
    if ((n.type === 'ExportNamedDeclaration' || n.type === 'ExportSpecifier') && n.exportKind === 'type') return true;
  }
  return false;
}

/** A `declare function i32…` in the file defines nothing at run time. */
function ambient(binding) {
  for (let q = binding.path; q; q = q.parentPath) {
    if (q.node.declare === true || q.node.type === 'TSDeclareFunction') return true;
    if (q.isProgram()) break;
  }
  return false;
}

/**
 * Value uses of the prelude's i32/f64 (TSN150) in a regular file: collected during traversal and thrown at the
 * end, all at once, like subset errors. Also used by the xtrjs/metro transformer (without this plugin in
 * babel.config.js).
 */
function checkPrelude(api) {
  const bundler = api.caller((c) => Boolean(c && (c.name === 'metro' || c.bundler === 'metro' || typeof c.isDev === 'boolean')));
  return {
    name: 'xtr-prelude',
    pre(file) {
      this.xtrUses = prelude.checkFile(file.opts.filename || undefined) ? [] : null;
    },
    visitor: {
      Identifier(p, state) {
        if (!NAMES.has(p.node.name) || state.xtrUses == null) return;
        if (!p.isReferencedIdentifier() || inType(p)) return;
        const b = p.scope.getBinding(p.node.name);
        if (b && !ambient(b)) return;
        const loc = p.node.loc;
        if (!loc || state.xtrUses.some((u) => u.loc === loc)) return;
        const parent = p.parent;
        const callCode = (parent.type === 'CallExpression' || parent.type === 'NewExpression' || parent.type === 'OptionalCallExpression') && parent.callee === p.node;
        state.xtrUses.push({ loc, name: p.node.name, callCode });
      },
      Program: {
        exit(_path, state) {
          const uses = state.xtrUses;
          if (!uses || uses.length === 0) return;
          const file = state.filename ? path.resolve(state.filename) : 'unknown';
          const diags = uses
            .sort((a, b) => a.loc.start.line - b.loc.start.line || a.loc.start.column - b.loc.start.column)
            .map((u) => ({ file, line: u.loc.start.line, col: u.loc.start.column + 1, code: prelude.PRELUDE_CODE, message: prelude.preludeMessage(u.name, u.callCode) }));
          const e = new core.XtrSubsetError(diags, state.file.code, prelude.PRELUDE_TITLE);
          if (bundler) core.forBundler(e);
          throw e;
        },
      },
    },
  };
}

module.exports = function xtrBabel(api, options) {
  api.assertVersion(7);
  const mode = decideMode(api, options || {});
  // With Metro and Expo the message carries the annotated errors (see forBundler in ../transform.ts). Other
  // tools (Jest, the Babel CLI) get the list of errors with their help text.
  const bundler = api.caller((c) => Boolean(c && (c.name === 'metro' || c.bundler === 'metro' || typeof c.isDev === 'boolean')));
  const fromPrelude = checkPrelude(api);
  return {
    name: 'xtrjs',
    pre: fromPrelude.pre,
    parserOverride(code, parserOpts, parse) {
      const filename = parserOpts && parserOpts.sourceFileName;
      if (typeof filename !== 'string' || !core.isXtr(filename)) return undefined;
      const filePath = path.resolve(filename);
      let updated;
      try {
        updated = core.transformSource(filePath, code, { dev: mode === 'js' });
      } catch (e) {
        if (!(e instanceof core.XtrSubsetError)) throw e;
        if (bundler) core.forBundler(e);
        pendingItems.set(filePath, e);
        return parse(code, parserOpts);
      }
      return updated == null ? undefined : parse(updated, parserOpts);
    },
    visitor: {
      Identifier: fromPrelude.visitor.Identifier,
      Program: {
        enter(_path, state) {
          const filePath = state.filename && path.resolve(state.filename);
          const e = filePath && pendingItems.get(filePath);
          if (!e) return;
          pendingItems.delete(filePath);
          throw e;
        },
        exit: fromPrelude.visitor.Program.exit,
      },
    },
  };
};

module.exports.checkPrelude = checkPrelude;
