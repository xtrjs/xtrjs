// What the xtrjs/subset rule of the ESLint plugin (./index.cjs) checks: the same diagnostics as
// the build, computed with the compiler's code (no duplicated rules).
//   - the file on its own: `analyze`, the same as the Babel/Metro integration (TypeScript, the subset, Rust
//     generation, the C/JSI boundary and TSN044);
//   - together with the app's other *.xtr.ts files (those on disk, and this one with the editor's text), if the
//     file on its own has no errors: `validate`, the `xtr build` phases, which add what depends on several files
//     (TSN042: two files export the same name). As in the
//     build, these only show if the other files are clean too, and they appear in the file that comes later.
// The TypeScript program is its own (prelude, es2022 lib and compiler options), not typescript-eslint's:
// the app's has a different `lib`, different `types` and different options, and would give different errors.
// Content-based cache: the editor calls the rule on every keystroke, several times with the same text.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { CODES, ERROR_DOCS } from '../compiler/codes.ts';
import type { Diagnostic } from '../compiler/diagnostics.ts';
import { findXtr } from '../compiler/project.ts';
import { analyze, isXtr, sourceHash, validate } from '../compiler/xtr-file.ts';
import { fix, type Fix } from './privates.ts';

export { nullish } from './nullish.ts';
export { boundary } from './boundary.ts';

export { isXtr };

export type Options = {
  /** Also check against the app's other *.xtr.ts files (TSN042). Default: yes. */
  project?: boolean;
  /** Also report the TypeScript errors (TSxxxx) the compiler gives. Default: yes. */
  typescript?: boolean;
};

/** A diagnostic ready for ESLint: 1-based lines and 0-based columns, with its end. */
export type Report = {
  code: string;
  message: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  /** TSN090: the field becomes `#private` (see ./privates.ts). */
  fix?: Fix;
};

// The single-file cache: one entry per file (the latest version of its text).
const only = new Map<string, { hash: string; diags: Diagnostic[] }>();
// The project cache: per file, keyed by the fingerprint of this text and of the other files (path, mtime and size).
const set = new Map<string, { signature: string; diags: Diagnostic[] }>();
// The list of *.xtr.ts files of each app, scanned at most once every LIST_MS.
const lists = new Map<string, { t: number; files: string[] }>();
const LIST_MS = 2000;

/** Diagnostics for `filename` (with the editor's text), as the app build would give them. */
export function diagnosticsOf(filename: string, text: string, opts: Options = {}): Diagnostic[] {
  const file = resolve(filename);
  const hash = sourceHash(text);
  let s = only.get(file);
  if (!s || s.hash !== hash) {
    s = { hash, diags: analyze(file, text).diagnostics };
    only.set(file, s);
  }
  let out = s.diags;
  if (out.length === 0 && opts.project !== false) out = ofProject(file, text, hash);
  return opts.typescript === false ? out.filter((d) => d.code.startsWith('TSN')) : out;
}

/** The app folder: the nearest one with a package.json. */
function root(file: string): string | null {
  for (let d = dirname(file); ; d = dirname(d)) {
    if (existsSync(join(d, 'package.json'))) return d;
    if (dirname(d) === d) return null;
  }
}

function ofProject(file: string, text: string, hash: string): Diagnostic[] {
  const r = root(file);
  if (!r) return [];
  let l = lists.get(r);
  if (!l || Date.now() - l.t > LIST_MS) {
    l = { t: Date.now(), files: findXtr(r) };
    lists.set(r, l);
  }
  // Like the build: only if the file is one of the app's and there are others.
  if (!l.files.includes(file) || l.files.length < 2) return [];
  const others = l.files.filter((f) => f !== file);
  const signature = [hash, ...others.map((f) => {
    try {
      const st = statSync(f);
      return `${f}:${st.mtimeMs}:${st.size}`;
    } catch {
      return `${f}:-`;
    }
  })].join('|');
  const c = set.get(file);
  if (c && c.signature === signature) return c.diags;
  const diags = validate(l.files, { jsi: true, texts: new Map([[file, text]]) }).diagnostics.filter((d) => resolve(d.file) === file);
  set.set(file, { signature, diags });
  return diags;
}

// Each code's page: in the installed package, <xtr>/docs/errors; in the repository, <root>/docs/errors.
const DOCS = [new URL('../../docs/errors/', import.meta.url), new URL('../../../../docs/errors/', import.meta.url)]
  .map((u) => fileURLToPath(u))
  .find((d) => existsSync(d) && readdirSync(d).some((f) => /^TSN\d+\.md$/.test(f)));

/** Link to the code's page (file://…/docs/errors/TSNxxx.md) or, without the folder, its relative path. */
export function link(code: string): string | undefined {
  if (!CODES[code]) return undefined;
  return DOCS && existsSync(join(DOCS, `${code}.md`)) ? pathToFileURL(join(DOCS, `${code}.md`)).href : `${ERROR_DOCS}/${code}.md`;
}

/** The report text: `TSN011 message` and the help (the page, and whether it is not supported yet). */
export function message(d: Diagnostic): string {
  const url = link(d.code);
  if (!url) return `${d.code} ${d.message}`;
  return `${d.code} ${d.message} (${CODES[d.code] === 'pending' ? 'not supported yet — contributions welcome, ' : ''}see ${url})`;
}

/**
 * The diagnostics with their range: from the point the compiler gives to the end of the outermost node that starts
 * there (the whole `Array<f64>` type, the `==` operator…), without going past that line.
 */
export function reports(filename: string, text: string, opts: Options = {}): Report[] {
  const diags = diagnosticsOf(filename, text, opts);
  if (diags.length === 0) return [];
  const sf = ts.createSourceFile(filename, text, ts.ScriptTarget.ES2022, true);
  const lines = sf.getLineStarts();
  return diags.map((d) => {
    const line = Math.min(Math.max(d.line, 1), lines.length);
    const lineStart = lines[line - 1];
    const lineEnd = line < lines.length ? lines[line] : text.length;
    const pos = Math.min(lineStart + Math.max(d.col - 1, 0), text.length);
    let end = nodeEnd(sf, pos) ?? pos;
    const cut = text.slice(lineStart, lineEnd).replace(/\r?\n$/, '').length + lineStart;
    end = Math.min(Math.max(end, pos), cut);
    if (end === pos && pos < cut) end = pos + 1;
    const f = sf.getLineAndCharacterOfPosition(end);
    const a = fix(filename, text, d);
    return { code: d.code, message: message(d), line, column: pos - lineStart, endLine: f.line + 1, endColumn: f.character, ...(a && { fix: a }) };
  });
}

function nodeEnd(sf: ts.SourceFile, pos: number): number | undefined {
  let node: ts.Node = sf;
  for (;;) {
    const child: ts.Node | undefined = node.getChildren(sf).find((c) => c.getStart(sf) <= pos && pos < c.getEnd());
    if (!child) return undefined;
    if (child.getStart(sf) === pos && child.kind !== ts.SyntaxKind.SyntaxList) return child.getEnd();
    node = child;
  }
}
