// Status of each TSN code: "by design" (a language rule) or "pending" (not supported yet). Each
// code has its page in docs/errors/<code>.md (checked by tests/codes.test.ts).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type State = 'by design' | 'pending';

const D: State = 'by design';
const P: State = 'pending';

export const CODES: Record<string, State> = {
  TSN001: D, TSN002: D, TSN003: D, TSN004: D, TSN005: D,
  TSN006: P, TSN007: P, TSN008: P,
  TSN009: D, TSN010: D, TSN011: D, TSN012: D, TSN013: D, TSN014: D,
  TSN015: D, TSN016: D,
  TSN017: D, TSN018: D, TSN019: D, TSN020: D,
  TSN021: D, TSN022: D, TSN023: D, TSN024: D, TSN025: D, TSN027: D,
  TSN028: D, TSN029: D, TSN030: D, TSN031: D, TSN032: D, TSN033: D, TSN034: D,
  TSN040: D, TSN041: D, TSN042: D, TSN043: D, TSN044: D,
  TSN045: P, TSN046: D, TSN047: D, TSN048: P, TSN049: P,
  TSN050: D, TSN051: D, TSN052: D, TSN053: P, TSN054: D,
  // Classes. They start at 60.
  TSN060: D, TSN061: P, TSN062: D, TSN063: P, TSN064: D, TSN065: D,
  // Dates. They start at 70, like the new ABI codes.
  TSN071: D, TSN072: P,
  // Intl. They start at 80.
  TSN080: D, TSN081: P,
  // Generics (monomorphization, generics.ts).
  TSN082: D, TSN083: P,
  // State across calls (exported classes, docs/language.md#exported-classes-state-across-calls). They start at 90.
  TSN090: D, TSN091: P,
  // Borrows of parts of objects (`const r = rows[i]`). They start at 95.
  TSN095: D, TSN096: P,
  TSN099: P,
  // Imports between *.xtr.ts files (modules.ts): 100 by design, 101 not yet.
  TSN100: D, TSN101: P,
  // Top-level constants.
  TSN102: P,
  // `number` without choosing i32 or f64 (JS compatibility block). From 110 to 114.
  TSN110: D,
  // Unions, literal types and tuples (unions.ts). They start at 120.
  TSN120: P, TSN121: D, TSN122: P, TSN123: D, TSN124: P,
  // Closures (closures.ts): 115 sharing a variable that changes, 116 the boundary, 117 the dead zone, 118 not yet.
  TSN115: P, TSN116: D, TSN117: D, TSN118: P,
  // Typed JSON (json.ts). From 125 to 129 (TSN129 retired on 2026-12-13: JS and native now produce the same text).
  TSN125: D, TSN126: D, TSN127: P, TSN128: D,
  // Out-of-range indices (indices.ts). From 135 to 139.
  TSN135: D,
  // A narrowing that a call may have undone.
  TSN136: D,
  // Outside *.xtr.ts files (not from the compiler): the prelude's i32()/f64() used as a value in a normal file (../prelude.ts).
  TSN150: D,
  // Stores (`export class X extends Store`, store.ts).
  TSN151: D,
  // Tables of a store (`Table<T>`, `Row<T>`, `Rows<T>`, store.ts and types.ts): 152 the table, 153 flat rows, 154 rows.
  TSN152: D, TSN153: P, TSN154: D,
  // `Transient<T>` of `xtrjs/store` outside the type of a store's field (store.ts).
  TSN155: D,
};

/** Folder of the error pages (in the repository and inside the compiler package). */
export const ERROR_DOCS = 'docs/errors';

// The folder on disk: in the installed package, <xtr>/docs/errors; in the repository, <root>/docs/errors.
// With it the help gives an absolute path, which the terminal and the editor can open from the app.
const FOLDER = [new URL('../../docs/errors/', import.meta.url), new URL('../../../../docs/errors/', import.meta.url)]
  .map((u) => fileURLToPath(u))
  .find((d) => existsSync(join(d, 'TSN001.md')));

/** Path of a code's page: absolute if the folder exists, otherwise relative (docs/errors/TSNxxx.md). */
export function page(code: string): string {
  return FOLDER ? join(FOLDER, `${code}.md`) : `${ERROR_DOCS}/${code}.md`;
}

/** Help line for a code: the path to its page; `undefined` for TypeScript's own codes (TSxxxx). */
export function help(code: string): string | undefined {
  const state = CODES[code];
  if (!state) return undefined;
  const see = `see ${page(code)}`;
  return state === 'pending' ? `not supported yet — contributions welcome, ${see}` : see;
}
