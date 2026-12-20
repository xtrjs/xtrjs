// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/platform.ts with exports prefixed p6.
// The platform functions Hermes calls, called the same way from native code (tests/platform.test.ts):
// upper case, lower case and the four normalizations of each code point (and of texts where the context changes the
// result), compared line by line with macOS's Hermes, which uses the same CoreFoundation.

function hex(s: string): string {
  let out = '';
  for (let i: i32 = 0; i < s.length; i++) {
    if (i > 0) out += '.';
    out += i32(s.charCodeAt(i)).toString(16);
  }
  return out;
}

/** The lines of the code points [from, to) whose result changes: `<point> <operation> <units>`. */
export function p6Points(from: i32, upTo: i32): string[] {
  const out: string[] = [];
  for (let c: i32 = from; c < upTo; c++) {
    const u = String.fromCodePoint(c);
    const m = u.toUpperCase();
    if (m !== u) out.push(`${c.toString(16)} U ${hex(m)}`);
    const n = u.toLowerCase();
    if (n !== u) out.push(`${c.toString(16)} L ${hex(n)}`);
    const shapes = ['NFC', 'NFD', 'NFKC', 'NFKD'];
    for (const f of shapes) {
      const r = u.normalize(f);
      if (r !== u) out.push(`${c.toString(16)} ${f} ${hex(r)}`);
    }
  }
  return out;
}

/** Texts where the result depends on the context or on more than one code point. */
export function p6Strings(): string[] {
  const cases = [
    'ΑΣ', 'ΑΣ Α', 'Σ', 'ΑΣ.', 'ΑΣ́', 'ὈΔΥΣΣΕΎΣ', 'İstanbul', 'Iı', 'ß', 'ﬃ', 'ŉ', 'ǰ̌', 'ΐ', '\u212b', '\u00c5', '\u00e9',
    'ẹ́', 'ḍ̇', 'ḍ̇', '한국어', '각', 'ｶﾞ', '①', '\uD800x', 'x\uDC00', '😀\uD83D',
    'Å̧', 'ﷺ', '𝐀𝐁', 'ǅǈǋ', 'ꭰ', 'İ̇', 'i̇', 'Ꭰ', 'ꮀ', 'ßİŉǰ',
  ];
  const out: string[] = [];
  for (const s of cases) {
    out.push(`${hex(s)} U ${hex(s.toUpperCase())} L ${hex(s.toLowerCase())}`);
    out.push(`${hex(s)} N ${hex(s.normalize())} ${hex(s.normalize('NFD'))} ${hex(s.normalize('NFKC'))} ${hex(s.normalize('NFKD'))}`);
    out.push(`${hex(s)} UL ${hex(s.toUpperCase().toLowerCase())} LU ${hex(s.toLowerCase().toUpperCase())}`);
  }
  // A long text with letters from many scripts, also mixed with ASCII.
  let length = '';
  for (let c = 0xa0; c < 0x2000; c += 7) length += String.fromCodePoint(c) + 'aZ';
  out.push(`length U ${hex(length.toUpperCase())}`);
  out.push(`length L ${hex(length.toLowerCase())}`);
  out.push(`length N ${hex(length.normalize('NFKD'))}`);
  return out;
}

/** The error of a normalization form that does not exist: its class and its message. */
export function p6BadShape(f: string): string {
  try {
    return 'a'.normalize(f);
  } catch (e) {
    if (e instanceof Error) return `${e.name}: ${e.message}`;
    return 'other';
  }
}

/** `s = s.toUpperCase()` and `return s.toLowerCase()`: in place natively when nobody else shares the string. */
export function p6InPlace(text: string): string {
  let s = text + '·x';
  s = s.toUpperCase();
  const copy = s;
  s = s.toLowerCase();
  return copy + '|' + s + '|' + (s + 'Ñ').toUpperCase() + '|' + text.toLowerCase();
}

export function p6Uppercase(text: string): string {
  return text.toUpperCase();
}

// With nested functions, functions as values and literal types: the same calls to
// the platform, also on a variable shared with a closure (a cell) and from a closure.
type Medium = 'bus' | 'train' | 'ñandú';
type Op = { f: (x: string) => string };
type Shape = 'NFD' | 'NFKC';

function label(m: Medium): string {
  return m.toUpperCase();
}

export function p6InClosures(text: string, t0: f64): string[] {
  const out: string[] = [];
  const mediums: Medium[] = ['bus', 'train', 'ñandú'];
  for (const m of mediums) out.push(`${label(m)} ${m.normalize('NFD').length}`);
  let m: Medium = 'ñandú';
  out.push(m.toUpperCase());
  m = 'train';
  out.push(m.toLowerCase());
  // A closure that reads a variable that changes (shared cell) and changes it with toUpperCase.
  let s = text;
  const see = (): string => s;
  s = s.toUpperCase();
  out.push(see());
  const shout = (): void => {
    s = s.toUpperCase() + '!';
  };
  shout();
  s = s.toLowerCase();
  out.push(see() + '|' + s);
  // Functions as values that call the platform.
  const ops: Op[] = [{ f: (x: string): string => x.toUpperCase() }, { f: (x: string): string => x.normalize('NFKD') }, { f: (x: string): string => x.normalize() }, { f: (x) => x.toLowerCase() }];
  for (const o of ops) out.push(o.f(text + 'ǅﬃ'));
  const shapes: Shape[] = ['NFD', 'NFKC'];
  for (const fm of shapes) {
    const g = (x: string): string => x.normalize(fm);
    out.push(g(text + 'ǅﬃ'));
  }
  // Local time from a closure: getHours, getTimezoneOffset and the local constructor.
  const d = new Date(t0);
  const hour = (days: f64): string => {
    d.setTime(t0 + days * 86400000);
    return `${d.getHours()}:${d.getMinutes()} ${d.getTimezoneOffset()} ${new Date(2024, 2, 31, i32(days) % 24, 30).getTime()}`;
  };
  for (let k: i32 = 0; k < 200; k++) out.push(hour(f64(k) * 1.7));
  function local(x: string): string {
    let y = x;
    y = y.toUpperCase();
    return y + x.toLowerCase();
  }
  out.push(local(text));
  return out;
}
import { f64, i32 } from '../../../../packages/xtrjs/types/runtime.ts';
