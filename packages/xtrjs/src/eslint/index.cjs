// XTR's ESLint plugin (`xtrjs/eslint`): the build errors in the editor and in `eslint .`.
//   - xtrjs/subset: in *.xtr.ts files, every compiler diagnostic (TSNxxx and TypeScript's with the
//     XTR options), with its position and its docs/errors page (see ./core.ts);
//   - xtrjs/prefer-nullish: in *.xtr.ts files, `x || d` where `x` is an optional number or string: a warning with
//     a `??` suggestion (see ./nullish.ts);
//   - xtrjs/boundary-cost: in *.xtr.ts files, an export that passes data that is costly to copy and does little with
//     it (TSN140, TSN141): a warning with a link to docs/boundary.md (see ./boundary.ts);
//   - xtrjs/no-prelude-outside: outside *.xtr.ts files, `i32`/`f64` used as values (TSN150: calls, references,
//     `typeof i32`): they do not exist there and `i32(x)` throws a ReferenceError at run time. Types are erased and are
//     fine. The same locations and the same message as xtrjs/babel and xtrjs/vitest (see ../prelude.ts).
// Flat config (ESLint >= 8.57, eslint.config.js): `...xtr.configs.recommended`.
// .eslintrc (ESLint 8, the React Native template): `extends: [..., require.resolve('xtrjs/eslint/legacy')]`
// (see ./legacy.cjs).
'use strict';
const path = require('node:path');
const { existsSync } = require('node:fs');

// require() of an ES module (Node >= 22.12). In the installed package core.ts is compiled to .js.
const core = require(existsSync(path.join(__dirname, 'core.js')) ? './core.js' : './core.ts');
const prelude = require(existsSync(path.join(__dirname, '../prelude.js')) ? '../prelude.js' : '../prelude.ts');

const { version } = require('../../package.json');

const PRELUDE = new Set(prelude.PRELUDE_VALUES);
const JS_TS = ['**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs', '**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'];

const filenameOf = (context) => context.filename ?? context.getFilename();
const sourceCodeOf = (context) => context.sourceCode ?? context.getSourceCode();

/** @type {import('eslint').Rule.RuleModule} */
const subset = {
  meta: {
    type: 'problem',
    // TSN090: the field of an exported class becomes `#private` (automatic only with `private`; see ./privates.ts).
    fixable: 'code',
    hasSuggestions: true,
    docs: {
      description: 'Report every XTR compiler diagnostic (TSNxxx, and TypeScript errors under the XTR options) in *.xtr.ts files while you type',
    },
    schema: [
      {
        type: 'object',
        properties: {
          project: { type: 'boolean', description: 'Also check against the other *.xtr.ts files of the app (TSN042: the same export in two files). Default true.' },
          typescript: { type: 'boolean', description: 'Also report TypeScript errors (TSxxxx) under the XTR compiler options. Default true.' },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const filename = filenameOf(context);
    if (!core.isXtr(filename)) return {};
    const opts = context.options[0] || {};
    return {
      Program() {
        for (const i of core.reports(filename, sourceCodeOf(context).text, opts)) {
          const a = i.fix;
          const fix = a && ((fixer) => a.changes.map((c) => fixer.replaceTextRange([c.start, c.end], c.text)));
          context.report({
            loc: { start: { line: i.line, column: i.column }, end: { line: i.endLine, column: i.endColumn } },
            message: i.message,
            ...(a && a.automatic && { fix }),
            ...(a && { suggest: [{ desc: a.title, fix }] }),
          });
        }
      },
    };
  },
};

/** @type {import('eslint').Rule.RuleModule} */
const preferNullish = {
  meta: {
    type: 'suggestion',
    hasSuggestions: true,
    docs: {
      description: 'Suggest `??` instead of `||` when the left side is an optional number or string: `||` also replaces 0, NaN and the empty string',
    },
    schema: [],
    messages: {
      nullish: '`||` also replaces 0, -0, NaN and the empty string, not only undefined/null (the left side is `{{typ}}`). If you only mean a missing value, use `??`',
      toChange: 'Replace `||` with `??`',
    },
  },
  create(context) {
    const filename = filenameOf(context);
    if (!core.isXtr(filename)) return {};
    const sourceCode = sourceCodeOf(context);
    return {
      Program() {
        for (const n of core.nullish(filename, sourceCode.text)) {
          context.report({
            loc: { start: sourceCode.getLocFromIndex(n.start), end: sourceCode.getLocFromIndex(n.end) },
            messageId: 'nullish',
            data: { typ: n.typ },
            suggest: [{ messageId: 'toChange', fix: (fixer) => n.changes.map((c) => fixer.replaceTextRange([c.start, c.end], c.text)) }],
          });
        }
      },
    };
  },
};

/** @type {import('eslint').Rule.RuleModule} */
const boundaryCost = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Warn when an export of a *.xtr.ts file copies more across JSI (records or strings in an Array, records per call) than the native work it does, so the call is likely slower than JavaScript',
    },
    schema: [],
  },
  create(context) {
    const filename = filenameOf(context);
    if (!core.isXtr(filename)) return {};
    const sourceCode = sourceCodeOf(context);
    return {
      Program() {
        for (const f of core.boundary(filename, sourceCode.text)) {
          context.report({ loc: { start: sourceCode.getLocFromIndex(f.start), end: sourceCode.getLocFromIndex(f.end) }, message: f.message });
        }
      },
    };
  },
};

/** Is the reference a type use (`x: f64`, `type T = typeof i32`) or a value evaluated at run time? */
function isType(ref) {
  if (ref.isTypeReference && !ref.isValueReference) return true;
  for (let n = ref.identifier.parent; n; n = n.parent) {
    if (n.type === 'TSTypeQuery') return true;
    if (!n.type.startsWith('TS') && n.type !== 'Identifier') return false;
  }
  return false;
}

/** A `declare` declaration (`declare function i32…`, `declare global { … }`): defines nothing at run time. */
function ambient(def) {
  for (let n = def.node; n; n = n.parent) {
    if (n.declare === true || n.type === 'TSDeclareFunction') return true;
    if (n.type === 'Program') break;
  }
  return false;
}

/** @type {import('eslint').Rule.RuleModule} */
const noPreludeOutside = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow the XTR prelude functions (i32, f64) as values outside *.xtr.ts files, where they do not exist at run time (TSN150); types are fine',
    },
    schema: [],
  },
  create(context) {
    const filename = filenameOf(context);
    if (!prelude.checkFile(filename)) return {};
    const sourceCode = sourceCodeOf(context);
    return {
      'Program:exit'(node) {
        let scope = sourceCode.getScope ? sourceCode.getScope(node) : context.getScope();
        while (scope.upper) scope = scope.upper;
        // Not declared in the file (references that reach the global scope unresolved), declared only as
        // globals in the config (with no definition in the code), or only with `declare`.
        const refs = scope.through.filter((r) => PRELUDE.has(r.identifier.name));
        const scopes = sourceCode.scopeManager ? sourceCode.scopeManager.scopes : [scope];
        for (const s of scopes) {
          for (const v of s.variables) {
            if (PRELUDE.has(v.name) && v.defs.every(ambient)) refs.push(...v.references);
          }
        }
        const seen = new Set();
        for (const ref of refs) {
          const id = ref.identifier;
          if (seen.has(id) || isType(ref)) continue;
          seen.add(id);
          const p = id.parent;
          const callCode = (p.type === 'CallExpression' || p.type === 'NewExpression') && p.callee === id;
          const d = { file: filename, line: id.loc.start.line, col: id.loc.start.column + 1, code: prelude.PRELUDE_CODE, message: prelude.preludeMessage(id.name, callCode) };
          context.report({ node: id, message: core.message(d) });
        }
      },
    };
  },
};

const plugin = {
  meta: { name: 'xtrjs', version },
  rules: { subset, 'prefer-nullish': preferNullish, 'boundary-cost': boundaryCost, 'no-prelude-outside': noPreludeOutside },
  configs: {},
};

// Flat config: `export default [ ...xtr.configs.recommended, … ]`. *.xtr.ts files need a TypeScript parser
// (the one from the app's config: typescript-eslint, @react-native/eslint-config…).
plugin.configs.recommended = [
  { name: 'xtrjs/subset', files: ['**/*.xtr.ts'], plugins: { xtrjs: plugin }, rules: { 'xtrjs/subset': 'error', 'xtrjs/prefer-nullish': 'warn', 'xtrjs/boundary-cost': 'warn' } },
  {
    name: 'xtrjs/no-prelude-outside',
    files: JS_TS,
    ignores: ['**/*.xtr.ts', '**/*.d.ts', '**/*.d.mts', '**/*.d.cts'],
    plugins: { xtrjs: plugin },
    rules: { 'xtrjs/no-prelude-outside': 'error' },
  },
];

// .eslintrc: patterns without "/" match in any folder.
plugin.configs['recommended-legacy'] = {
  plugins: ['xtrjs'],
  overrides: [
    { files: ['*.xtr.ts'], rules: { 'xtrjs/subset': 'error', 'xtrjs/prefer-nullish': 'warn', 'xtrjs/boundary-cost': 'warn' } },
    {
      files: ['*.js', '*.jsx', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.mts', '*.cts'],
      excludedFiles: ['*.xtr.ts', '*.d.ts', '*.d.mts', '*.d.cts'],
      rules: { 'xtrjs/no-prelude-outside': 'error' },
    },
  ],
};

module.exports = plugin;
