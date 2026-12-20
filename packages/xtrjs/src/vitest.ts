// Vite plugin for Vitest (and any Vite-based tool): in vitest.config.ts,
//
//   import xtr from 'xtrjs/vitest';
//   export default defineConfig({ plugins: [xtr()] });
//
// Does to *.xtr.ts files what xtrjs/babel does in Jest: validates the subset (a subset error fails the test with its
// TSN code) and adds module-local f64()/i32(), so `import 'xtrjs/runtime'` is not needed. The text is appended at
// the end: lines and columns do not change. `enforce: 'pre'`: it receives the original TypeScript, before esbuild.
// In other files (outside node_modules) it rejects i32()/f64() used as values (TSN150, see ./prelude.ts), like xtrjs/babel.
import { PRELUDE_TITLE, preludeUses } from './prelude.ts';
import { isXtr, transformSource, XtrSubsetError } from './transform.ts';

const JS_TS = /\.[cm]?[jt]sx?$/;

export type PluginXtr = { name: string; enforce: 'pre'; transform(code: string, id: string): { code: string; map: null } | null };

export default function xtr(): PluginXtr {
  return {
    name: 'xtrjs',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!isXtr(file)) {
        if (!JS_TS.test(file) || file.startsWith('\0')) return null;
        const uses = preludeUses(file, code);
        if (uses.length) throw new XtrSubsetError(uses, code, PRELUDE_TITLE);
        return null;
      }
      const out = transformSource(file, code, { dev: true });
      return out == null ? null : { code: out, map: null };
    },
  };
}
