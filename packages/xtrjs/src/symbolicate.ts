// `xtr symbolicate`: native frames of the generated Rust back to the *.xtr.ts (docs/crash-reporting.md). A crash
// reporter (Sentry, Crashlytics, Bugsnag) or atos/llvm-symbolizer give a native frame as a Rust function and, with the
// line tables of the release profile, a line of the generated lib.rs (`xtr_out::areaOf … lib.rs:1234`). The
// compiler marks the Rust of each line of a .xtr.ts with `/* xtr: areaOf @ src/geometry.xtr.ts:12 */`: a frame's line
// is the one of the last mark before it in its Rust function, and a frame with only a name (no line tables) maps to the
// first mark of that function.

const MARK = /\/\* xtr: (.*?) @ (.*?):(\d+) \*\//g;
/** The start of a Rust function at the top level of lib.rs (every function the compiler generates for XTR code). */
const FUNCTION = /^(?:pub(?:\([a-z]+\))? )?(?:unsafe )?(?:extern "C" )?fn ([A-Za-z_][A-Za-z0-9_]*)/;
/** A reference to a line of lib.rs in a stack trace: `lib.rs:1234`, `…/src/lib.rs:1234:9`. */
const REFERENCE = /(?:^|[\s(@'"[])(?:[^\s()'"[\]]*[\\/])?lib\.rs:(\d+)(?::\d+)?/g;

type Mapping = { lines: (string | undefined)[]; functions: Map<string, string> };

/**
 * For each line of lib.rs (from 1), the .xtr.ts function and line of the last mark at or before it inside its Rust
 * function (before the first mark: that one); and for each Rust function with marks, its first mark.
 */
function map(librs: string): Mapping {
  const ls = librs.split('\n');
  const marks = ls.map((l) => [...l.matchAll(MARK)].map((m) => `${m[1]} (${m[2]}:${m[3]})`));
  const functions = new Map<string, string>();
  let actual: string | undefined;
  for (let i = 0; i < ls.length; i++) {
    const f = FUNCTION.exec(ls[i]);
    if (f) actual = f[1];
    if (actual !== undefined && marks[i].length && !functions.has(actual)) functions.set(actual, marks[i][0]);
  }
  // A function that can recurse is split in two (recursion.ts): the wrapper `f` checks the stack and calls `tsn_r_f`,
  // which has the body; a frame of either maps to the XTR function.
  for (const [f, target] of [...functions]) if (f.startsWith('tsn_r_') && !functions.has(f.slice(6))) functions.set(f.slice(6), target);
  const lines: (string | undefined)[] = [undefined];
  let latest: string | undefined;
  for (let i = 0; i < ls.length; i++) {
    const f = FUNCTION.exec(ls[i]);
    if (f) latest = functions.get(f[1]);
    if (marks[i].length) latest = marks[i][marks[i].length - 1];
    lines.push(latest);
  }
  return { lines, functions };
}

/** Length-prefixed identifiers (`6areaOf`, v0 `_`-separated ones too) from position `i` of `s`. */
function identifiers(s: string, i: number): string[] {
  const out: string[] = [];
  for (;;) {
    const m = /^(\d+)_?/.exec(s.slice(i));
    if (!m) return out;
    const n = Number(m[1]);
    out.push(s.slice(i + m[0].length, i + m[0].length + n));
    i += m[0].length + n;
  }
}

/** The Rust function of the generated crate that a frame names, in any of the forms crash tools print. */
function rustFunc(l: string): string | undefined {
  // v0 mangling (Rust's default): `_RNvCs…_7xtr_out4deep`, `_RNvNtCs…_7xtr_out3ffi8xtr_deep`.
  const v0 = /_R[A-Za-z0-9_]*?7xtr_out/.exec(l);
  if (v0) return identifiers(l, v0.index + v0[0].length).filter((x) => x !== 'ffi')[0];
  // Legacy mangling: `_ZN7xtr_out6areaOf17h0123456789abcdefE`.
  const legacy = /_ZN7xtr_out/.exec(l);
  if (legacy) return identifiers(l, legacy.index + legacy[0].length).filter((x) => x !== 'ffi')[0];
  // Demangled: `xtr_out::areaOf`, `xtr_out::ffi::xtr_areaOf`, `xtr_out::areaOf::h0123…`.
  return /xtr_out::(?:ffi::)?([A-Za-z_][A-Za-z0-9_]*)/.exec(l)?.[1];
}

/** `text` (a stack trace, one frame per line) with ` → areaOf (src/geometry.xtr.ts:12)` after each XTR frame. */
export function symbolicate(text: string, librs: string): string {
  const { lines, functions } = map(librs);
  return text
    .split('\n')
    .map((l) => {
      const refs = [...l.matchAll(REFERENCE)];
      // (The registry's wrapper of an export, `ffi::xtr_areaOf`, maps to the export.)
      const f = rustFunc(l) ?? '';
      const targets = refs.length ? refs.map((m) => lines[Number(m[1])]) : [functions.get(f) ?? functions.get(f.replace(/^xtr_/, ''))];
      const ok = targets.filter((x): x is string => x !== undefined);
      return ok.length ? `${l} → ${ok.join(' → ')}` : l;
    })
    .join('\n');
}
