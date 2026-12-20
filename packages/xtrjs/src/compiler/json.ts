// Typed JSON (JS compatibility block): `JSON.stringify(x)` of the language's types, with Hermes's exact
// text, and `JSON.parse(s) as T` (or `const x: T = JSON.parse(s)`), which reads the text natively straight into the declared
// type. Both are ports of Hermes (lib/VM/JSLib/RuntimeJSONStringify.cpp, JSONLexer.cpp and RuntimeJSONParse.cpp,
// identical in 0.5 and 0.9): same outputs, same errors and same messages. Design and differences: docs/language.md#json.
import ts from 'typescript';
import type { Diagnostic } from './diagnostics.ts';
import { rsUnits } from './strings.ts';
import {
  CLASSES, ELEM_RUST, type Elem, isIntl, fail, isArr, isCls, isCopy, isList, isLitTy, isMap, isOpt, isRec, isRow, isSet, isTup, isUni, type Lit, type OptTy, recRs, type RecTy, rustTy, tyName, tyOfAnnotation,
  type Field, type Ty, type UniTy,
} from './types.ts';
import { checker, isPlace, type FnEmitter, ident as identRs, stripParens } from './emit.ts';
import { type Class, isCollectionField } from './classes.ts';
import { withLiterals, annotationBoundary, rsLit, boundaryFieldType } from './unions.ts';

const K = ts.SyntaxKind;

/** The nesting level from which Hermes throws RangeError while converting (kMaxRecursionDepth_). */
const MAX_LEVEL = 512;

export const JSON_RUNTIME = `
// ---- JSON (compatibility block): ports of Hermes, RuntimeJSONStringify.cpp, JSONLexer.cpp and RuntimeJSONParse.cpp ----

/// The output of JSON.stringify: the text, the space (gap), the level (depthCount_), the open instances (for
/// cycles) and the first error (the rest of the conversion no longer writes objects).
/// \`length\`: the output already exceeds Hermes's length limit (TSN_STR_MAX); Hermes checks it when creating the string,
/// at the end, so an error of the conversion (a cycle, too much nesting) wins. Strings are no longer copied.
pub struct TsnJsonW { pub out: Vec<u16>, gap: Vec<u16>, level: u32, stack: Vec<*const ()>, err: Option<TsnErr>, length: bool }

impl TsnJsonW {
    pub fn new(gap: Vec<u16>) -> TsnJsonW { TsnJsonW { out: Vec::with_capacity(64), gap, level: 0, stack: Vec::new(), err: None, length: false } }
    #[inline] pub fn a(&mut self, s: &[u16]) { self.out.extend_from_slice(s); }
    #[inline] fn ascii(&mut self, s: &str) { self.out.extend(s.bytes().map(|b| b as u16)); }
    #[inline] pub fn null(&mut self) { self.ascii("null"); }
    #[inline] pub fn b(&mut self, x: bool) { self.ascii(if x { "true" } else { "false" }); }
    /// Str.9: a finite number as Number::toString; NaN and infinities, null.
    #[inline] pub fn f(&mut self, x: f64) { if x.is_finite() { tsn_f64_push(x, &mut self.out) } else { self.null() } }
    #[inline] pub fn i(&mut self, x: i32) {
        let mut buf = [0u16; 11];
        let mut k = buf.len();
        let mut n = (x as i64).unsigned_abs();
        loop { k -= 1; buf[k] = b'0' as u16 + (n % 10) as u16; n /= 10; if n == 0 { break; } }
        if x < 0 { k -= 1; buf[k] = b'-' as u16; }
        self.out.extend_from_slice(&buf[k..]);
    }
    /// Date.prototype.toJSON: toISOString of a valid date; null if it is not.
    pub fn date(&mut self, t: f64) { if t.is_finite() { let s = tsn_date_iso(t).unwrap_or_default(); self.s(&s) } else { self.null() } }
    /// Hermes's quoteStringForJSON: quotes, the short escapes, \\u00XX for the remaining control characters, and lone
    /// surrogates as \\udXXX (well-formed JSON.stringify, ES2019); a valid pair is copied as is.
    pub fn s(&mut self, v: &[u16]) {
        if self.length { return; }
        // A string that might not fit: it is measured whole (with its escapes) before writing it.
        if self.out.len() + 6 * v.len() + 2 > TSN_STR_MAX {
            let esc: usize = v.iter().map(|&c| if c >= 0x20 && c != 34 && c != 92 && !(0xD800..=0xDFFF).contains(&c) { 1 } else if matches!(c, 8 | 9 | 10 | 12 | 13 | 34 | 92) { 2 } else { 6 }).sum();
            if self.out.len() + esc + 2 > TSN_STR_MAX { self.length = true; return; }
        }
        let o = &mut self.out;
        o.push(34);
        let (n, mut i, mut ini) = (v.len(), 0, 0);
        const HEX: &[u8; 16] = b"0123456789abcdef";
        while i < n {
            let c = v[i];
            if (0xD800..=0xDFFF).contains(&c) {
                o.extend_from_slice(&v[ini..i]);
                if c <= 0xDBFF && i + 1 < n && (0xDC00..=0xDFFF).contains(&v[i + 1]) {
                    o.push(c);
                    o.push(v[i + 1]);
                    i += 2;
                } else {
                    o.extend_from_slice(&[92, 117, HEX[(c >> 12) as usize] as u16, HEX[((c >> 8) & 15) as usize] as u16, HEX[((c >> 4) & 15) as usize] as u16, HEX[(c & 15) as usize] as u16]);
                    i += 1;
                }
                ini = i;
                continue;
            }
            if c >= 0x20 && c != 34 && c != 92 { i += 1; continue; }
            o.extend_from_slice(&v[ini..i]);
            i += 1;
            ini = i;
            match c {
                92 => o.extend_from_slice(&[92, 92]),
                34 => o.extend_from_slice(&[92, 34]),
                8 => o.extend_from_slice(&[92, 98]),
                12 => o.extend_from_slice(&[92, 102]),
                10 => o.extend_from_slice(&[92, 110]),
                13 => o.extend_from_slice(&[92, 114]),
                9 => o.extend_from_slice(&[92, 116]),
                _ => o.extend_from_slice(&[92, 117, 48, 48, 48 + c / 16, HEX[(c % 16) as usize] as u16]),
            }
        }
        o.extend_from_slice(&v[ini..]);
        o.push(34);
    }
    fn indent(&mut self) {
        if self.gap.is_empty() { return; }
        self.out.push(10);
        for _ in 0..self.level { self.out.extend_from_slice(&self.gap); }
    }
    /// JA.4/JO.4: one more level, or Hermes's RangeError. Also false if there was already an error.
    fn opening(&mut self) -> bool {
        if self.err.is_some() { return false; }
        if self.level + 1 >= ${MAX_LEVEL} {
            self.err = Some(TsnErr::new(TsnErrKind::RangeError, "Maximum nesting level in JSON stringifyer exceeded"));
            return false;
        }
        self.level += 1;
        true
    }
    /// \`[\`: false if it is not opened (then nothing more of it is written).
    pub fn arr_ini(&mut self, n: usize) -> bool {
        if !self.opening() { return false; }
        self.out.push(91);
        if n > 0 { self.indent(); }
        true
    }
    #[inline] pub fn comma(&mut self) { self.out.push(44); self.indent(); }
    pub fn arr_end(&mut self, n: usize) { self.level -= 1; if n > 0 { self.indent(); } self.out.push(93); }
    /// \`{\`: the position after the brace (an object without properties goes back to it), or None if it is not opened.
    pub fn obj_ini(&mut self) -> Option<usize> {
        if !self.opening() { return None; }
        self.out.push(123);
        let b = self.out.len();
        self.indent();
        Some(b)
    }
    /// A property: the comma if it is not the first, the key (already quoted), \`:\` and the space if there is a gap.
    #[inline] pub fn key(&mut self, present: &mut bool, k: &[u16]) {
        if *present { self.comma(); }
        *present = true;
        self.out.extend_from_slice(k);
        self.out.push(58);
        if !self.gap.is_empty() { self.out.push(32); }
    }
    /// The key of a typed array index (\`"0"\`, \`"1"\`…).
    #[inline] pub fn key_i(&mut self, k: usize) {
        if k > 0 { self.comma(); }
        self.out.push(34);
        let (mut buf, mut j, mut n) = ([0u16; 20], 20, k);
        loop { j -= 1; buf[j] = b'0' as u16 + (n % 10) as u16; n /= 10; if n == 0 { break; } }
        self.out.extend_from_slice(&buf[j..]);
        self.out.extend_from_slice(&[34, 58]);
        if !self.gap.is_empty() { self.out.push(32); }
    }
    pub fn obj_end(&mut self, b: usize, present: bool) {
        self.level -= 1;
        if present { self.indent(); } else { self.out.truncate(b); }
        self.out.push(125);
    }
    /// A Map or a Set: an object without own enumerable properties, \`{}\` (with its level, as in Hermes).
    pub fn empty(&mut self) { if let Some(b) = self.obj_ini() { self.obj_end(b, false); } }
    /// Str.11: an instance already being converted further up is a cycle (Hermes's TypeError).
    pub fn enter(&mut self, p: *const ()) -> bool {
        if self.err.is_some() { return false; }
        if self.stack.contains(&p) {
            self.err = Some(TsnErr::new(TsnErrKind::TypeError, "cyclical structure in JSON object"));
            return false;
        }
        self.stack.push(p);
        true
    }
    #[inline] pub fn exits(&mut self) { self.stack.pop(); }
    pub fn end(self) -> Result<TsnStr, TsnErr> {
        match self.err {
            Some(e) => Err(e),
            None => if self.length || self.out.len() > TSN_STR_MAX { Err(tsn_str_too_long()) } else { Ok(TsnStr::from_vec(self.out)) },
        }
    }
    /// A type without instances, without 512 levels of nesting and with bounded output (no strings or collections): there is never
    /// an error.
    pub fn end_ok(self) -> TsnStr { TsnStr::from_vec(self.out) }
}

/// The gap for a numeric \`space\`: ToIntegerOrInfinity, between 0 and 10 spaces.
pub fn tsn_json_gap_n(x: f64) -> Vec<u16> {
    let k = if x.is_nan() { 0.0 } else { x.trunc() };
    vec![32; k.max(0.0).min(10.0) as usize]
}
/// The gap for a string \`space\`: its first 10 units.
pub fn tsn_json_gap_s(s: &[u16]) -> Vec<u16> { s[..s.len().min(10)].to_vec() }

// ---- JSON.parse: the whole text (Hermes's SyntaxErrors, with their message) into a tape of values, and then the
// tape into the declared type (TypeError if it does not fit). ----

/// A value on the tape. Arr(end, n)/Obj(end, n): \`end\` is the index after the value's last token; an object has
/// \`n\` key (Src/Esc) + value pairs. Src(i, n): units of the text; Esc(i, n): from strings with escapes.
#[derive(Clone, Copy, Debug)]
pub enum TsnJt { Null, True, False, Num(f64), Src(u32, u32), Esc(u32, u32), Arr(u32, u32), Obj(u32, u32) }

pub struct TsnJsonDoc<'a> { pub src: &'a [u16], pub t: Vec<TsnJt>, pub esc: Vec<u16> }

#[derive(Clone, Copy, PartialEq)]
enum TsnJk { Str, Num, True, False, Null, Comma, Colon, LBrace, RBrace, LSquare, RSquare, Eof }

#[cold]
#[inline(never)]
fn tsn_json_syntax(msg: &str, c: Option<u16>) -> TsnErr {
    let mut m: Vec<u16> = "JSON Parse error: ".encode_utf16().chain(msg.encode_utf16()).collect();
    if let Some(c) = c { m.push(c); }
    TsnErr::with(TsnErrKind::SyntaxError, TsnStr::from_vec(m))
}

/// Hermes's JSONLexer over UTF-16 units.
struct TsnJlex<'a, 'b> { src: &'a [u16], i: usize, k: TsnJk, first: u16, num: f64, s: TsnJt, esc: &'b mut Vec<u16> }

impl<'a, 'b> TsnJlex<'a, 'b> {
    #[inline]
    fn advance(&mut self) -> Result<(), TsnErr> {
        let src = self.src;
        let c = loop {
            if self.i >= src.len() { self.k = TsnJk::Eof; self.first = 0; return Ok(()); }
            let c = src[self.i];
            if c >= 0xFF { self.first = c; return Err(tsn_json_syntax("Unexpected character: ", Some(c))); }
            if c == 9 || c == 10 || c == 13 || c == 32 { self.i += 1; } else { break c; }
        };
        self.first = c;
        match c {
            34 => self.chain(),
            45 | 48..=57 => self.number(),
            116 => { self.k = TsnJk::True; self.word(b"true") }
            102 => { self.k = TsnJk::False; self.word(b"false") }
            110 => { self.k = TsnJk::Null; self.word(b"null") }
            44 => { self.k = TsnJk::Comma; self.i += 1; Ok(()) }
            58 => { self.k = TsnJk::Colon; self.i += 1; Ok(()) }
            123 => { self.k = TsnJk::LBrace; self.i += 1; Ok(()) }
            125 => { self.k = TsnJk::RBrace; self.i += 1; Ok(()) }
            91 => { self.k = TsnJk::LSquare; self.i += 1; Ok(()) }
            93 => { self.k = TsnJk::RSquare; self.i += 1; Ok(()) }
            _ => Err(tsn_json_syntax("Unexpected character: ", Some(c))),
        }
    }
    fn word(&mut self, w: &[u8]) -> Result<(), TsnErr> {
        let mut j = 0;
        while j < w.len() && self.i < self.src.len() {
            if self.src[self.i] != w[j] as u16 { return Err(tsn_json_syntax("Unexpected character: ", Some(self.src[self.i]))); }
            self.i += 1;
            j += 1;
        }
        if j < w.len() { return Err(tsn_json_syntax("Unexpected end of input", None)); }
        Ok(())
    }
    /// scanNumber: the consecutive characters [0-9+-.eE], and then fast_float (general format) must consume them all.
    fn number(&mut self) -> Result<(), TsnErr> {
        let src = self.src;
        let ini = self.i;
        let neg = src[self.i] == 45;
        if neg {
            self.i += 1;
            if self.i >= src.len() || !(48..=57).contains(&src[self.i]) { return Err(tsn_json_syntax("No digits after minus sign in JSON number", None)); }
        }
        let mut trivial = true;
        let mut integer: u64 = 0;
        while self.i < src.len() {
            let c = src[self.i];
            if (48..=57).contains(&c) {
                if integer > (u64::MAX - 9) / 10 { trivial = false; }
                integer = integer.wrapping_mul(10).wrapping_add((c - 48) as u64);
            } else if c == 45 || c == 43 || c == 46 || (c | 32) == 101 {
                trivial = false;
            } else {
                break;
            }
            self.i += 1;
        }
        let t = &src[ini..self.i];
        if t[0] == 48 && t.len() > 1 && (48..=57).contains(&t[1]) { return Err(tsn_json_syntax("Unexpected character in number: ", Some(t[1]))); }
        self.k = TsnJk::Num;
        if trivial {
            self.num = integer as f64 * if neg { -1.0 } else { 1.0 };
            return Ok(());
        }
        // -?d+(.d*)?([eE][+-]?d+)? whole (fast_float leaves out an exponent without digits: it would not consume it).
        let dig = |j: usize| j < t.len() && (48..=57).contains(&t[j]);
        let mut j = if neg { 1 } else { 0 };
        while dig(j) { j += 1; }
        if j < t.len() && t[j] == 46 { j += 1; while dig(j) { j += 1; } }
        if j < t.len() && (t[j] | 32) == 101 {
            let mut e = j + 1;
            if e < t.len() && (t[e] == 43 || t[e] == 45) { e += 1; }
            if dig(e) { while dig(e) { e += 1; } j = e; }
        }
        if j != t.len() { return Err(tsn_json_syntax("Invalid number input", None)); }
        // Only ASCII ([0-9+-.eE]): no memory allocation if it fits in 64 bytes.
        let mut buf = [0u8; 64];
        self.num = if t.len() <= buf.len() {
            for (b, &c) in buf.iter_mut().zip(t) { *b = c as u8; }
            ::std::str::from_utf8(&buf[..t.len()]).ok().and_then(|x| x.parse::<f64>().ok()).unwrap_or(f64::NAN)
        } else {
            t.iter().map(|&c| c as u8 as char).collect::<String>().parse::<f64>().unwrap_or(f64::NAN)
        };
        Ok(())
    }
    fn unicode(&mut self) -> Result<u16, TsnErr> {
        let mut v: u16 = 0;
        for _ in 0..4 {
            if self.i >= self.src.len() { return Err(tsn_json_syntax("Unexpected end of input", None)); }
            let c = self.src[self.i];
            // \`*iter_.cur | 32\`, like Hermes (also for the units that are not ASCII).
            let ch = (c | 32) as u32;
            let d = if (48..=57).contains(&ch) { ch - 48 } else if (97..=102).contains(&ch) { ch - 87 } else { return Err(tsn_json_syntax("Invalid unicode point character: ", Some(c))); };
            v = (v << 4).wrapping_add(d as u16);
            self.i += 1;
        }
        Ok(v)
    }
    fn chain(&mut self) -> Result<(), TsnErr> {
        let src = self.src;
        self.i += 1;
        let ini = self.i;
        loop {
            if self.i >= src.len() { return Err(tsn_json_syntax("Unexpected end of input", None)); }
            let c = src[self.i];
            if c == 34 {
                self.s = TsnJt::Src(ini as u32, (self.i - ini) as u32);
                self.i += 1;
                self.k = TsnJk::Str;
                return Ok(());
            }
            if c <= 0x1F { return Err(tsn_json_syntax("U+0000 thru U+001F is not allowed in string", None)); }
            if c == 92 { break; }
            self.i += 1;
        }
        let e0 = self.esc.len();
        self.esc.extend_from_slice(&src[ini..self.i]);
        loop {
            if self.i >= src.len() { return Err(tsn_json_syntax("Unexpected end of input", None)); }
            let c = src[self.i];
            if c == 34 {
                self.i += 1;
                self.s = TsnJt::Esc(e0 as u32, (self.esc.len() - e0) as u32);
                self.k = TsnJk::Str;
                return Ok(());
            }
            if c <= 0x1F { return Err(tsn_json_syntax("U+0000 thru U+001F is not allowed in string", None)); }
            if c != 92 { self.esc.push(c); self.i += 1; continue; }
            self.i += 1;
            if self.i >= src.len() { return Err(tsn_json_syntax("Unexpected end of input", None)); }
            let r = match src[self.i] {
                34 => 34, 47 => 47, 92 => 92, 98 => 8, 102 => 12, 110 => 10, 114 => 13, 116 => 9,
                117 => { self.i += 1; let u = self.unicode()?; self.esc.push(u); continue; }
                x => return Err(tsn_json_syntax("Invalid escape sequence: ", Some(x))),
            };
            self.esc.push(r);
            self.i += 1;
        }
    }
    #[cold]
    fn unexpected(&self) -> TsnErr {
        if self.k == TsnJk::Eof { tsn_json_syntax("Unexpected end of input", None) } else { tsn_json_syntax("Unexpected character: ", Some(self.first)) }
    }
}

impl<'a> TsnJsonDoc<'a> {
    /// Hermes's RuntimeJSONParser::parse, without a call stack (unlimited nesting, as there).
    pub fn parse(src: &'a [u16]) -> Result<TsnJsonDoc<'a>, TsnErr> {
        let mut t: Vec<TsnJt> = Vec::with_capacity(src.len() / 6 + 1);
        let mut esc: Vec<u16> = Vec::new();
        // Open containers: (index of their header on the tape, is object, elements).
        let mut stack: Vec<(usize, bool, u32)> = Vec::new();
        {
            let mut lx = TsnJlex { src, i: 0, k: TsnJk::Eof, first: 0, num: 0.0, s: TsnJt::Null, esc: &mut esc };
            lx.advance()?;
            'value: loop {
                match lx.k {
                    TsnJk::Str => { t.push(lx.s); lx.advance()?; }
                    TsnJk::Num => { t.push(TsnJt::Num(lx.num)); lx.advance()?; }
                    TsnJk::True => { t.push(TsnJt::True); lx.advance()?; }
                    TsnJk::False => { t.push(TsnJt::False); lx.advance()?; }
                    TsnJk::Null => { t.push(TsnJt::Null); lx.advance()?; }
                    TsnJk::LBrace => {
                        lx.advance()?;
                        if lx.k == TsnJk::RBrace {
                            t.push(TsnJt::Obj(t.len() as u32 + 1, 0));
                            lx.advance()?;
                        } else {
                            if lx.k != TsnJk::Str { return Err(tsn_json_syntax("Expect a string key in JSON object", None)); }
                            stack.push((t.len(), true, 0));
                            t.push(TsnJt::Obj(0, 0));
                            t.push(lx.s);
                            lx.advance()?;
                            if lx.k != TsnJk::Colon { return Err(tsn_json_syntax("Expect ':' after the key in JSON object", None)); }
                            lx.advance()?;
                            continue 'value;
                        }
                    }
                    TsnJk::LSquare => {
                        lx.advance()?;
                        if lx.k == TsnJk::RSquare {
                            t.push(TsnJt::Arr(t.len() as u32 + 1, 0));
                            lx.advance()?;
                        } else {
                            stack.push((t.len(), false, 0));
                            t.push(TsnJt::Arr(0, 0));
                            continue 'value;
                        }
                    }
                    TsnJk::Eof => return Err(tsn_json_syntax("Unexpected end of input", None)),
                    _ => return Err(lx.unexpected()),
                }
                // After a value: the root ends; an object or an array continues with \`,\` or closes.
                loop {
                    let Some(top) = stack.last_mut() else {
                        if lx.k != TsnJk::Eof { return Err(lx.unexpected()); }
                        break 'value;
                    };
                    top.2 += 1;
                    if top.1 {
                        if lx.k == TsnJk::Comma {
                            lx.advance()?;
                            if lx.k != TsnJk::Str { return Err(tsn_json_syntax("Expect a string key in JSON object", None)); }
                            t.push(lx.s);
                            lx.advance()?;
                            if lx.k != TsnJk::Colon { return Err(tsn_json_syntax("Expect ':' after the key in JSON object", None)); }
                            lx.advance()?;
                            continue 'value;
                        }
                        if lx.k != TsnJk::RBrace { return Err(lx.unexpected()); }
                        let (h, _, n) = *top;
                        t[h] = TsnJt::Obj(t.len() as u32, n);
                    } else {
                        if lx.k == TsnJk::Comma { lx.advance()?; continue 'value; }
                        if lx.k != TsnJk::RSquare { return Err(lx.unexpected()); }
                        let (h, _, n) = *top;
                        t[h] = TsnJt::Arr(t.len() as u32, n);
                    }
                    stack.pop();
                    lx.advance()?;
                }
            }
        }
        Ok(TsnJsonDoc { src, t, esc })
    }
    /// The index after the value that starts at \`i\`.
    #[inline] pub fn end(&self, i: usize) -> usize { match self.t[i] { TsnJt::Arr(f, _) | TsnJt::Obj(f, _) => f as usize, _ => i + 1 } }
    /// The units of a string on the tape (also a key).
    #[inline] pub fn text(&self, i: usize) -> Option<&[u16]> {
        match self.t[i] { TsnJt::Src(a, n) => Some(&self.src[a as usize..(a + n) as usize]), TsnJt::Esc(a, n) => Some(&self.esc[a as usize..(a + n) as usize]), _ => None }
    }
    /// The value of key \`k\` of the object at \`i\` (the last time it appears, as in JS), or None.
    pub fn search(&self, i: usize, k: &[u16]) -> Option<usize> {
        let TsnJt::Obj(_, n) = self.t[i] else { return None };
        let (mut j, mut r) = (i + 1, None);
        for _ in 0..n {
            if self.text(j) == Some(k) { r = Some(j + 1); }
            j = self.end(j + 1);
        }
        r
    }
    #[cold]
    #[inline(never)]
    pub fn bad(&self, i: usize, expected: &str) -> TsnJsonBad {
        let seen = match self.t[i] {
            TsnJt::Null => "null".to_string(),
            TsnJt::True => "true".to_string(),
            TsnJt::False => "false".to_string(),
            TsnJt::Num(x) => format!("the number {}", tsn_f64_str(x).to_lossy()),
            // Quoted like JSON.stringify (the same text as the JavaScript version of the file).
            TsnJt::Src(..) | TsnJt::Esc(..) => { let mut w = TsnJsonW::new(Vec::new()); w.s(self.text(i).unwrap_or(&[])); format!("the string {}", String::from_utf16_lossy(&w.out)) }
            TsnJt::Arr(_, n) => format!("an array of {} elements", n),
            TsnJt::Obj(..) => "an object".to_string(),
        };
        TsnJsonBad(Box::new((expected.to_string(), seen, Vec::new())))
    }
    #[inline] pub fn num(&self, i: usize) -> Result<f64, TsnJsonBad> { match self.t[i] { TsnJt::Num(x) => Ok(x), _ => Err(self.bad(i, "a number")) } }
    pub fn i32(&self, i: usize) -> Result<i32, TsnJsonBad> {
        match self.t[i] {
            TsnJt::Num(x) if x == x.trunc() && x >= -2147483648.0 && x <= 2147483647.0 && !(x == 0.0 && x.is_sign_negative()) => Ok(x as i32),
            _ => Err(self.bad(i, "an integer (i32)")),
        }
    }
    #[inline] pub fn bool(&self, i: usize) -> Result<bool, TsnJsonBad> { match self.t[i] { TsnJt::True => Ok(true), TsnJt::False => Ok(false), _ => Err(self.bad(i, "a boolean")) } }
    #[inline] pub fn str(&self, i: usize) -> Result<TsnStr, TsnJsonBad> { match self.text(i) { Some(s) => Ok(TsnStr::from_slice(s)), None => Err(self.bad(i, "a string")) } }
    #[inline] pub fn is_null(&self, i: usize) -> bool { matches!(self.t[i], TsnJt::Null) }
    /// An array: (index of its first element, elements).
    #[inline] pub fn arr(&self, i: usize, expected: &str) -> Result<(usize, u32), TsnJsonBad> { match self.t[i] { TsnJt::Arr(_, n) => Ok((i + 1, n)), _ => Err(self.bad(i, expected)) } }
    /// An object: (index of its first key, pairs).
    #[inline] pub fn obj(&self, i: usize, expected: &str) -> Result<(usize, u32), TsnJsonBad> { match self.t[i] { TsnJt::Obj(_, n) => Ok((i + 1, n)), _ => Err(self.bad(i, expected)) } }
}

/// A valid JSON that is not of the declared type: what was expected, what was there and where (the segments, from the value to the root).
pub struct TsnJsonBad(Box<(String, String, Vec<String>)>);
impl TsnJsonBad {
    #[cold]
    pub fn missing(expected: &str) -> TsnJsonBad { TsnJsonBad(Box::new((expected.to_string(), "no value (the key is missing)".to_string(), Vec::new()))) }
    #[cold]
    pub fn at_key(mut self, k: &str) -> TsnJsonBad { self.0 .2.push(format!(".{}", k)); self }
    #[cold]
    pub fn ix(mut self, k: u32) -> TsnJsonBad { self.0 .2.push(format!("[{}]", k)); self }
    #[cold]
    #[inline(never)]
    pub fn error(self, typ: &str) -> TsnErr {
        let (expected, seen, path) = *self.0;
        let loc: String = path.iter().rev().map(|s| s.as_str()).collect();
        TsnErr::owned(TsnErrKind::TypeError, format!("JSON.parse: the JSON does not match the type {}: at {}expected {}, got {}", typ, if loc.is_empty() { "$ ".to_string() } else { format!("{}{}: ", "$", &loc) }, expected, seen))
    }
}
`;

// ---------------------------------------------------------------- registry of generated functions

type Generated = {
  used: boolean;
  fns: string[];
  names: Map<string, string>;
  n: number;
  js: JsonJs;
};
const freshOnes = (): Generated => ({ used: false, fns: [], names: new Map(), n: 0, js: { sites: [], fns: new Map() } });
let GEN: Generated = freshOnes();

export function resetJson() {
  GEN = freshOnes();
}

/** The JSON runtime and the functions for each type, if some function uses JSON. */
export function pendingJson(): string[] {
  return GEN.used ? [JSON_RUNTIME, ...GEN.fns] : [];
}

/** A key that identifies a type (with its literals, which matter when reading). */
function keyTy(t: Ty): string {
  if (typeof t === 'string') return t;
  if (isLitTy(t)) return `lit(${t.lit}:${JSON.stringify(t.vals)}${t.enum === undefined ? '' : `:${t.enum}`})`;
  if (isOpt(t)) return `o${t.u ? 'u' : ''}${t.n ? 'n' : ''}(${keyTy(t.opt)})`;
  if (isList(t)) return `L(${keyTy(t.list)})`;
  if (isArr(t)) return `A${t.arr}`;
  if (isMap(t)) return `M(${keyTy(t.map)},${keyTy(t.val)})`;
  if (isSet(t)) return `S(${keyTy(t.set)})`;
  if (isRec(t)) return `R${recRs(t)}`;
  if (isRow(t)) return `W${recRs(t.row)}`;
  if (isUni(t)) return `U${t.rs}`;
  if (isTup(t)) return `T(${t.tup.map(keyTy).join(',')})`;
  if (isCls(t)) return `C${t.cls}`;
  return JSON.stringify(t);
}

/** The name of the generated function for `key`; `body` writes it (only the first time: allows recursion). */
function generated(prefix: string, key: string, body: (name: string) => string[]): string {
  const k = `${prefix}:${key}`;
  const existing = GEN.names.get(k);
  if (existing) return existing;
  const name = `tsn_${prefix}_${GEN.n++}`;
  GEN.names.set(k, name);
  GEN.fns.push(...body(name), '');
  return name;
}

/** The units of a JS string as a `&[u16]` literal. */
const units = (s: string) => rsUnits(s);
/** A JSON key already quoted: field names are TS identifiers (JS's JSON.stringify is Hermes's). */
const jsonKey = (k: string) => units(JSON.stringify(k));
/** The JSON text of a literal (constant field): numbers in JS format. */
const literalJson = (v: Lit) => units(JSON.stringify(v));

// ---------------------------------------------------------------- JSON.stringify

/** The parameter type of the function that writes `t` (a borrow; arrays as a slice). */
function paramTy(t: Ty): string {
  if (isList(t)) return `&[${rustTy(t.list)}]`;
  if (isArr(t)) return `&[${ELEM_RUST[t.arr]}]`;
  return `&${rustTy(t)}`;
}

/** It can throw: an instance (cycles, unbounded strings) or more than 511 fixed levels. */
function canFail(t: Ty, fe: FnEmitter, level = 0, seen = new Set<Ty>()): boolean {
  if (level >= MAX_LEVEL - 1) return true;
  if (seen.has(t)) return false;
  seen.add(t);
  const sub = (x: Ty, n = level + 1) => canFail(x, fe, n, seen);
  if (isCls(t)) return true;
  if (isRow(t)) return sub(t.row, level);
  if (isOpt(t)) return sub(t.opt, level);
  if (isList(t)) return sub(t.list);
  if (isTup(t)) return t.tup.some((x) => sub(x));
  if (isRec(t)) return t.fields.some((f) => sub(f.ty));
  if (isUni(t)) return t.vars.some((r) => sub(r, level));
  return false;
}

/**
 * The output of `t` has a bounded length (numbers, booleans, dates and records or tuples of them): it cannot exceed
 * Hermes's length limit. A string or a collection can.
 */
function boundedOutput(t: Ty, seen = new Set<Ty>()): boolean {
  if (t === 'f64' || t === 'i32' || t === 'bool' || t === 'date') return true;
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpt(t)) return boundedOutput(t.opt, seen);
  if (isRow(t)) return boundedOutput(t.row, seen);
  if (isTup(t)) return t.tup.every((x) => boundedOutput(x, seen));
  if (isRec(t)) return t.fields.every((f) => boundedOutput(f.ty, seen));
  if (isUni(t)) return t.vars.every((r) => boundedOutput(r, seen));
  return false;
}

/** The code that writes the value `v` (a borrow `&T`) of type `t` where an undefined is written as `null` (an element). */
function writeElem(fe: FnEmitter, t: Ty, v: string): string {
  if (isOpt(t)) {
    const w = writer(fe, t.opt);
    if (t.u && t.n) return `match ${v} { TsnNu::Val(tsn_y) => ${w}(w, tsn_y), _ => w.null() }`;
    return `match ${v} { Some(tsn_y) => ${w}(w, tsn_y), None => w.null() }`;
  }
  return `${writer(fe, t)}(w, ${v})`;
}

/** The code that writes the property `k` with the value `v` (`&T`): an undefined leaves it out, as in JS. */
function writeProp(fe: FnEmitter, t: Ty, k: string, v: string): string {
  const key = `w.key(&mut present, ${jsonKey(k)});`;
  if (isOpt(t)) {
    const w = writer(fe, t.opt);
    if (t.u && t.n) return `match ${v} { TsnNu::Val(tsn_y) => { ${key} ${w}(w, tsn_y) } TsnNu::Null => { ${key} w.null() } TsnNu::Undef => {} }`;
    if (t.u) return `if let Some(tsn_y) = ${v} { ${key} ${w}(w, tsn_y) }`;
    return `{ ${key} match ${v} { Some(tsn_y) => ${w}(w, tsn_y), None => w.null() } }`;
  }
  return `{ ${key} ${writer(fe, t)}(w, ${v}) }`;
}

/** The fields of a record, in declaration order (that of each literal, TSN047). */
function recordFields(fe: FnEmitter, r: RecTy, v: string): string {
  return r.fields
    .map((f) => {
      if (f.constVal !== undefined) return `w.key(&mut present, ${jsonKey(f.name)}); w.a(${literalJson(f.constVal)});`;
      return writeProp(fe, f.ty, f.name, `&${v}.${identRs(f.name)}`);
    })
    .join(' ');
}

/** The name of the function `fn(w: &mut TsnJsonW, v: &T)` that writes a value of type `t` (not optional). */
function writer(fe: FnEmitter, t: Ty): string {
  if (isLitTy(t)) return writer(fe, t.lit);
  return generated('jw', keyTy(t), (name) => {
    const ini = `#[allow(unused_variables, unused_mut)]\nfn ${name}(w: &mut TsnJsonW, v: ${paramTy(t)}) {`;
    let body: string;
    if (t === 'f64') body = 'w.f(*v);';
    else if (t === 'i32') body = 'w.i(*v);';
    else if (t === 'bool') body = 'w.b(*v);';
    else if (t === 'str') body = 'w.s(v);';
    else if (t === 'date') body = 'w.date(v.get());';
    else if (isOpt(t)) body = writeElem(fe, t, 'v') + ';';
    // A row: its record (TsnRow derefs to it).
    else if (isRow(t)) body = `${writer(fe, t.row)}(w, &**v);`;
    else if (isList(t)) body = `let n = v.len(); if w.arr_ini(n) { for (k, x) in v.iter().enumerate() { if k > 0 { w.comma(); } ${writeElem(fe, t.list, 'x')}; } w.arr_end(n); }`;
    else if (isTup(t)) body = `if w.arr_ini(${t.tup.length}) { ${t.tup.map((x, k) => `${k > 0 ? 'w.comma(); ' : ''}${writeElem(fe, x, `&v.${k}`)};`).join(' ')} w.arr_end(${t.tup.length}); }`;
    else if (isArr(t)) body = `if let Some(b) = w.obj_ini() { for (k, x) in v.iter().enumerate() { w.key_i(k); ${typedNumber(t.arr, '*x')} } w.obj_end(b, !v.is_empty()); }`;
    else if (isMap(t) || isSet(t)) body = 'w.empty();';
    else if (isRec(t)) body = `if let Some(b) = w.obj_ini() { let mut present = false; ${recordFields(fe, t, 'v')} w.obj_end(b, present); }`;
    else if (isUni(t)) body = `match v { ${t.vars.map((r, k) => `${t.rs}::V${k}(r) => ${writer(fe, r)}(w, r),`).join(' ')} }`;
    else if (isCls(t)) body = classWriter(fe, t.cls);
    else throw new Error(`no JSON writer for the type ${tyName(t)}`);
    return [ini, `    ${body}`, '}'];
  });
}

function typedNumber(e: Elem, x: string): string {
  if (e === 'f64') return `w.f(${x});`;
  if (e === 'f32' || e === 'u32') return `w.f(${x} as f64);`;
  return `w.i(${x} as i32);`;
}

/** The classes of the hierarchy of `name`, from the file being compiled. */
function classOf(fe: FnEmitter, name: string): Class {
  const c = fe.classes.get(name);
  if (!c) throw new Error(`cls ${name} unknown`);
  return c;
}

/** The fields JS converts from an instance of `k`: the public ones of its ancestors and its own, in order. */
function publicFields(k: Class): Class['fields'] {
  const chain: Class[] = [];
  for (let c: Class | undefined = k; c; c = c.parent) chain.unshift(c);
  return chain.flatMap((c) => c.fields.filter((f) => !f.key.startsWith('#')));
}

function classWriter(fe: FnEmitter, name: string): string {
  const root = classOf(fe, name).root;
  const branches = root.all.map((k) => {
    const fields = publicFields(k)
      .map((f) => {
        const reads = isCollectionField(f.ty) ? `&*v.tsn_ref_${f.rust}()` : `&v.tsn_get_${f.rust}()`;
        return writeProp(fe, f.ty, f.key, reads);
      })
      .join(' ');
    return `${k.tag} => { ${fields} }`;
  });
  return `if !w.enter(::std::rc::Rc::as_ptr(v) as *const ()) { return; } if let Some(b) = w.obj_ini() { let mut present = false; match v.tsn_tag { ${branches.join(' ')} _ => unreachable!() } w.obj_end(b, present); } w.exits();`;
}

/** Checks that JSON.stringify of `t` natively gives the JS text; if not, the TSN error. */
function convertible(fe: FnEmitter, t: Ty, at: ts.Node, seen = new Set<string>()): void {
  const k = keyTy(t);
  if (seen.has(k)) return;
  seen.add(k);
  const sub = (x: Ty): void => convertible(fe, x, at, seen);
  if (t === 'void') fail(at, 'TSN125', 'JSON.stringify of a value of type void (`undefined`) returns undefined in JavaScript, not a string');
  if (t === 'err') fail(at, 'TSN125', 'JSON.stringify of a caught error is not supported: an Error object has no enumerable own properties in JavaScript (`{}`) and natively it is not an object; convert its `message` and `name`');
  if (isIntl(t)) fail(at, 'TSN125', `JSON.stringify of an ${tyName(t)} object is not supported (JavaScript gives "{}"): convert what you need from it`);
  if (isOpt(t)) return sub(t.opt);
  if (isRow(t)) return sub(t.row);
  if (isList(t)) return sub(t.list);
  if (isTup(t)) return t.tup.forEach(sub);
  if (isUni(t)) return t.vars.forEach(sub);
  // The fields of a record are identifiers (TSN045): none is an array index, which JS would order first.
  if (isRec(t)) return t.fields.forEach((f) => sub(f.ty));
  if (isCls(t)) {
    const c = classOf(fe, t.cls);
    for (const x of c.root.all) {
      if (x.error) fail(at, 'TSN125', `JSON.stringify of an instance of ${x.name}, an error class, is not supported: natively an error is not an object; convert its fields`);
      fixedOrder(x, at);
      for (const f of x.fields) if (!f.key.startsWith('#')) sub(f.ty);
    }
  }
}

/**
 * TSN128: the key order of an instance in JS depends on how its fields are compiled. React Native's Babel
 * preset removes fields without an initializer (`x: number;`), so the key appears when it is assigned in the
 * constructor; with JS class fields (Node, TypeScript with useDefineForClassFields) it exists from the start,
 * in declaration order. The two orders match if the fields with an initializer come first and the
 * constructor assigns the rest, in their order, before using `this` in any other way; otherwise, it is rejected.
 */
function fixedOrder(c: Class, at: ts.Node) {
  const no = (reason: string, fix: string) =>
    fail(at, 'TSN128', `JSON.stringify of an instance of ${c.name}: ${reason}, so the order of its keys in JavaScript depends on how its fields are compiled (React Native's Babel removes fields without an initializer, which then appear when the constructor assigns them; class fields define them all at once, in declaration order); ${fix}`);
  for (const m of c.methods) if (m.key === 'toJSON') no('the class has a `toJSON` method, which JavaScript would call', 'remove it, or convert the value it returns');
  for (const p of c.ctor?.parameters ?? []) {
    if (ts.getModifiers(p)?.length) no(`the constructor parameter "${p.name.getText()}" is also a field (a parameter property)`, 'declare the field and assign it in the constructor');
  }
  const ownList = c.fields.filter((f) => !f.key.startsWith('#'));
  for (const f of ownList) {
    for (let p = c.parent; p; p = p.parent) {
      if (p.fields.some((g) => g.key === f.key)) no(`the field "${f.key}" is declared again in ${c.name} (also in ${p.name})`, 'declare it once, in the base class');
    }
  }
  const noInit = ownList.filter((f) => !f.init);
  const firstWithout = ownList.findIndex((f) => !f.init);
  const withLateInit = firstWithout >= 0 ? ownList.slice(firstWithout).find((f) => f.init) : undefined;
  if (withLateInit) no(`the field "${withLateInit.key}" has an initializer but comes after "${ownList[firstWithout].key}", which has none`, 'declare the fields with an initializer first');
  if (!noInit.length) return;
  const ctor = c.ctor;
  if (!ctor?.body) no(`the field "${noInit[0].key}" has no initializer and no constructor assigns it`, `give it one (\`${noInit[0].key}${isOpt(noInit[0].ty) ? '?' : ''}: … = …\`, \`= undefined\` for an optional field)`);
  const pendingItems = noInit.map((f) => f.key);
  const isField = (n: string) => {
    for (let k: Class | undefined = c; k; k = k.parent) if (k.fields.some((f) => f.key === n)) return true;
    return false;
  };
  // `this` only to read fields (or to write the #private ones, which are not keys): nothing that creates a key too early.
  const badThis = (n: ts.Node): ts.Node | undefined => {
    if (n.kind === K.ThisKeyword) {
      const pa = n.parent;
      if (ts.isPropertyAccessExpression(pa) && pa.expression === n && (ts.isPrivateIdentifier(pa.name) || isField(pa.name.text))) {
        if (ts.isPrivateIdentifier(pa.name)) return undefined;
        const p = pa.parent;
        const wasWritten =
          (ts.isBinaryExpression(p) && p.left === pa && p.operatorToken.kind >= K.FirstAssignment && p.operatorToken.kind <= K.LastAssignment) ||
          ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && (p.operator === K.PlusPlusToken || p.operator === K.MinusMinusToken));
        return wasWritten ? pa : undefined;
      }
      return n;
    }
    return ts.forEachChild(n, badThis);
  };
  for (const st of ctor!.body!.statements) {
    if (!pendingItems.length) break;
    if (ts.isExpressionStatement(st) && ts.isCallExpression(st.expression) && st.expression.expression.kind === K.SuperKeyword) continue;
    const e = ts.isExpressionStatement(st) ? stripParens(st.expression) : undefined;
    if (e && ts.isBinaryExpression(e) && e.operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(e.left) && e.left.expression.kind === K.ThisKeyword && ts.isIdentifier(e.left.name) && ownList.some((f) => f.key === (e.left as ts.PropertyAccessExpression).name.text)) {
      const name = e.left.name.text;
      const bad = badThis(e.right);
      if (bad) no(`\`${bad.getText()}\` is used in the constructor before every field has been assigned`, 'assign the fields first');
      const j = pendingItems.indexOf(name);
      if (j > 0) no(`the constructor assigns "${name}" before "${pendingItems[0]}", against their declaration order`, `assign them in declaration order, or declare "${name}" first`);
      if (j === 0) pendingItems.shift();
      continue;
    }
    const bad = badThis(st);
    if (bad) no(`\`${bad.getText()}\` is used in the constructor before every field has been assigned`, `assign the fields first, directly in the body of the constructor`);
  }
  if (pendingItems.length) no(`the field "${pendingItems[0]}" has no initializer and the constructor does not assign it directly in its body (outside an \`if\` or a loop)`, `assign it at the top level of the constructor, or give it an initializer (\`= undefined\` for an optional field)`);
}

/** `JSON.stringify(x)`, `JSON.stringify(x, null, space)`. */
function stringify(fe: FnEmitter, n: ts.CallExpression): { code: string; ty: Ty } {
  const a = n.arguments;
  if (a.length < 1 || a.length > 3) fail(n, 'TSN013', 'JSON.stringify expects 1 to 3 arguments');
  if (a.some(ts.isSpreadElement)) fail(n, 'TSN013', 'JSON.stringify: spread arguments are not supported');
  const x = a[0];
  const maybeNull = (e: ts.Expression) => {
    const s = stripParens(e);
    return s.kind === K.NullKeyword || (ts.isIdentifier(s) && s.text === 'undefined' && !fe.lookup('undefined'));
  };
  if (a[1] && !maybeNull(a[1])) fail(a[1], 'TSN127', 'the `replacer` argument of JSON.stringify (a function or a list of keys) is not supported yet: pass `null`, and build the value you want to convert');
  const tx = stripParens(x);
  if (ts.isArrowFunction(tx) || ts.isFunctionExpression(tx)) fail(x, 'TSN125', 'JSON.stringify of a function returns undefined in JavaScript, not a string');
  if (maybeNull(x) && stripParens(x).kind !== K.NullKeyword) fail(x, 'TSN125', 'JSON.stringify(undefined) returns undefined in JavaScript, not a string');
  // The space: constant if it is a literal; otherwise, a side-effect-free expression (evaluated before the value).
  let gap = 'Vec::new()';
  const pre: string[] = [];
  if (a[2] && !maybeNull(a[2])) {
    const s = stripParens(a[2]);
    const num = ts.isNumericLiteral(s) ? Number(s.text) : ts.isPrefixUnaryExpression(s) && s.operator === K.MinusToken && ts.isNumericLiteral(s.operand) ? -Number(s.operand.text) : undefined;
    if (num !== undefined) gap = `vec![32_u16; ${Math.max(0, Math.min(10, Number.isNaN(num) ? 0 : Math.trunc(num)))}]`;
    else if (ts.isStringLiteral(s) || ts.isNoSubstitutionTemplateLiteral(s)) gap = `${units(s.text.slice(0, 10))}.to_vec()`;
    else {
      if (!fe.noEffects(a[2])) fail(a[2], 'TSN127', 'the `space` argument of JSON.stringify has to be a literal or a value without side effects (a variable, a field): store it in a local first');
      const ts_ = fe.ex(a[2]).ty;
      const v = `tsn_jg${fe.uid++}`;
      if (ts_ === 'f64' || ts_ === 'i32') pre.push(`let ${v} = tsn_json_gap_n(${fe.want(a[2], 'f64')});`);
      else if (ts_ === 'str') pre.push(`let ${v} = tsn_json_gap_s(${fe.strSlice(a[2])});`);
      else fail(a[2], 'TSN013', `the \`space\` argument of JSON.stringify is a number or a string, not ${tyName(ts_)}`);
      gap = v;
    }
  }
  if (stripParens(x).kind === K.NullKeyword) return { code: `{ ${pre.join(' ')} let _ = ${gap}; TsnStr::from_slice(${units('null')}) }`, ty: 'str' };
  let ref: string;
  let t: Ty;
  if (fe.isSubarray(x)) {
    const r = fe.recv(x, false);
    pre.push(...r.pre);
    t = { arr: r.elem };
    ref = `&${r.ini ? `${r.base}[${r.ini}..${r.end}]` : `${r.base}[..]`}`;
  } else {
    t = fe.ex(x).ty;
    if (isOpt(t) && t.u) {
      fail(x, 'TSN125', `JSON.stringify of ${tyName(t)}: when the value is undefined JavaScript returns undefined, not a string (its TypeScript type says string); check it first (\`x === undefined ? … : JSON.stringify(x)\`)`);
    }
    ref = isPlace(x) && !isCopy(t) ? `&${fe.place(x, pre)}` : `&(${fe.want(x, t)})`;
  }
  convertible(fe, t, x);
  GEN.used = true;
  // An output that can exceed Hermes's length limit, with no other possible errors: propLimit.
  const fails = canFail(t, fe);
  const length = !boundedOutput(t);
  const w = writer(fe, t);
  const v = `tsn_jv${fe.uid++}`;
  const code = `{ ${pre.join(' ')} let ${v} = ${ref}; let mut w = TsnJsonW::new(${gap}); ${w}(&mut w, ${v}); w.${fails || length ? 'end()' : 'end_ok()'} }`;
  return { code: fails ? fe.prop(code) : length ? fe.propLimit(code) : code, ty: 'str' };
}

// ---------------------------------------------------------------- JSON.parse

/**
 * The type JSON.parse reads a field with: the boundary one, unless it carries a numeric enum, which JSON.parse does
 * check (only its members) and the boundary does not.
 */
const jsonFieldType = (f: Field): Ty => f.json ?? boundaryFieldType(f);

/**
 * The members of a numeric enum that are all the integers of a range (`[lo, hi]`, at least 3, within i32): the
 * check is the range instead of a comparison per member (the usual case: automatic members).
 */
function enumRange(vals: Lit[]): [number, number] | undefined {
  const ns = vals as number[];
  if (ns.length < 3 || !ns.every((v) => Number.isInteger(v) && (v | 0) === v)) return undefined;
  const lo = Math.min(...ns);
  const hi = Math.max(...ns);
  return hi - lo + 1 === new Set(ns).size ? [lo, hi] : undefined;
}

/** What is expected of a type, for the TypeError message. */
function expected(t: Ty): string {
  // A numeric enum: its name and its members (`Color (0 | 1 | 2)`).
  if (isLitTy(t) && t.enum !== undefined) return `${t.enum} (${t.vals.map(String).join(' | ')})`;
  if (isLitTy(t)) return t.vals.map((v) => JSON.stringify(v)).join(' or ');
  if (isOpt(t)) return `${expected(t.opt)}${t.n ? ' or null' : ''}`;
  if (t === 'f64') return 'a number';
  if (t === 'i32') return 'an integer (i32)';
  if (t === 'bool') return 'a boolean';
  if (t === 'str') return 'a string';
  if (isList(t)) return 'an array';
  if (isTup(t)) return `an array of ${t.tup.length} elements`;
  if (isRec(t)) return `an object (${t.rec})`;
  if (isUni(t)) return `an object (${t.uni})`;
  return tyName(t);
}

/** Checks that JSON.parse can produce a value of type `t` (what JS produces is a JSON value: objects, arrays…). */
function checkReadable(t: Ty, at: ts.Node, seen = new Set<string>()): void {
  const k = keyTy(t);
  if (seen.has(k)) return;
  seen.add(k);
  const sub = (x: Ty): void => checkReadable(x, at, seen);
  const no = (what: string) => fail(at, 'TSN126', `JSON.parse cannot give ${what}: JavaScript would give a plain object, array or string there, not that type; parse into records, arrays, tuples, strings, numbers and booleans, and build the ${what} from them`);
  if (isLitTy(t) || t === 'f64' || t === 'i32' || t === 'bool' || t === 'str') return;
  if (isOpt(t)) return sub(t.opt);
  if (isList(t)) return sub(t.list);
  if (isTup(t)) return t.tup.forEach(sub);
  if (isRec(t)) return t.fields.forEach((f) => sub(jsonFieldType(f)));
  if (isUni(t)) return t.vars.forEach(sub);
  if (isMap(t)) return no('a Map');
  if (isSet(t)) return no('a Set');
  if (isArr(t)) return no('a typed array');
  if (t === 'date') return no('a Date (JSON has the date as a string: `new Date(s)`)');
  if (isCls(t)) return no(`an instance of ${t.cls}`);
  return no(tyName(t));
}

/** The code that converts the value `i` of tape `d` to type `t` (Result<T, TsnJsonBad>). */
function read(t: Ty, i: string): string {
  if (t === 'f64') return `d.num(${i})`;
  if (t === 'i32') return `d.i32(${i})`;
  if (t === 'bool') return `d.bool(${i})`;
  if (t === 'str') return `d.str(${i})`;
  return `${reader(t)}(d, ${i})`;
}

/** A read that, if it fails, adds the segment `seg` (`.at_key("x")`, `.ix(k)`) to the error path. */
const withPath = (code: string, seg: string) => `${code}.map_err(|e| e.${seg})?`;

/** The name of the function `fn(d: &TsnJsonDoc, i: usize) -> Result<T, TsnJsonBad>` that reads a value of type `t`. */
function reader(t: Ty): string {
  return generated('jr', keyTy(t), (name) => {
    const T = rustTy(isLitTy(t) ? t.lit : t);
    const signature = `#[allow(unused_variables, unused_mut)]\nfn ${name}(d: &TsnJsonDoc, i: usize) -> Result<${T}, TsnJsonBad> {`;
    const expectedStr = JSON.stringify(expected(t));
    let body: string;
    if (t === 'f64' || t === 'i32' || t === 'bool' || t === 'str') body = read(t, 'i');
    else if (isLitTy(t) && t.enum !== undefined) {
      // A member of a numeric enum: equal with `==` (like `===` in JS: -0 is member 0, and stays -0).
      const r = enumRange(t.vals);
      const cond = r ? `x >= ${rsLit(r[0])} && x <= ${rsLit(r[1])} && x == x.trunc()` : t.vals.map((v) => `x == ${rsLit(v)}`).join(' || ');
      body = `let x = d.num(i).map_err(|_| d.bad(i, ${expectedStr}))?; if ${cond} { Ok(x) } else { Err(d.bad(i, ${expectedStr})) }`;
    } else if (isLitTy(t)) {
      const base = read(t.lit, 'i');
      const equal = (v: Lit) =>
        typeof v === 'string' ? `&x[..] == ${units(v)}` : typeof v === 'number' ? `x.to_bits() == ${new DataView(new Float64Array([v]).buffer).getBigUint64(0, true)}_u64` : `x == ${v}`;
      body = `let x = ${base}.map_err(|_| d.bad(i, ${expectedStr}))?; if ${t.vals.map(equal).join(' || ')} { Ok(x) } else { Err(d.bad(i, ${expectedStr})) }`;
    } else if (isOpt(t)) {
      const inside = read(t.opt, 'i');
      if (t.n) body = `if d.is_null(i) { Ok(${t.u ? 'TsnNu::Null' : 'None'}) } else { ${inside}.map(${t.u ? 'TsnNu::Val' : 'Some'}).map_err(|_| d.bad(i, ${expectedStr})) }`;
      else body = `${inside}.map(Some)`;
    } else if (isList(t)) {
      body = `let (mut j, n) = d.arr(i, ${expectedStr})?; let mut v = Vec::with_capacity(n as usize); for k in 0..n { v.push(${withPath(read(t.list, 'j'), 'ix(k)')}); j = d.end(j); } Ok(v)`;
    } else if (isTup(t)) {
      const els = t.tup.map((x, k) => `let e${k} = ${withPath(read(x, 'j'), `ix(${k})`)}; j = d.end(j);`).join(' ');
      body = `let (mut j, n) = d.arr(i, ${expectedStr})?; if n != ${t.tup.length} { return Err(d.bad(i, ${expectedStr})); } ${els} Ok((${t.tup.map((_, k) => `e${k},`).join(' ')}))`;
    } else if (isRec(t)) body = readRecord(t, expectedStr);
    else if (isUni(t)) body = readUnion(t, expectedStr);
    else throw new Error(`no JSON reader for the type ${tyName(t)}`);
    return [signature, `    ${body}`, '}'];
  });
}

function readRecord(r: RecTy, expectedStr: string): string {
  const n = r.fields.length;
  const search = r.fields.map((f, k) => `${k ? 'else ' : ''}if c == ${units(f.name)} { ix[${k}] = j + 1; }`).join(' ');
  const fields = r.fields.map((f, k) => {
    const ft = jsonFieldType(f);
    const missing = isOpt(f.ty) && f.ty.u ? (f.ty.n ? 'TsnNu::Undef' : 'None') : `return Err(TsnJsonBad::missing(${JSON.stringify(expected(ft))}).at_key(${JSON.stringify(f.name)}))`;
    const reads = withPath(read(ft, `ix[${k}]`), `at_key(${JSON.stringify(f.name)})`);
    return `let f${k} = if ix[${k}] == usize::MAX { ${missing} } else { ${reads} };`;
  });
  const values = r.fields.map((f, k) => (f.constVal !== undefined ? undefined : `${identRs(f.name)}: f${k}`)).filter((x) => x !== undefined);
  return `let (mut j, m) = d.obj(i, ${expectedStr})?; let mut ix = [usize::MAX; ${n}]; for _ in 0..m { let c = d.text(j).unwrap_or(&[]); ${search} j = d.end(j + 1); } ${fields.join(' ')} Ok(${recRs(r)} { ${values.join(', ')} })`;
}

function readUnion(u: UniTy, expectedStr: string): string {
  const tag = u.tag;
  const branches = u.vars.map((r, k) => {
    const v = r.fields.find((f) => f.name === tag)!.constVal!;
    const cond = typeof v === 'string' ? `d.text(t) == Some(${units(v)})` : typeof v === 'number' ? `matches!(d.t[t], TsnJt::Num(x) if x.to_bits() == ${new DataView(new Float64Array([v]).buffer).getBigUint64(0, true)}_u64)` : `matches!(d.t[t], TsnJt::${v ? 'True' : 'False'})`;
    return `if ${cond} { return Ok(${u.rs}::V${k}(${reader(r)}(d, i)?)); }`;
  });
  const values = u.vars.map((r) => r.fields.find((f) => f.name === tag)!.constVal!);
  const expectedTag = JSON.stringify(values.map((v) => JSON.stringify(v)).join(' or '));
  return `d.obj(i, ${expectedStr})?; let Some(t) = d.search(i, ${units(tag)}) else { return Err(TsnJsonBad::missing(${expectedTag}).at_key(${JSON.stringify(tag)})); }; ${branches.join(' ')} Err(d.bad(t, ${expectedTag}).at_key(${JSON.stringify(tag)}))`;
}

/** `JSON.parse(s)` where type `t` is expected (with its literals); `at` for the errors. */
function parse(fe: FnEmitter, n: ts.CallExpression, t: Ty | undefined, at: ts.Node): { code: string; ty: Ty } {
  const a = n.arguments;
  if (a.length === 2) fail(a[1], 'TSN127', 'the `reviver` argument of JSON.parse is not supported yet: parse into the declared type and convert the values afterwards');
  if (a.length !== 1 || ts.isSpreadElement(a[0])) fail(n, 'TSN013', 'JSON.parse expects 1 argument (the text)');
  if (t === undefined) {
    fail(n, 'TSN126', 'JSON.parse needs the type of its result: write `JSON.parse(s) as T` or `const x: T = JSON.parse(s)` (natively the text is read directly into that type; a JSON value that does not match it throws a TypeError)');
  }
  checkReadable(t, at);
  if (fe.sumType(a[0]) !== 'str') fail(a[0], 'TSN013', `JSON.parse expects a string, not ${tyName(fe.sumType(a[0]))}`);
  GEN.used = true;
  const noLit = stripLiterals(t);
  const T = rustTy(noLit);
  const typ = JSON.stringify(tyName(noLit));
  jsSite(n, t, tyName(noLit));
  const entry = generated('jp', keyTy(t), (name) => [
    `fn ${name}(s: &[u16]) -> Result<${T}, TsnErr> {`,
    `    let d = &TsnJsonDoc::parse(s)?;`,
    `    ${read(t, '0')}.map_err(|e| e.error(${typ}))`,
    '}',
  ]);
  return { code: fe.prop(`${entry}(${fe.strSlice(a[0])})`), ty: noLit };
}

/** The type inside the language (literals are their base type). */
function stripLiterals(t: Ty): Ty {
  if (isLitTy(t)) return t.lit;
  if (isOpt(t)) return { ...t, opt: stripLiterals(t.opt) } as OptTy;
  if (isList(t)) return { ...t, list: stripLiterals(t.list) };
  if (isTup(t)) return { tup: t.tup.map(stripLiterals) };
  return t;
}

// ---------------------------------------------------------------- hooks into emit.ts

/** `JSON.stringify(…)` or `JSON.parse(…)` (the global, not a variable called JSON). */
function jsonMethod(fe: FnEmitter, n: ts.Expression): 'stringify' | 'parse' | undefined {
  const x = stripParens(n);
  if (!ts.isCallExpression(x) || !ts.isPropertyAccessExpression(x.expression) || !fe.global(x.expression.expression, 'JSON')) return undefined;
  const m = x.expression.name.text;
  if (m === 'stringify' || m === 'parse') return m;
  return fail(x, 'TSN099', `JSON.${m} is not supported`);
}

/**
 * A JSON call (or `JSON.parse(s) as T`) where `expected` is expected (with undefined/null, before exUncached removes
 * them): its code, or undefined if it is not JSON.
 */
export function jsonCall(fe: FnEmitter, n: ts.Expression, expected?: Ty): { code: string; ty: Ty } | undefined {
  if (ts.isAsExpression(n) && jsonMethod(fe, n.expression) === 'parse') {
    const ty = tyOfAnnotation(n.type, fe.records);
    const withLit = annotationBoundary(ty, n.type, true) ?? ty;
    return parse(fe, stripParens(n.expression) as ts.CallExpression, withLit, n.type);
  }
  const m = jsonMethod(fe, n);
  if (!m) return undefined;
  const c = stripParens(n) as ts.CallExpression;
  if (m === 'stringify') return stringify(fe, c);
  const ctx = checker()?.getContextualType(c);
  const t = expected === undefined ? undefined : withLiterals(expected, ctx, true);
  return parse(fe, c, t, c);
}

// ---------------------------------------------------------------- JSON.parse in the JavaScript version

/**
 * The same read in JavaScript (Debug, Jest, Vitest and the Release JS fallback): the Babel plugin replaces each
 * `JSON.parse` in a *.xtr.ts with a module function (`__xtrP<k>`, see transform.ts) that calls JavaScript's `JSON.parse`
 * and checks the value with generated functions for each type, in the same order as the native one: so it throws the
 * same TypeError (message and path) and accepts the same texts. The value is the same one the native side gives JavaScript: each
 * record, a new object with its declared fields in declaration order (a missing optional, `undefined`);
 * arrays and tuples are checked and filled in place (an array from JSON.parse has no other keys).
 *
 * Each function returns the value or `__xtrJF` (a function: JSON never produces one), with what was expected, what was seen and the
 * path segments (from the value to the root) in `__xtrJF.e`, like TsnJsonBad. They are all function declarations: they are hoisted, so
 * they are valid from any point of the module.
 */
export type JsonSite = { file: string; line: number; col: number; key: string; typ: string };
export type JsonJs = { sites: JsonSite[]; fns: Map<string, { name: string; codeOf: string; deps: Set<string> }> };

/** The sites and the JavaScript functions of the current emission (emit.ts returns them with the original positions). */
export function jsonJs(): JsonJs {
  return GEN.js;
}

function jsSite(n: ts.CallExpression, t: Ty, typ: string): void {
  const callee = stripParens(n.expression);
  const sf = callee.getSourceFile();
  const { line, character } = sf.getLineAndCharacterOfPosition(callee.getStart(sf));
  const key = checkerJs(t);
  const s = { file: sf.fileName, line: line + 1, col: character + 1, key, typ };
  // The deduction passes emit the same functions more than once.
  if (!GEN.js.sites.some((x) => x.file === s.file && x.line === s.line && x.col === s.col && x.key === s.key)) GEN.js.sites.push(s);
}

const JS_RUNTIME = [
  'function __xtrJF(): void {}',
  'function __xtrJV(v: any): string {',
  "  if (v === null) return 'null';",
  "  if (v === true || v === false) return String(v);",
  "  if (typeof v === 'number') return 'the number ' + String(v);",
  "  if (typeof v === 'string') return 'the string ' + JSON.stringify(v);",
  "  if (Array.isArray(v)) return 'an array of ' + v.length + ' elements';",
  "  return 'an object';",
  '}',
  'function __xtrJM(v: any, expected: string): any { (__xtrJF as any).e = [expected, __xtrJV(v), []]; return __xtrJF; }',
  "function __xtrJMissing(expected: string, k: string): any { (__xtrJF as any).e = [expected, 'no value (the key is missing)', ['.' + k]]; return __xtrJF; }",
  'function __xtrJS(s: string): any { (__xtrJF as any).e[2].push(s); return __xtrJF; }',
  'function __xtrJMS(v: any, expected: string, s: string): any { (__xtrJF as any).e = [expected, __xtrJV(v), [s]]; return __xtrJF; }',
  'function __xtrJX(typ: string): TypeError {',
  '  const e: any = (__xtrJF as any).e;',
  '  (__xtrJF as any).e = null;',
  "  const d: string = e[2].reverse().join('');",
  "  return new TypeError('JSON.parse: the JSON does not match the type ' + typ + ': at $' + (d === '' ? ' ' : d + ': ') + 'expected ' + e[0] + ', got ' + e[1]);",
  '}',
].join('\n');

/** Names a JSON.parse object can inherit from Object.prototype: there the key is looked up as an own property. */
const INHERITED = new Set([...Object.getOwnPropertyNames(Object.prototype), '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);
const isIdent = (k: string) => /^[A-Za-z_$][\w$]*$/.test(k);
/** `v.k` (or `v["k"]`); for an inherited name, the own property or undefined. */
const readKey = (v: string, k: string) => (INHERITED.has(k) ? `(Object.prototype.hasOwnProperty.call(${v}, ${JSON.stringify(k)}) ? ${v}[${JSON.stringify(k)}] : undefined)` : isIdent(k) ? `${v}.${k}` : `${v}[${JSON.stringify(k)}]`);
/** The key of an object literal (`__proto__` computed: otherwise, it would change the prototype). */
const objectKey = (k: string) => (k === '__proto__' ? `[${JSON.stringify(k)}]` : isIdent(k) ? k : JSON.stringify(k));
const numJs = (v: number) => (Object.is(v, -0) ? '-0' : String(v));

/** The JavaScript condition for a primitive value `x` of type `t` (like d.num, d.i32, d.bool, d.str and the literals). */
function condPrimitive(t: Ty, x: string): string | undefined {
  if (t === 'f64') return `typeof ${x} === 'number'`;
  // A 32-bit integer that is not -0 (1 / -0 is -Infinity); without calling Object.is, which costs more in Hermes.
  if (t === 'i32') return `(typeof ${x} === 'number' && (${x} | 0) === ${x} && (${x} !== 0 || 1 / ${x} > 0))`;
  if (t === 'bool') return `typeof ${x} === 'boolean'`;
  if (t === 'str') return `typeof ${x} === 'string'`;
  if (isLitTy(t) && t.enum !== undefined) {
    const r = enumRange(t.vals);
    // Consecutive integers: a range (with `| 0`, which leaves -0 as member 0, same as `===`).
    if (r) return `(typeof ${x} === 'number' && ${x} >= ${r[0]} && ${x} <= ${r[1]} && (${x} | 0) === ${x})`;
    return `(typeof ${x} === 'number' && (${t.vals.map((v) => `${x} === ${numJs(v as number)}`).join(' || ')}))`;
  }
  if (isLitTy(t)) {
    const equal = (v: Lit) => (typeof v === 'number' ? `Object.is(${x}, ${numJs(v)})` : `${x} === ${JSON.stringify(v)}`);
    return `(${condPrimitive(t.lit, x)} && (${t.vals.map(equal).join(' || ')}))`;
  }
  return undefined;
}

/** The name of the JavaScript function that checks (and converts) a value of type `t`; the key of the type. */
function checkerJs(t: Ty): string {
  const key = keyTy(t);
  if (GEN.js.fns.has(key)) return key;
  const reg = { name: `__xtrJ${GEN.js.fns.size}`, codeOf: '', deps: new Set<string>() };
  GEN.js.fns.set(key, reg);
  const sub = (x: Ty): string => {
    const k = checkerJs(x);
    reg.deps.add(k);
    return GEN.js.fns.get(k)!.name;
  };
  /**
   * Checks the variable `x` (of type `x`): if it fails, adds `seg` to the path and returns the failure; otherwise, `put(value)` (a
   * primitive is the same value: `put` may do nothing).
   */
  const reads = (ty: Ty, x: string, seg: string, put: (v: string) => string): string => {
    const c = condPrimitive(ty, x);
    if (c) return `if (!(${c})) return __xtrJMS(${x}, ${JSON.stringify(expected(ty))}, ${seg}); ${put(x)}`;
    return `const y: any = ${sub(ty)}(${x}); if (y === __xtrJF) return __xtrJS(${seg}); ${put('y')}`;
  };
  /** In an array, the checked element goes back to its place (a primitive already is). */
  const inPlace = (dst: string) => (v: string) => (v === 'y' ? `${dst} = y;` : '');
  const expectedStr = JSON.stringify(expected(t));
  const notObject = `if (typeof v !== 'object' || v === null || Array.isArray(v)) return __xtrJM(v, ${expectedStr});`;
  let body: string;
  const c = condPrimitive(t, 'v');
  if (c) body = `return ${c} ? v : __xtrJM(v, ${expectedStr});`;
  else if (isOpt(t)) {
    const inside = sub(t.opt);
    body = t.n ? `if (v === null) return null; const r: any = ${inside}(v); return r === __xtrJF ? __xtrJM(v, ${expectedStr}) : r;` : `return ${inside}(v);`;
  } else if (isList(t)) {
    body = `if (!Array.isArray(v)) return __xtrJM(v, ${expectedStr}); for (let k = 0; k < v.length; k++) { const x: any = v[k]; ${reads(t.list, 'x', "'[' + k + ']'", inPlace('v[k]'))} } return v;`;
  } else if (isTup(t)) {
    const els = t.tup.map((x, k) => `{ const x: any = v[${k}]; ${reads(x, 'x', `'[${k}]'`, inPlace(`v[${k}]`))} }`).join(' ');
    body = `if (!Array.isArray(v) || v.length !== ${t.tup.length}) return __xtrJM(v, ${expectedStr}); ${els} return v;`;
  } else if (isRec(t)) {
    const fields = t.fields.map((f, k) => {
      const ft = jsonFieldType(f);
      const missing = isOpt(f.ty) && f.ty.u ? `f${k} = undefined;` : `return __xtrJMissing(${JSON.stringify(expected(ft))}, ${JSON.stringify(f.name)});`;
      return `let f${k}: any = ${readKey('v', f.name)}; if (f${k} === undefined) { ${missing} } else { ${reads(ft, `f${k}`, JSON.stringify('.' + f.name), (v) => (v === 'y' ? `f${k} = y;` : ''))} }`;
    });
    body = `${notObject} ${fields.join(' ')} return { ${t.fields.map((f, k) => `${objectKey(f.name)}: f${k}`).join(', ')} };`;
  } else if (isUni(t)) {
    const values = t.vars.map((r) => r.fields.find((f) => f.name === t.tag)!.constVal!);
    const expectedTag = JSON.stringify(values.map((v) => JSON.stringify(v)).join(' or '));
    const branches = t.vars.map((r, k) => {
      const v = values[k];
      return `if (${typeof v === 'number' ? `Object.is(t, ${numJs(v)})` : `t === ${JSON.stringify(v)}`}) return ${sub(r)}(v);`;
    });
    body = `${notObject} const t: any = ${readKey('v', t.tag)}; if (t === undefined) return __xtrJMissing(${expectedTag}, ${JSON.stringify(t.tag)}); ${branches.join(' ')} __xtrJM(t, ${expectedTag}); return __xtrJS(${JSON.stringify('.' + t.tag)});`;
  } else throw new Error(`no JavaScript JSON check for the type ${tyName(t)}`);
  reg.codeOf = `function ${reg.name}(v: any): any { ${body} }`;
  return key;
}

/**
 * The JavaScript for the `JSON.parse` calls of `file`: per site (line and column of `JSON.parse`, from 1) the name of its
 * function, and the code (the functions of each site, those of its types and the runtime), or undefined if it has none.
 */
export function jsonJsOf(json: JsonJs, file: string): { sites: { line: number; col: number; name: string }[]; codeOf: string } | undefined {
  const ownList = json.sites.filter((s) => s.file === file);
  if (!ownList.length) return undefined;
  const usedNames = new Set<string>();
  const visit = (k: string) => {
    if (usedNames.has(k)) return;
    usedNames.add(k);
    for (const d of json.fns.get(k)!.deps) visit(d);
  };
  const sites = ownList.map((s, i) => {
    visit(s.key);
    return { line: s.line, col: s.col, name: `__xtrP${i}`, s };
  });
  const entries = sites.map(
    ({ name, s }) => `function ${name}(s: any): any { const r: any = ${json.fns.get(s.key)!.name}(JSON.parse(s)); if (r === __xtrJF) throw __xtrJX(${JSON.stringify(s.typ)}); return r; }`,
  );
  const fns = [...json.fns].filter(([k]) => usedNames.has(k)).map(([, f]) => f.codeOf);
  return { sites: sites.map(({ line, col, name }) => ({ line, col, name })), codeOf: [JS_RUNTIME, ...fns, ...entries].join('\n') };
}

/**
 * A `JSON.parse` that reads a different type in each copy of a generic function (`JSON.parse(s) as T`): the JavaScript version
 * has a single body and does not know which type to check (TSN126). `sites` are already in the positions of the original file.
 */
export function jsonConflicts(json: JsonJs): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Map<string, JsonSite>();
  for (const s of json.sites) {
    const k = `${s.file}:${s.line}:${s.col}`;
    const existing = seen.get(k);
    if (!existing) seen.set(k, s);
    else if (existing.key !== s.key && !out.some((d) => d.file === s.file && d.line === s.line && d.col === s.col)) {
      out.push({
        file: s.file,
        line: s.line,
        col: s.col,
        code: 'TSN126',
        message: `this JSON.parse reads a different type in each use of the generic function (${existing.typ}, ${s.typ}): the JavaScript version of the file has one body for every type, so it could not check the text the way native code does; parse in a function that is not generic (or where the type does not depend on a type parameter)`,
      });
    }
  }
  return out;
}
