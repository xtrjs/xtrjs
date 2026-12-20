// Strings: each function runs in Node and in Rust with the same inputs (ASCII, accents, emoji, lone
// surrogates, Unicode spaces) and the result is compared unit by unit (tests/strings.test.ts).

export type Hit = { at: i32; found: boolean };

export function echo(s: string): string {
  return s;
}

export function len(s: string): i32 {
  return s.length;
}

export function concat3(a: string, b: string, x: f64, k: i32, c: boolean): string {
  return a + b + x + k + c + (x + 1) + ((-k) | 0);
}

export function numFirst(x: f64, k: i32, s: string): string {
  // `1 + 2 + s` adds first (both are numbers) and then concatenates.
  return x + 1 + s + x + 1;
}

export function template(s: string, x: f64, k: i32, c: boolean): string {
  return `<${s}|${x}|${k}|${c}|${`in${s}`}|${s + x}>`;
}

export function compare(a: string, b: string): i32 {
  let r: i32 = 0;
  if (a === b) r |= 1;
  if (a !== b) r |= 2;
  if (a < b) r |= 4;
  if (a <= b) r |= 8;
  if (a > b) r |= 16;
  if (a >= b) r |= 32;
  return r;
}

export function build(n: i32, s: string): string {
  let out: string = '';
  for (let i: i32 = 0; i < n; i++) {
    out += s;
    out += i;
    out += ',';
  }
  return out;
}

export function aliasAppend(s: string): string {
  // `t` shares the string with `s`; writing to `t` does not change `s`.
  let t: string = s;
  t += '!';
  return s + '|' + t;
}

export function units(s: string, i: i32): string {
  return s.charAt(i) + '|' + s.charCodeAt(i) + '|' + (i >= 0 && i < s.length ? s[i] + '|' + s.codePointAt(i)! + '|' + s.at(i)! + '|' + s.at((-1 - i) | 0)! : '-');
}

export function search(s: string, p: string, k: i32): string {
  return s.indexOf(p) + ',' + s.indexOf(p, k) + ',' + s.lastIndexOf(p) + ',' + s.lastIndexOf(p, k) + '|' +
    s.includes(p) + s.includes(p, k) + s.startsWith(p) + s.startsWith(p, k) + s.endsWith(p) + s.endsWith(p, k);
}

export function cut(s: string, a: i32, b: i32): string {
  return s.slice(a) + '|' + s.slice(a, b) + '|' + s.substring(a) + '|' + s.substring(a, b) + '|' + s.slice() + '|' + s.substring(b, a);
}

export function spaces(s: string): string {
  return '[' + s.trim() + '][' + s.trimStart() + '][' + s.trimEnd() + ']';
}

export function pads(s: string, n: i32, f: string): string {
  return s.padStart(n) + '|' + s.padEnd(n) + '|' + s.padStart(n, f) + '|' + s.padEnd(n, f);
}

export function rep(s: string, n: i32): string {
  try {
    return s.repeat(n);
  } catch (e) {
    if (e instanceof RangeError) return 'RangeError';
    return 'other';
  }
}

export function replaces(s: string, p: string, r: string): string {
  return s.replace(p, r) + '|' + s.replaceAll(p, r) + '|' + s.concat(p, r, '!');
}

export function cases(s: string): string {
  return s.toUpperCase() + '|' + s.toLowerCase();
}

export function chars(a: i32, b: f64, c: i32): string {
  return String.fromCharCode(a, b, c) + '|' + String.fromCharCode() + '|' + String.fromCodePoint(0x1f600, 65, c & 0xffff);
}

export function codePoint(x: f64): string {
  try {
    return String.fromCodePoint(x);
  } catch (e) {
    if (e instanceof RangeError) return 'RangeError ' + e.message;
    return 'other';
  }
}

export function toStrings(x: f64, k: i32, c: boolean): string {
  return String(x) + '|' + x.toString() + '|' + String(k) + '|' + k.toString() + '|' + c.toString() + '|' + String(c) + '|' + String() + '|' + String('s');
}

export function radix(k: i32, r: i32): string {
  try {
    return k.toString(r);
  } catch (e) {
    if (e instanceof RangeError) return 'RangeError';
    return 'other';
  }
}

export function digits(x: f64, d: i32): string {
  try {
    return x.toFixed(d) + '|' + x.toExponential(d) + '|' + x.toExponential() + '|' + x.toPrecision((d + 1) | 0) + '|' + x.toPrecision() + '|' + x.toFixed();
  } catch (e) {
    if (e instanceof RangeError) return 'RangeError';
    return 'other';
  }
}

export function parse(s: string): string {
  return parseFloat(s) + '|' + Number(s) + '|' + parseInt(s) + '|' + parseInt(s, 16) + '|' + Number.parseInt(s, 2) + '|' + Number.parseFloat(s) + '|' + parseInt(s, 36.9);
}

export function sw(s: string): i32 {
  switch (s) {
    case 'a':
      return 1;
    case 'ñ':
      return 2;
    case '😀':
    case '\uD800':
      return 3;
    default:
      return 0;
  }
}

export function messages(s: string, x: f64): string {
  try {
    if (x > 0) throw new RangeError(`x=${x} s=${s}`);
    if (x < 0) throw new TypeError(s);
    throw new Error();
  } catch (e) {
    if (e instanceof Error) return e.name + ':' + e.message + ':' + (e as Error).message.length;
    return '?';
  }
}

export function uncaught(s: string): string {
  if (s.length > 2) throw new SyntaxError('too long: ' + s);
  return s;
}

export function viaHelper(s: string): string {
  return wrap(s, '[') + wrap(wrap(s, '('), '{');
}

function wrap(s: string, open: string): string {
  return open + s + open;
}

export function hit(s: string, p: string): Hit {
  const at: i32 = s.indexOf(p);
  return { at, found: at >= 0 };
}

export function joinNums(a: Float64Array, b: Int32Array): string {
  return a.join() + '|' + a.join(' - ') + '|' + b.join('') + '|' + a.toString();
}

export function normalized(s: string): string {
  return s.normalize() + '|' + s.normalize('NFD') + '|' + s.normalize('NFKC') + '|' + s.normalize('NFKD');
}

export function badForm(s: string, f: string): string {
  try {
    return s.normalize(f);
  } catch (e) {
    if (e instanceof RangeError) return 'RangeError';
    return 'other';
  }
}

export function reduceStr(a: Int32Array): string {
  return a.reduce((acc, v) => acc + v + ';', '');
}
