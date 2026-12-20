// Strings: the Rust runtime used by the generated code. An XTR string is a JS string: a sequence of
// UTF-16 code units (lone surrogates included), so length, indices, charCodeAt, slice and comparisons
// count code units, just as in JS. Design and differences: docs/language.md#strings.

/** UTF-16 code units of a JS text as a Rust `&[u16]` literal (promoted to 'static: allocates no memory). */
export function rsUnits(s: string): string {
  const us: string[] = [];
  for (let i = 0; i < s.length; i++) us.push(`${s.charCodeAt(i)}`);
  return `(&[${us.join(', ')}${us.length ? '_u16' : ''}] as &[u16])`;
}

/** A JS literal as a `TsnStr` value. */
export function rsStrLit(s: string): string {
  return s.length === 0 ? 'TsnStr::new()' : `TsnStr::from_slice(${rsUnits(s)})`;
}

export const STR_RUNTIME = `
// ---- Strings: UTF-16 code units as in JS (docs/language.md#strings) ----

// Immutable and shared (cloning adds a reference); \`s += x\` writes in place if nobody else shares it.
// The order (Ord of [u16]) is JS's: code unit by code unit, not UTF-8 order nor code point order.
//
// A string that comes from JS as a parameter (XTR_PARAM_STRING_REF, cpp/xtr_abi.h) is not copied on entry: it keeps the
// bridge's reference (TsnJsStr: its length and how to read it) and copies its units the first time the code reads them
// (Deref). length, returning it, storing it in the result or comparing it by identity do not read it. The reference is only valid
// during the call: when it ends (TsnStrFrame), those still alive (stored in an instance, in another string…) are
// read and forget it. A string that is changed in place (\`s += x\`, toUpperCase of one no longer used) forgets it.
#[derive(Clone)]
pub struct TsnStr(::std::sync::Arc<TsnStrIn>);

/// A bridge reference to a JS string (XtrStringRef in cpp/xtr_abi.h): read writes len units into dest.
#[repr(C)]
pub struct TsnJsStr {
    pub len: usize,
    pub read: unsafe extern "C" fn(*const TsnJsStr, *mut u16),
}

pub struct TsnStrIn {
    // The units, valid when \`ready\` (Acquire). They are written only once without &mut (read: on the JS thread, during
    // the reference's call, before anyone sees them) and afterwards only with &mut. No OnceLock: creating an already
    // built string (most of them) does not pay for its CAS.
    v: ::std::cell::UnsafeCell<Vec<u16>>,
    ready: ::std::sync::atomic::AtomicBool,
    // The JS string it comes from (null if it does not come from one, or if it is no longer valid or has changed).
    js: ::std::sync::atomic::AtomicPtr<TsnJsStr>,
}

// The by-reference strings of the calls in progress on this thread (pointer to their TsnStrIn, removed when it is dropped):
// those still there when their call ends are read (TsnStrFrame).
// Each one with the number of its call (TsnStrFrame): a nested call (from console, another JS call) does not touch the
// outer call's, even if it drops some (a string the outer call stored in an instance).
thread_local! {
    static TSN_STR_JS: ::std::cell::RefCell<Vec<(*const TsnStrIn, u64)>> = const { ::std::cell::RefCell::new(Vec::new()) };
    static TSN_STR_FRAME: ::std::cell::Cell<(u64, u64)> = const { ::std::cell::Cell::new((0, 0)) };
}
static TSN_STR_READS: ::std::sync::atomic::AtomicUsize = ::std::sync::atomic::AtomicUsize::new(0);
/// How many JS strings have been read from native code (tests: xtr_strings_read).
pub fn tsn_str_reads() -> usize { TSN_STR_READS.load(::std::sync::atomic::Ordering::Relaxed) }

impl TsnStrIn {
    #[cold]
    #[inline(never)]
    fn fetch_units(&self) -> &Vec<u16> {
        if !self.ready.load(::std::sync::atomic::Ordering::Acquire) {
            let p = self.js.load(::std::sync::atomic::Ordering::Relaxed);
            assert!(!p.is_null(), "a string read after its call returned");
            TSN_STR_READS.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
            unsafe {
                let n = (*p).len;
                let mut v: Vec<u16> = Vec::with_capacity(n);
                ((*p).read)(p, v.as_mut_ptr());
                v.set_len(n);
                *self.v.get() = v;
            }
            self.ready.store(true, ::std::sync::atomic::Ordering::Release);
        }
        unsafe { &*self.v.get() }
    }
    #[inline]
    fn units(&self) -> &[u16] {
        if self.ready.load(::std::sync::atomic::Ordering::Acquire) { unsafe { &*self.v.get() } } else { self.fetch_units() }
    }
    /// Stops being the JS string (reading it first if it had not been), without touching the thread's list.
    fn release_js(&self) {
        if self.js.load(::std::sync::atomic::Ordering::Relaxed).is_null() { return; }
        self.fetch_units();
        self.js.store(::std::ptr::null_mut(), ::std::sync::atomic::Ordering::Relaxed);
    }
    /// Leaves the thread's list of by-reference strings (if it is in it).
    fn exit(&self) {
        let that = self as *const TsnStrIn;
        let _ = TSN_STR_JS.try_with(|l| { let mut l = l.borrow_mut(); if let Some(i) = l.iter().rposition(|x| x.0 == that) { l.remove(i); } });
    }
    /// Stops being the JS string: when it is changed in place.
    fn forget(&self) {
        if self.js.load(::std::sync::atomic::Ordering::Relaxed).is_null() { return; }
        self.release_js();
        self.exit();
    }
}
impl Drop for TsnStrIn {
    fn drop(&mut self) {
        if !self.js.load(::std::sync::atomic::Ordering::Relaxed).is_null() { self.exit(); }
    }
}
impl Clone for TsnStrIn {
    fn clone(&self) -> TsnStrIn { TsnStrIn::finished(self.units().to_vec()) }
}
impl TsnStrIn {
    #[inline]
    fn finished(v: Vec<u16>) -> TsnStrIn { TsnStrIn { v: ::std::cell::UnsafeCell::new(v), ready: ::std::sync::atomic::AtomicBool::new(true), js: ::std::sync::atomic::AtomicPtr::new(::std::ptr::null_mut()) } }
}
// The units are written once before being published (ready with Release) or with &mut; an unread by-reference string
// only exists on the JS thread during its call (TsnStrFrame reads it before it can leave it).
unsafe impl Sync for TsnStrIn {}

/// A call from JS with by-reference strings: when it is dropped (also on a panic), the strings it received that are still
/// alive are read and forget their reference, which stops being valid on return.
pub struct TsnStrFrame { id: u64, outside: u64 }
impl TsnStrFrame {
    pub fn updated() -> TsnStrFrame {
        TSN_STR_FRAME.with(|c| { let (actual, last) = c.get(); c.set((last + 1, last + 1)); TsnStrFrame { id: last + 1, outside: actual } })
    }
}
impl Drop for TsnStrFrame {
    fn drop(&mut self) {
        // Each one is still alive (when dropped it leaves the list): it is read while its reference is still valid.
        let mine: Vec<*const TsnStrIn> = TSN_STR_JS.with(|l| {
            let mut l = l.borrow_mut();
            let v = l.iter().filter(|x| x.1 == self.id).map(|x| x.0).collect();
            l.retain(|x| x.1 != self.id);
            v
        });
        for p in mine { unsafe { (*p).release_js() } }
        TSN_STR_FRAME.with(|c| { let (_, last) = c.get(); c.set((self.outside, last)); });
    }
}

impl Default for TsnStr {
    fn default() -> TsnStr { TsnStr::from_vec(Vec::new()) }
}
impl ::std::ops::Deref for TsnStr {
    type Target = [u16];
    #[inline]
    fn deref(&self) -> &[u16] { self.0.units() }
}
impl PartialEq for TsnStr {
    fn eq(&self, o: &TsnStr) -> bool { ::std::sync::Arc::ptr_eq(&self.0, &o.0) || (self.len() == o.len() && self[..] == o[..]) }
}
impl Eq for TsnStr {}
impl PartialOrd for TsnStr {
    fn partial_cmp(&self, o: &TsnStr) -> Option<::std::cmp::Ordering> { Some(self.cmp(o)) }
}
impl Ord for TsnStr {
    fn cmp(&self, o: &TsnStr) -> ::std::cmp::Ordering { self[..].cmp(&o[..]) }
}
impl ::std::hash::Hash for TsnStr {
    fn hash<H: ::std::hash::Hasher>(&self, h: &mut H) { self[..].hash(h) }
}
impl ::std::fmt::Debug for TsnStr {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result { write!(f, "{:?}", self.to_lossy()) }
}
impl ::std::fmt::Display for TsnStr {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result { f.write_str(&self.to_lossy()) }
}
impl TsnStr {
    pub fn new() -> TsnStr { TsnStr::default() }
    pub fn from_vec(v: Vec<u16>) -> TsnStr { TsnStr(::std::sync::Arc::new(TsnStrIn::finished(v))) }
    pub fn from_slice(s: &[u16]) -> TsnStr { TsnStr::from_vec(s.to_vec()) }
    pub fn from_str(s: &str) -> TsnStr { TsnStr::from_vec(s.encode_utf16().collect()) }
    /// A by-reference JS string (a parameter, inside a TsnStrFrame): without reading it.
    pub unsafe fn from_js(p: *const TsnJsStr) -> TsnStr {
        let s = TsnStr(::std::sync::Arc::new(TsnStrIn { v: ::std::cell::UnsafeCell::new(Vec::new()), ready: ::std::sync::atomic::AtomicBool::new(false), js: ::std::sync::atomic::AtomicPtr::new(p as *mut TsnJsStr) }));
        let that = &*s.0 as *const TsnStrIn;
        let frame = TSN_STR_FRAME.with(|c| c.get().0);
        TSN_STR_JS.with(|l| l.borrow_mut().push((that, frame)));
        s
    }
    /// The JS reference it comes from, if it still is that one (unchanged, within its call); null otherwise.
    pub fn js(&self) -> *const TsnJsStr { self.0.js.load(::std::sync::atomic::Ordering::Relaxed) }
    /// \`length\`: without reading a JS string.
    #[inline]
    pub fn len(&self) -> usize {
        if self.0.ready.load(::std::sync::atomic::Ordering::Acquire) { unsafe { (*self.0.v.get()).len() } } else { unsafe { (*self.0.js.load(::std::sync::atomic::Ordering::Relaxed)).len } }
    }
    #[inline]
    pub fn is_empty(&self) -> bool { self.len() == 0 }
    /// The reserved units (memory.ts): those of an unread JS string do not belong to Rust, but they are counted anyway.
    pub fn capacity(&self) -> usize { if self.0.ready.load(::std::sync::atomic::Ordering::Acquire) { unsafe { (*self.0.v.get()).capacity() } } else { self.len() } }
    /// The units for changing them in place, if nobody else shares the string (it stops being the JS one).
    pub fn unique(&mut self) -> Option<&mut Vec<u16>> {
        let i = ::std::sync::Arc::get_mut(&mut self.0)?;
        i.forget();
        Some(i.v.get_mut())
    }
    /// \`s += x\`: in place if the string is not shared (amortized O(1) in a loop), otherwise a copy. Beyond
    /// Hermes's limit, its RangeError (without touching the string).
    #[inline]
    pub fn push(&mut self, s: &[u16]) -> Result<(), TsnErr> {
        if self.len() + s.len() > TSN_STR_MAX { return Err(tsn_str_too_long()); }
        let i = ::std::sync::Arc::make_mut(&mut self.0);
        i.forget();
        i.v.get_mut().extend_from_slice(s);
        Ok(())
    }
    pub fn into_vec(self) -> Vec<u16> {
        match ::std::sync::Arc::try_unwrap(self.0) {
            Ok(mut i) => { i.forget(); ::std::mem::take(i.v.get_mut()) }
            Err(a) => a.units().to_vec(),
        }
    }
    /// Only for Rust messages (panics, C): lone surrogates come out as U+FFFD.
    pub fn to_lossy(&self) -> String { String::from_utf16_lossy(self) }
}

// The maximum length of a string in Hermes (StringPrimitive::MAX_STRING_LENGTH, 256 * 1024 * 1024 units): a
// longer string cannot be created, and the operation that would create it throws a RangeError (each with its own message). Every
// native string satisfies the limit, so an operation that does not lengthen (slice, trim…) does not check it.
pub const TSN_STR_MAX: usize = 268435456;
#[cold]
#[inline(never)]
pub fn tsn_str_too_long() -> TsnErr { TsnErr::new(TsnErrKind::RangeError, "String length exceeds limit") }
#[cold]
#[inline(never)]
fn tsn_str_err(k: u8) -> TsnErr {
    TsnErr::new(TsnErrKind::RangeError, match k {
        2 => "resulting string length exceeds limit",
        3 => "String is too long",
        _ => "String length exceeds limit",
    })
}

/// Concatenation (\`a + b\`, templates, String(x), concat, join): the pieces are appended in order to a single buffer. Each
/// JS operation that joins pieces (a \`+\`, a template, concat) checks its own length when it finishes (from \`ini\`,
/// the length before its first piece) and records the first Hermes error it would give; the generated code throws it
/// (err/end) before evaluating anything with side effects, and at the end. Past the limit, the pieces are no longer copied (the error
/// is certain: the outer operation exceeds it too), only counted.
pub struct TsnBuf(pub Vec<u16>, u64, u8);
impl TsnBuf {
    #[inline]
    pub fn new() -> TsnBuf { TsnBuf(Vec::new(), 0, 0) }
    #[inline]
    pub fn s(&mut self, x: &[u16]) {
        if self.0.len() as u64 + self.1 + x.len() as u64 > TSN_STR_MAX as u64 { self.1 += x.len() as u64; } else { self.0.extend_from_slice(x); }
    }
    /// The units of the pieces so far (copied or not).
    #[inline]
    pub fn units(&self) -> u64 { self.0.len() as u64 + self.1 }
    /// Finishes a \`+\` (Hermes's StringPrimitive::concat).
    #[inline]
    pub fn mas(&mut self, ini: u64) { if self.2 == 0 && self.units() - ini > TSN_STR_MAX as u64 { self.2 = 1; } }
    /// Finishes a template or a concat (String.prototype.concat: sums in 32 bits, then creates the string).
    #[inline]
    pub fn tmpl(&mut self, ini: u64) {
        if self.2 == 0 { let t = self.units() - ini; if t > u32::MAX as u64 { self.2 = 2; } else if t > TSN_STR_MAX as u64 { self.2 = 1; } }
    }
    /// The recorded error, if any.
    #[inline]
    pub fn err(&self) -> Result<(), TsnErr> { if self.2 != 0 { Err(tsn_str_err(self.2)) } else { Ok(()) } }
    /// The string, or the recorded error.
    #[inline]
    pub fn end(self) -> Result<TsnStr, TsnErr> { self.err()?; Ok(TsnStr::from_vec(self.0)) }
    /// Array.prototype.join: Hermes's "String is too long" if it does not fit.
    #[inline]
    pub fn end_join(self) -> Result<TsnStr, TsnErr> { if self.units() > TSN_STR_MAX as u64 { return Err(tsn_str_err(3)); } Ok(TsnStr::from_vec(self.0)) }
    /// %TypedArray%.prototype.join: first of all, a separator of more than MAX / n units is repeat's RangeError (what
    /// Hermes checks); then, the one for creating the string.
    #[inline]
    pub fn sep_join(sep: &[u16], n: usize) -> Result<(), TsnErr> {
        if n > 0 && sep.len() as f64 > TSN_STR_MAX as f64 / n as f64 { return Err(TsnErr::new(TsnErrKind::RangeError, "String.prototype.repeat result exceeds limit")); }
        Ok(())
    }
    /// join: if the result could exceed the limit (n elements of at most \`bound\` units), its exact length before
    /// writing it (Hermes also computes it beforehand in Array.prototype.join); \`k\`: the error (1 or 3, see tsn_str_err).
    pub fn fits_join<T>(xs: &[T], sep: usize, bound: u64, length: impl Fn(&T) -> u64, k: u8) -> Result<(), TsnErr> {
        let n = xs.len() as u64;
        if n == 0 || n.saturating_mul(sep as u64 + bound) <= TSN_STR_MAX as u64 { return Ok(()); }
        let mut t = sep as u64 * (n - 1);
        for x in xs { t += length(x); if t > TSN_STR_MAX as u64 { return Err(tsn_str_err(k)); } }
        Ok(())
    }
    #[inline]
    pub fn end_long(self) -> Result<TsnStr, TsnErr> { if self.units() > TSN_STR_MAX as u64 { return Err(tsn_str_too_long()); } Ok(TsnStr::from_vec(self.0)) }
    // (Near the limit, through s: past the limit they are only counted.)
    pub fn f(&mut self, x: f64) {
        if self.0.len() as u64 + self.1 + 32 > TSN_STR_MAX as u64 { let mut t = Vec::new(); tsn_f64_push(x, &mut t); self.s(&t); } else { tsn_f64_push(x, &mut self.0); }
    }
    pub fn i(&mut self, x: i32) {
        if self.0.len() as u64 + self.1 + 32 > TSN_STR_MAX as u64 { let mut t = Vec::new(); tsn_ascii_push(&mut t, &x.to_string()); self.s(&t); } else { tsn_ascii_push(&mut self.0, &x.to_string()); }
    }
    pub fn b(&mut self, x: bool) { self.s(if x { &[116, 114, 117, 101] } else { &[102, 97, 108, 115, 101] }); }
    pub fn done(self) -> TsnStr { TsnStr::from_vec(self.0) }
    pub fn clear(&mut self) { self.0.clear(); self.1 = 0; self.2 = 0; }
}

// sort() without a comparator on an Array of numbers or booleans: JS compares each element's string conversion,
// UTF-16 unit by unit (the Ord of Vec<u16>), with a stable order.
pub fn tsn_sort_text<T>(v: &mut Vec<T>, conv: impl Fn(&T, &mut TsnBuf)) {
    let mut b = TsnBuf::new();
    let mut ks: Vec<(Vec<u16>, usize)> = v.iter().enumerate().map(|(i, x)| { b.clear(); conv(x, &mut b); (b.0.clone(), i) }).collect();
    ks.sort_by(|p, q| p.0.cmp(&q.0));
    let mut old: Vec<Option<T>> = v.drain(..).map(Some).collect();
    v.extend(ks.into_iter().map(|(_, i)| old[i].take().unwrap()));
}

// ---- encodeURI, encodeURIComponent, decodeURI, decodeURIComponent (ECMAScript Encode and Decode) ----

// What encodeURIComponent leaves as is (uriUnreserved); encodeURI also the reserved set and '#'.
fn tsn_uri_unreserved(u: u16, uri: bool) -> bool {
    matches!(u, 0x41..=0x5A | 0x61..=0x7A | 0x30..=0x39) || b"-_.!~*'()".contains(&(u as u8)) && u < 0x80
        || uri && u < 0x80 && b";/?:@&=+$,#".contains(&(u as u8))
}
// Hermes's messages (lib/VM/JSLib/GlobalObject.cpp), the same with and without Component; V8 says "URI malformed".
fn tsn_uri_error() -> TsnErr { TsnErr::new(TsnErrKind::URIError, "Malformed encodeURI input") }
fn tsn_uri_error_d() -> TsnErr { TsnErr::new(TsnErrKind::URIError, "Malformed decodeURI input") }
/// \`encodeURI(s)\` (uri) or \`encodeURIComponent(s)\`: each code point outside the unescaped set, in UTF-8 as %XX; a
/// lone surrogate is a URIError.
pub fn tsn_encode_uri(s: &[u16], uri: bool) -> Result<TsnStr, TsnErr> {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    // Hermes writes everything and creates the string at the end: a lone surrogate (URIError) wins over the length limit. Both
    // are checked before writing.
    let mut length: u64 = 0;
    let mut j = 0;
    while j < s.len() {
        let u = s[j];
        if tsn_uri_unreserved(u, uri) { length += 1; j += 1; continue; }
        if (0xD800..0xDC00).contains(&u) && j + 1 < s.len() && (0xDC00..0xE000).contains(&s[j + 1]) { length += 12; j += 2; continue; }
        if (0xD800..0xE000).contains(&u) { return Err(tsn_uri_error()); }
        length += if u < 0x80 { 3 } else if u < 0x800 { 6 } else { 9 };
        j += 1;
    }
    if length > TSN_STR_MAX as u64 { return Err(tsn_str_too_long()); }
    let mut out: Vec<u16> = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        let u = s[i];
        if tsn_uri_unreserved(u, uri) { out.push(u); i += 1; continue; }
        let cp: u32 = if (0xD800..0xDC00).contains(&u) {
            if i + 1 >= s.len() || !(0xDC00..0xE000).contains(&s[i + 1]) { return Err(tsn_uri_error()); }
            let c = 0x10000 + (((u as u32) - 0xD800) << 10) + ((s[i + 1] as u32) - 0xDC00);
            i += 1;
            c
        } else if (0xDC00..0xE000).contains(&u) {
            return Err(tsn_uri_error());
        } else { u as u32 };
        i += 1;
        let mut b = [0u8; 4];
        for &x in char::from_u32(cp).unwrap().encode_utf8(&mut b).as_bytes() {
            out.extend_from_slice(&[b'%' as u16, HEX[(x >> 4) as usize] as u16, HEX[(x & 15) as usize] as u16]);
        }
    }
    Ok(TsnStr::from_vec(out))
}
fn tsn_hex_digit(u: u16) -> Option<u8> {
    match u { 0x30..=0x39 => Some((u - 0x30) as u8), 0x41..=0x46 => Some((u - 0x41 + 10) as u8), 0x61..=0x66 => Some((u - 0x61 + 10) as u8), _ => None }
}
/// The byte of "%XX" at s[k..k + 3], or None.
fn tsn_pct(s: &[u16], k: usize) -> Option<u8> {
    if k + 2 >= s.len() || s[k] != b'%' as u16 { return None; }
    Some(tsn_hex_digit(s[k + 1])? << 4 | tsn_hex_digit(s[k + 2])?)
}
/// \`decodeURI(s)\` (uri: the %XX of a reserved character or '#' stay as they are) or \`decodeURIComponent(s)\`. A % without
/// two hex digits, or bytes that are not valid UTF-8 (overlong, surrogates, > U+10FFFF), is a URIError.
pub fn tsn_decode_uri(s: &[u16], uri: bool) -> Result<TsnStr, TsnErr> {
    let mut out: Vec<u16> = Vec::with_capacity(s.len());
    let mut k = 0;
    while k < s.len() {
        if s[k] != b'%' as u16 { out.push(s[k]); k += 1; continue; }
        let b = tsn_pct(s, k).ok_or_else(tsn_uri_error_d)?;
        if b < 0x80 {
            if uri && b";/?:@&=+$,#".contains(&b) { out.extend_from_slice(&s[k..k + 3]); } else { out.push(b as u16); }
            k += 3;
            continue;
        }
        let n = b.leading_ones() as usize;
        if n == 1 || n > 4 { return Err(tsn_uri_error_d()); }
        let mut bytes = [b, 0, 0, 0];
        for j in 1..n {
            let x = tsn_pct(s, k + 3 * j).ok_or_else(tsn_uri_error_d)?;
            if x & 0xC0 != 0x80 { return Err(tsn_uri_error_d()); }
            bytes[j] = x;
        }
        // from_utf8 rejects the same as the specification: overlong forms, surrogates and anything above U+10FFFF.
        let c = ::std::str::from_utf8(&bytes[..n]).map_err(|_| tsn_uri_error_d())?.chars().next().unwrap();
        let mut w = [0u16; 2];
        out.extend_from_slice(c.encode_utf16(&mut w));
        k += 3 * n;
    }
    Ok(TsnStr::from_vec(out))
}

// Units of the code point starting at i (the JS string iterator): 2 for a surrogate pair, 1 otherwise.
#[inline]
pub fn tsn_cp_len(s: &[u16], i: usize) -> usize {
    if (0xD800..0xDC00).contains(&s[i]) && i + 1 < s.len() && (0xDC00..0xE000).contains(&s[i + 1]) { 2 } else { 1 }
}

fn tsn_ascii_push(out: &mut Vec<u16>, s: &str) { out.extend(s.bytes().map(|b| b as u16)); }
fn tsn_ascii(s: &str) -> TsnStr { let mut v = Vec::with_capacity(s.len()); tsn_ascii_push(&mut v, s); TsnStr::from_vec(v) }

// ---- number → string: ECMAScript's Number::toString (shortest digits that round-trip to the same double) ----

// Shortest digits of a finite x > 0 and its exponent n (x = 0.d1d2… × 10^n). Rust's \`{:e}\` gives the shortest digits
// that round-trip to the same double (and, among them, the closest), the same as Hermes's and V8's dtoa (mode 0).
/// Can the exact value of x (x > 0) have 18 significant digits or fewer? If not, no tie is possible and the
/// (expensive) exact expansion is skipped. x = m·2^q with m odd; with q < 0, x = m·5^-q / 10^-q and the digits are those of m·5^-q (odd,
/// with no trailing zeros). An integer (q ≥ 0) is always checked.
fn tsn_exact_short(x: f64) -> bool {
    let b = x.to_bits();
    let e = ((b >> 52) & 0x7ff) as i32;
    let mut m = b & ((1u64 << 52) - 1);
    let mut q = if e == 0 { -1074 } else { m |= 1u64 << 52; e - 1075 };
    if m == 0 { return true; }
    let tz = m.trailing_zeros();
    m >>= tz;
    q += tz as i32;
    if q >= 0 { return true; }
    -q <= 26 && (m as u128) * 5u128.pow((-q) as u32) < 1_000_000_000_000_000_000
}
/// Up to 17 ASCII digits; used as \`&[u8]\`.
#[derive(Clone, Copy)]
struct TsnDigits { b: [u8; 17], n: usize }
impl ::std::ops::Deref for TsnDigits { type Target = [u8]; fn deref(&self) -> &[u8] { &self.b[..self.n] } }

/// \`fmt\` writer over a stack buffer (no memory allocation: \`format!\` cost more than the algorithm).
struct TsnStack { b: [u8; 40], n: usize }
impl ::std::fmt::Write for TsnStack {
    fn write_str(&mut self, s: &str) -> ::std::fmt::Result {
        let e = self.n + s.len();
        if e > self.b.len() { return Err(::std::fmt::Error); }
        self.b[self.n..e].copy_from_slice(s.as_bytes());
        self.n = e;
        Ok(())
    }
}

/// The shortest digits of x > 0 (at most 17) and n, with x = 0.d1d2… × 10^n.
fn tsn_shortest(x: f64) -> (TsnDigits, i32) {
    use ::std::fmt::Write;
    let mut p = TsnStack { b: [0; 40], n: 0 };
    write!(p, "{:e}", x).unwrap();
    let s = &p.b[..p.n];
    let ep = s.iter().position(|&c| c == b'e').unwrap();
    let mut d = TsnDigits { b: [0; 17], n: 0 };
    for &c in &s[..ep] { if c != b'.' { d.b[d.n] = c; d.n += 1; } }
    let n = ::std::str::from_utf8(&s[ep + 1..]).unwrap().parse::<i32>().unwrap() + 1;
    // Exact tie between two equally short and close candidates (x = …671.25 with 16 digits): ECMAScript and the dtoa
    // of Hermes and V8 pick the even digit; Rust, the upper one. It can only happen with 15 digits or more.
    let k = d.len();
    if k >= 15 && tsn_exact_short(x) {
        let (ex, exp) = tsn_exact(x);
        if exp == n && ex.len() == k + 1 && ex[k] == b'5' && ex[..k - 1] == d[..k - 1] {
            let low = ex[k - 1];
            let even = if (low - b'0') % 2 == 0 { low } else { low + 1 };
            if even <= b'9' && even != d[k - 1] {
                let mut alt = d;
                alt.b[k - 1] = even;
                let txt = format!("0.{}e{}", ::std::str::from_utf8(&alt).unwrap(), n);
                if txt.parse::<f64>() == Ok(x) { d = alt; }
            }
        }
    }
    (d, n)
}

fn tsn_exp_push(out: &mut Vec<u16>, e: i32) {
    out.push(b'e' as u16);
    out.push(if e < 0 { b'-' } else { b'+' } as u16);
    tsn_ascii_push(out, &e.unsigned_abs().to_string());
}

fn tsn_digits_push(out: &mut Vec<u16>, d: &[u8]) { out.extend(d.iter().map(|&c| c as u16)); }

/// ECMAScript's Number::toString(x) (radix 10): NaN, Infinity, -0 → "0", exponential notation from 1e21 and below 1e-6.
pub fn tsn_f64_push(x: f64, out: &mut Vec<u16>) {
    if x.is_nan() { return tsn_ascii_push(out, "NaN"); }
    if x == 0.0 { return out.push(b'0' as u16); }
    if x.is_infinite() { return tsn_ascii_push(out, if x > 0.0 { "Infinity" } else { "-Infinity" }); }
    if x < 0.0 { out.push(b'-' as u16); }
    let (d, n) = tsn_shortest(x.abs());
    let k = d.len() as i32;
    if k <= n && n <= 21 {
        tsn_digits_push(out, &d);
        for _ in 0..n - k { out.push(b'0' as u16); }
    } else if 0 < n && n <= 21 {
        tsn_digits_push(out, &d[..n as usize]);
        out.push(b'.' as u16);
        tsn_digits_push(out, &d[n as usize..]);
    } else if -6 < n && n <= 0 {
        tsn_ascii_push(out, "0.");
        for _ in 0..-n { out.push(b'0' as u16); }
        tsn_digits_push(out, &d);
    } else {
        tsn_digits_push(out, &d[..1]);
        if k > 1 { out.push(b'.' as u16); tsn_digits_push(out, &d[1..]); }
        tsn_exp_push(out, n - 1);
    }
}
/// The units of Number::toString(x) and of an i32 (join measures before writing: TsnBuf::fits_join).
pub fn tsn_num_len_f(x: f64) -> u64 { let mut v = Vec::with_capacity(32); tsn_f64_push(x, &mut v); v.len() as u64 }
pub fn tsn_num_len_i(x: i32) -> u64 { let mut n = (x as i64).unsigned_abs(); let mut k = if x < 0 { 2 } else { 1 }; while n >= 10 { n /= 10; k += 1; } k }
pub fn tsn_f64_str(x: f64) -> TsnStr { let mut v = Vec::new(); tsn_f64_push(x, &mut v); TsnStr::from_vec(v) }
pub fn tsn_i32_str(x: i32) -> TsnStr { tsn_ascii(&x.to_string()) }
pub fn tsn_bool_str(x: bool) -> TsnStr { tsn_ascii(if x { "true" } else { "false" }) }

// (i: i32).toString(radix): the exact integer in that base (lowercase, as in JS). Outside 2..36, RangeError.
pub fn tsn_i32_radix(x: i32, r: i32) -> Result<TsnStr, TsnErr> {
    if !(2..=36).contains(&r) { return Err(TsnErr::new(TsnErrKind::RangeError, "Invalid radix value")); }
    let mut v: Vec<u16> = Vec::new();
    let mut m = (x as i64).unsigned_abs();
    loop {
        let d = (m % r as u64) as u8;
        v.push((if d < 10 { b'0' + d } else { b'a' + d - 10 }) as u16);
        m /= r as u64;
        if m == 0 { break; }
    }
    if x < 0 { v.push(b'-' as u16); }
    v.reverse();
    Ok(TsnStr::from_vec(v))
}

// Exact decimal expansion of a finite x > 0 (a double has a finite number of decimal digits): the digits without
// leading or trailing zeros and n, with x = 0.d1d2… × 10^n. Big-integer arithmetic in base 10^9.
fn tsn_exact(x: f64) -> (Vec<u8>, i32) {
    let bits = x.to_bits();
    let be = ((bits >> 52) & 0x7ff) as i32;
    let mut m = bits & ((1u64 << 52) - 1);
    let e = if be == 0 { -1074 } else { m |= 1u64 << 52; be - 1075 };
    const B: u64 = 1_000_000_000;
    let mut big: Vec<u32> = Vec::new();
    while m > 0 { big.push((m % B) as u32); m /= B; }
    let mul = |big: &mut Vec<u32>, k: u64| {
        let mut c = 0u64;
        for l in big.iter_mut() { let v = *l as u64 * k + c; *l = (v % B) as u32; c = v / B; }
        while c > 0 { big.push((c % B) as u32); c /= B; }
    };
    let frac;
    if e >= 0 {
        let mut r = e;
        while r > 0 { let s = r.min(30); mul(&mut big, 1u64 << s); r -= s; }
        frac = 0;
    } else {
        let mut r = -e;
        while r > 0 { let s = r.min(13); mul(&mut big, 5u64.pow(s as u32)); r -= s; }
        frac = -e;
    }
    let mut s = big.last().unwrap().to_string();
    for l in big.iter().rev().skip(1) { s.push_str(&format!("{:09}", l)); }
    let mut d: Vec<u8> = s.into_bytes();
    let n = d.len() as i32 - frac;
    while d.len() > 1 && *d.last().unwrap() == b'0' { d.pop(); }
    (d, n)
}

// Exact ties in toFixed/toExponential/toPrecision: the specification (and V8) takes the larger ("pick the larger n").
// Hermes uses David Gay's dtoa (modes 2 and 3): whether it rounds the same way is yet to be measured on a device (see
// docs/language.md, Known differences). If not, changing this constant is enough.
const TSN_TIES_UP: bool = true;

// The first \`keep\` digits of d (keep >= 1), rounded to nearest. Returns the digits (padded with zeros if d has
// fewer) and whether rounding added a leading digit (999 → 1000: then the last one is dropped).
fn tsn_round_at(d: &[u8], keep: usize) -> (Vec<u8>, bool) {
    let mut r: Vec<u8> = d.iter().take(keep).cloned().collect();
    while r.len() < keep { r.push(b'0'); }
    if d.len() > keep {
        let first = d[keep];
        let exact_half = first == b'5' && d.len() == keep + 1;
        let up = first > b'5' || (first == b'5' && (!exact_half || TSN_TIES_UP || (r[keep - 1] - b'0') % 2 == 1));
        if up {
            let mut i = keep;
            loop {
                if i == 0 { r.insert(0, b'1'); r.pop(); return (r, true); }
                i -= 1;
                if r[i] == b'9' { r[i] = b'0'; } else { r[i] += 1; break; }
            }
        }
    }
    (r, false)
}

// Number.prototype.toFixed(f).
pub fn tsn_to_fixed(x: f64, f: i32) -> Result<TsnStr, TsnErr> {
    if !(0..=100).contains(&f) { return Err(TsnErr::new(TsnErrKind::RangeError, "toFixed argument must be between 0 and 100")); }
    if x.is_nan() { return Ok(tsn_ascii("NaN")); }
    if x.abs() >= 1e21 { return Ok(tsn_f64_str(x)); }
    let mut out: Vec<u16> = Vec::new();
    if x < 0.0 { out.push(b'-' as u16); }
    let a = x.abs();
    // The integer closest to a × 10^f, as digits.
    let mut m: Vec<u8> = if a == 0.0 { vec![b'0'] } else {
        let (d, n) = tsn_exact(a);
        let keep = n + f;
        if keep < 0 { vec![b'0'] }
        else if keep == 0 {
            let up = d[0] > b'5' || (d[0] == b'5' && (d.len() > 1 || TSN_TIES_UP));
            vec![if up { b'1' } else { b'0' }]
        } else {
            let (mut r, c) = tsn_round_at(&d, keep as usize);
            if c { r.push(b'0'); }
            r
        }
    };
    let f = f as usize;
    if f > 0 {
        if m.len() <= f { let mut z = vec![b'0'; f + 1 - m.len()]; z.extend_from_slice(&m); m = z; }
        let k = m.len() - f;
        tsn_digits_push(&mut out, &m[..k]);
        out.push(b'.' as u16);
        tsn_digits_push(&mut out, &m[k..]);
    } else {
        tsn_digits_push(&mut out, &m);
    }
    Ok(TsnStr::from_vec(out))
}

// Number.prototype.toExponential(f): f = None is \`toExponential()\` (the shortest digits).
pub fn tsn_to_exponential(x: f64, f: Option<i32>) -> Result<TsnStr, TsnErr> {
    if !x.is_finite() { return Ok(tsn_f64_str(x)); }
    if let Some(f) = f { if !(0..=100).contains(&f) { return Err(TsnErr::new(TsnErrKind::RangeError, "toExponential argument must be between 0 and 100")); } }
    let mut out: Vec<u16> = Vec::new();
    if x < 0.0 { out.push(b'-' as u16); }
    let a = x.abs();
    let (d, e) = if a == 0.0 {
        (vec![b'0'; f.unwrap_or(0) as usize + 1], 0)
    } else if let Some(f) = f {
        let (d, n) = tsn_exact(a);
        let (r, c) = tsn_round_at(&d, f as usize + 1);
        (r, n - 1 + c as i32)
    } else {
        let (d, n) = tsn_shortest(a); let d = d.to_vec();
        (d, n - 1)
    };
    tsn_digits_push(&mut out, &d[..1]);
    if d.len() > 1 { out.push(b'.' as u16); tsn_digits_push(&mut out, &d[1..]); }
    tsn_exp_push(&mut out, e);
    Ok(TsnStr::from_vec(out))
}

// Number.prototype.toPrecision(p).
pub fn tsn_to_precision(x: f64, p: i32) -> Result<TsnStr, TsnErr> {
    if !x.is_finite() { return Ok(tsn_f64_str(x)); }
    if !(1..=100).contains(&p) { return Err(TsnErr::new(TsnErrKind::RangeError, "toPrecision argument must be between 1 and 100")); }
    let mut out: Vec<u16> = Vec::new();
    if x < 0.0 { out.push(b'-' as u16); }
    let a = x.abs();
    let (m, e) = if a == 0.0 { (vec![b'0'; p as usize], 0) } else {
        let (d, n) = tsn_exact(a);
        let (r, c) = tsn_round_at(&d, p as usize);
        (r, n - 1 + c as i32)
    };
    if e < -6 || e >= p {
        tsn_digits_push(&mut out, &m[..1]);
        if p > 1 { out.push(b'.' as u16); tsn_digits_push(&mut out, &m[1..]); }
        tsn_exp_push(&mut out, e);
    } else if e == p - 1 {
        tsn_digits_push(&mut out, &m);
    } else if e >= 0 {
        tsn_digits_push(&mut out, &m[..e as usize + 1]);
        out.push(b'.' as u16);
        tsn_digits_push(&mut out, &m[e as usize + 1..]);
    } else {
        tsn_ascii_push(&mut out, "0.");
        for _ in 0..-(e + 1) { out.push(b'0' as u16); }
        tsn_digits_push(&mut out, &m);
    }
    Ok(TsnStr::from_vec(out))
}

// ---- string → number: parseFloat, parseInt and Number(s) with the JS grammar ----

/// ECMAScript WhiteSpace and LineTerminator (what trim, parseFloat, parseInt and Number strip): TAB, VT, FF, SP,
/// NBSP, ZWNBSP (U+FEFF), the Unicode Zs (U+1680, U+2000–U+200A, U+202F, U+205F, U+3000), LF, CR, LS and PS.
/// It is not Rust's char::is_whitespace (which excludes U+FEFF and includes U+0085).
pub fn tsn_is_ws(c: u16) -> bool {
    matches!(c, 0x09 | 0x0b | 0x0c | 0x20 | 0xa0 | 0xfeff | 0x1680 | 0x2000..=0x200a | 0x202f | 0x205f | 0x3000 | 0x0a | 0x0d | 0x2028 | 0x2029)
}

// Value of a base-36 digit (0-9, a-z, A-Z), or 99.
fn tsn_digit(c: u16) -> u32 {
    match c { 0x30..=0x39 => (c - 0x30) as u32, 0x61..=0x7a => (c - 0x61 + 10) as u32, 0x41..=0x5a => (c - 0x41 + 10) as u32, _ => 99 }
}

// The exact integer of some digits in base r, rounded to the nearest double (ties to even).
fn tsn_int_digits(ds: &[u16], r: u32) -> f64 {
    let mut big: Vec<u32> = Vec::new(); // base 2^32, least significant first
    for &c in ds {
        let mut carry = tsn_digit(c) as u64;
        for l in big.iter_mut() { let v = *l as u64 * r as u64 + carry; *l = v as u32; carry = v >> 32; }
        if carry > 0 { big.push(carry as u32); }
    }
    while big.last() == Some(&0) { big.pop(); }
    if big.is_empty() { return 0.0; }
    let top = *big.last().unwrap();
    let bits = (big.len() as i64 - 1) * 32 + (32 - top.leading_zeros()) as i64;
    if bits <= 64 {
        let mut v = 0u64;
        for &l in big.iter().rev() { v = (v << 32) | l as u64; }
        return v as f64;
    }
    // The top 64 bits and a "sticky" bit if anything remains below: u64 → f64 then rounds correctly.
    let shift = bits - 64;
    let bit = |i: i64| -> u64 { ((big[(i / 32) as usize] >> (i % 32)) & 1) as u64 };
    let mut hi = 0u64;
    for i in (shift..bits).rev() { hi = (hi << 1) | bit(i); }
    if (0..shift).any(|i| bit(i) != 0) { hi |= 1; }
    if shift > 1000 { return f64::INFINITY; }
    (hi as f64) * f64::from_bits(((shift + 1023) as u64) << 52)
}

// StrDecimalLiteral prefix from the start of s (sign, Infinity, digits, point, exponent): how many units
// it takes (0 if none) and its value rounded to the nearest double.
fn tsn_decimal_prefix(s: &[u16]) -> (usize, f64) {
    let mut i = 0;
    let mut neg = false;
    if i < s.len() && (s[i] == b'+' as u16 || s[i] == b'-' as u16) { neg = s[i] == b'-' as u16; i += 1; }
    let inf: Vec<u16> = "Infinity".encode_utf16().collect();
    if s[i..].starts_with(&inf) { return (i + 8, if neg { f64::NEG_INFINITY } else { f64::INFINITY }); }
    let dig = |c: u16| (0x30..=0x39).contains(&c);
    let mut txt = String::from(if neg { "-" } else { "" });
    let a = i;
    while i < s.len() && dig(s[i]) { txt.push(s[i] as u8 as char); i += 1; }
    let mut n = i - a;
    if i < s.len() && s[i] == b'.' as u16 {
        let b = i + 1;
        let mut j = b;
        while j < s.len() && dig(s[j]) { j += 1; }
        if n > 0 || j > b {
            txt.push('.');
            for &c in &s[b..j] { txt.push(c as u8 as char); }
            n += j - b;
            i = j;
        }
    }
    if n == 0 { return (0, f64::NAN); }
    if n > 0 && i < s.len() && (s[i] == b'e' as u16 || s[i] == b'E' as u16) {
        let mut j = i + 1;
        let mut e = String::from("e");
        if j < s.len() && (s[j] == b'+' as u16 || s[j] == b'-' as u16) { e.push(s[j] as u8 as char); j += 1; }
        let b = j;
        while j < s.len() && dig(s[j]) { e.push(s[j] as u8 as char); j += 1; }
        if j > b { txt.push_str(&e); i = j; }
    }
    if txt.ends_with('.') { txt.push('0'); }
    if txt.starts_with('.') || txt.starts_with("-.") { txt = txt.replacen('.', "0.", 1); }
    (i, txt.parse::<f64>().unwrap_or(f64::NAN))
}

/// parseFloat(s).
pub fn tsn_parse_float(s: &[u16]) -> f64 {
    let mut i = 0;
    while i < s.len() && tsn_is_ws(s[i]) { i += 1; }
    let (n, v) = tsn_decimal_prefix(&s[i..]);
    if n == 0 { f64::NAN } else { v }
}

/// Number(s) (StringToNumber): no surrounding whitespace, "" is 0, 0x/0o/0b, and otherwise a decimal literal.
pub fn tsn_to_number(s: &[u16]) -> f64 {
    let mut a = 0;
    let mut b = s.len();
    while a < b && tsn_is_ws(s[a]) { a += 1; }
    while b > a && tsn_is_ws(s[b - 1]) { b -= 1; }
    let t = &s[a..b];
    if t.is_empty() { return 0.0; }
    if t.len() > 2 && t[0] == b'0' as u16 {
        let r = match t[1] { 0x78 | 0x58 => 16, 0x6f | 0x4f => 8, 0x62 | 0x42 => 2, _ => 0 };
        if r != 0 {
            let ds = &t[2..];
            return if ds.iter().all(|&c| tsn_digit(c) < r) { tsn_int_digits(ds, r) } else { f64::NAN };
        }
    }
    let (n, v) = tsn_decimal_prefix(t);
    if n == t.len() { v } else { f64::NAN }
}

/// parseInt(s, radix): radix already converted with ToInt32 (0 if not passed). In bases 2, 4, 8, 16 and 32, the exact
/// integer rounded to the nearest double, as the specification requires. In the others, Hermes's: it accumulates in doubles
/// digit by digit (r = r * radix + d; exact below 2^53). Also in base 10, where the specification requires correct
/// rounding (V8 does it) and Hermes does not until its commit d4914febb4 (2026-11-18), later than the Hermes in
/// React Native 0.88/0.89 (measured on the iOS simulator and the Android emulator): once React Native includes it,
/// base 10 goes back to tsn_int_digits.
pub fn tsn_parse_int(s: &[u16], radix: i32) -> f64 {
    let mut i = 0;
    while i < s.len() && tsn_is_ws(s[i]) { i += 1; }
    let mut neg = false;
    if i < s.len() && (s[i] == b'+' as u16 || s[i] == b'-' as u16) { neg = s[i] == b'-' as u16; i += 1; }
    let mut r = radix;
    let mut strip = true;
    if r != 0 {
        if !(2..=36).contains(&r) { return f64::NAN; }
        if r != 16 { strip = false; }
    } else { r = 10; }
    if strip && i + 1 < s.len() && s[i] == b'0' as u16 && (s[i + 1] == b'x' as u16 || s[i + 1] == b'X' as u16) { i += 2; r = 16; }
    let a = i;
    while i < s.len() && tsn_digit(s[i]) < r as u32 { i += 1; }
    if i == a { return f64::NAN; }
    let v = if (r as u32).is_power_of_two() {
        tsn_int_digits(&s[a..i], r as u32)
    } else {
        s[a..i].iter().fold(0.0_f64, |acc, &c| acc * r as f64 + tsn_digit(c) as f64)
    };
    if neg { -v } else { v }
}
// ---- String.prototype methods (indices in UTF-16 units, with the specification's rules) ----

fn tsn_clamp(i: i32, len: usize) -> usize { (i.max(0) as usize).min(len) }

/// s[i]: one unit; out of range JS gives undefined (here, a panic, as with arrays).
pub fn tsn_str_unit(s: &[u16], i: i32) -> TsnStr {
    if i < 0 || i as usize >= s.len() { panic!("[{}]: index out of range for a string of length {} (undefined in JavaScript)", i, s.len()); }
    TsnStr::from_slice(&s[i as usize..i as usize + 1])
}
/// s.at(i): negative counts from the end; out of range, undefined in JS (here, a panic).
pub fn tsn_str_at(s: &[u16], i: i32) -> TsnStr { let k = tsn_at(i, s.len()); TsnStr::from_slice(&s[k..k + 1]) }
pub fn tsn_char_at(s: &[u16], i: i32) -> TsnStr {
    if i < 0 || i as usize >= s.len() { TsnStr::new() } else { TsnStr::from_slice(&s[i as usize..i as usize + 1]) }
}
pub fn tsn_char_code_at(s: &[u16], i: i32) -> f64 { if i < 0 || i as usize >= s.len() { f64::NAN } else { s[i as usize] as f64 } }
/// codePointAt: joins a surrogate pair; a lone surrogate is its own value. Out of range, undefined (panic).
pub fn tsn_code_point_at(s: &[u16], i: i32) -> i32 {
    if i < 0 || i as usize >= s.len() { panic!("codePointAt({}): index out of range for a string of length {} (undefined in JavaScript)", i, s.len()); }
    let k = i as usize;
    let a = s[k];
    if (0xd800..0xdc00).contains(&a) && k + 1 < s.len() && (0xdc00..0xe000).contains(&s[k + 1]) {
        return 0x10000 + (((a as i32) - 0xd800) << 10) + (s[k + 1] as i32 - 0xdc00);
    }
    a as i32
}
fn tsn_find(s: &[u16], p: &[u16], from: usize) -> Option<usize> {
    if p.len() > s.len() { return None; }
    (from..=s.len() - p.len()).find(|&k| &s[k..k + p.len()] == p)
}
pub fn tsn_str_index_of(s: &[u16], p: &[u16], from: i32) -> i32 {
    tsn_find(s, p, tsn_clamp(from, s.len())).map_or(-1, |k| k as i32)
}
/// lastIndexOf(p, from): without from (or NaN in JS) it searches from the end.
pub fn tsn_str_last_index_of(s: &[u16], p: &[u16], from: i32) -> i32 {
    if p.len() > s.len() { return -1; }
    let start = tsn_clamp(from, s.len()).min(s.len() - p.len());
    (0..=start).rev().find(|&k| &s[k..k + p.len()] == p).map_or(-1, |k| k as i32)
}
pub fn tsn_includes(s: &[u16], p: &[u16], from: i32) -> bool { tsn_find(s, p, tsn_clamp(from, s.len())).is_some() }
pub fn tsn_starts_with(s: &[u16], p: &[u16], pos: i32) -> bool { s[tsn_clamp(pos, s.len())..].starts_with(p) }
pub fn tsn_ends_with(s: &[u16], p: &[u16], end: i32) -> bool { s[..tsn_clamp(end, s.len())].ends_with(p) }
// String.prototype.split with a text separator (or without one), as in the specification: with lim = 0, []; without a separator,
// [s]; with '', the first lim units; with an empty s and a non-empty separator, [''].
pub fn tsn_split(s: &[u16], sep: Option<&[u16]>, lim: u32) -> Vec<TsnStr> {
    let mut out = Vec::new();
    if lim == 0 { return out; }
    let sep = match sep { None => { out.push(TsnStr::from_slice(s)); return out; } Some(p) => p };
    if sep.is_empty() {
        for &c in s.iter().take(lim as usize) { out.push(TsnStr::from_slice(&[c])); }
        return out;
    }
    if s.is_empty() { out.push(TsnStr::new()); return out; }
    let mut p = 0;
    while let Some(q) = tsn_find(s, sep, p) {
        out.push(TsnStr::from_slice(&s[p..q]));
        if out.len() as u32 == lim { return out; }
        p = q + sep.len();
    }
    out.push(TsnStr::from_slice(&s[p..]));
    out
}
pub fn tsn_slice(s: &[u16], a: i32, b: i32) -> TsnStr { TsnStr::from_slice(&s[tsn_range(s.len(), a, b)]) }
pub fn tsn_substring(s: &[u16], a: i32, b: i32) -> TsnStr {
    let (x, y) = (tsn_clamp(a, s.len()), tsn_clamp(b, s.len()));
    TsnStr::from_slice(&s[x.min(y)..x.max(y)])
}
// isWellFormed (ES2024): no lone surrogate (a high one without a low one after it, or a low one without a high one before it).
pub fn tsn_is_well_formed(s: &[u16]) -> bool {
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        if (0xD800..0xDC00).contains(&c) {
            if i + 1 < s.len() && (0xDC00..0xE000).contains(&s[i + 1]) { i += 2; continue; }
            return false;
        }
        if (0xDC00..0xE000).contains(&c) { return false; }
        i += 1;
    }
    true
}
// toWellFormed (ES2024): each lone surrogate becomes U+FFFD; pairs stay.
pub fn tsn_to_well_formed(s: &[u16]) -> TsnStr {
    let mut v = s.to_vec();
    let mut i = 0;
    while i < v.len() {
        let c = v[i];
        if (0xD800..0xDC00).contains(&c) && i + 1 < v.len() && (0xDC00..0xE000).contains(&v[i + 1]) { i += 2; continue; }
        if (0xD800..0xE000).contains(&c) { v[i] = 0xFFFD; }
        i += 1;
    }
    TsnStr::from_vec(v)
}
pub fn tsn_trim(s: &[u16], start: bool, end: bool) -> TsnStr {
    let mut a = 0;
    let mut b = s.len();
    if start { while a < b && tsn_is_ws(s[a]) { a += 1; } }
    if end { while b > a && tsn_is_ws(s[b - 1]) { b -= 1; } }
    TsnStr::from_slice(&s[a..b])
}
// padStart/padEnd: Hermes's RangeErrors (String.cpp stringPad): a padding of more than MAX units, and otherwise, a
// string that does not fit.
pub fn tsn_pad(s: &[u16], max: i32, fill: &[u16], at_start: bool) -> Result<TsnStr, TsnErr> {
    if max <= s.len() as i32 || fill.is_empty() { return Ok(TsnStr::from_slice(s)); }
    let n = max as usize - s.len();
    if n > TSN_STR_MAX { return Err(TsnErr::new(TsnErrKind::RangeError, "String pad result exceeds limit")); }
    if max as usize > TSN_STR_MAX { return Err(tsn_str_too_long()); }
    let padding: Vec<u16> = fill.iter().cycle().take(n).cloned().collect();
    let mut v = Vec::with_capacity(max as usize);
    if at_start { v.extend_from_slice(&padding); v.extend_from_slice(s); } else { v.extend_from_slice(s); v.extend_from_slice(&padding); }
    Ok(TsnStr::from_vec(v))
}
// repeat(n): RangeError if n is negative or the result does not fit (Hermes's checks, String.cpp).
pub fn tsn_repeat(s: &[u16], n: i32) -> Result<TsnStr, TsnErr> {
    if n < 0 { return Err(TsnErr::new(TsnErrKind::RangeError, "String.prototype.repeat count must be finite and non-negative")); }
    if n == 0 || s.is_empty() { return Ok(TsnStr::new()); }
    if s.len() as f64 > TSN_STR_MAX as f64 / n as f64 { return Err(TsnErr::new(TsnErrKind::RangeError, "String.prototype.repeat result exceeds limit")); }
    Ok(TsnStr::from_vec(s.repeat(n as usize)))
}
// GetSubstitution with a text pattern (no groups): $$, $&, $\` and $'; $1, $<…> and the rest stay as they are.
fn tsn_substitution(out: &mut Vec<u16>, s: &[u16], pos: usize, m: usize, r: &[u16]) {
    let mut i = 0;
    while i < r.len() {
        if r[i] == b'$' as u16 && i + 1 < r.len() {
            match r[i + 1] {
                0x24 => { out.push(0x24); i += 2; continue; }
                0x26 => { out.extend_from_slice(&s[pos..pos + m]); i += 2; continue; }
                0x60 => { out.extend_from_slice(&s[..pos]); i += 2; continue; }
                0x27 => { out.extend_from_slice(&s[pos + m..]); i += 2; continue; }
                _ => {}
            }
        }
        out.push(r[i]);
        i += 1;
    }
}
// The units tsn_substitution writes (without writing them).
fn tsn_substitution_len(s: &[u16], pos: usize, m: usize, r: &[u16]) -> u64 {
    let mut n: u64 = 0;
    let mut i = 0;
    while i < r.len() {
        if r[i] == b'$' as u16 && i + 1 < r.len() {
            match r[i + 1] {
                0x24 => { n += 1; i += 2; continue; }
                0x26 => { n += m as u64; i += 2; continue; }
                0x60 => { n += pos as u64; i += 2; continue; }
                0x27 => { n += (s.len() - pos - m) as u64; i += 2; continue; }
                _ => {}
            }
        }
        n += 1;
        i += 1;
    }
    n
}
/// replace(p, r) (all = false: the first occurrence) and replaceAll(p, r), with a text pattern. A result that does not
/// fit is Hermes's RangeError (measured before writing it).
pub fn tsn_replace(s: &[u16], p: &[u16], r: &[u16], all: bool) -> Result<TsnStr, TsnErr> {
    let mut pos: Vec<usize> = Vec::new();
    let mut k = tsn_find(s, p, 0);
    while let Some(x) = k {
        pos.push(x);
        if !all { break; }
        k = tsn_find(s, p, x + p.len().max(1)).filter(|_| x + p.len().max(1) <= s.len());
    }
    if pos.is_empty() { return Ok(TsnStr::from_slice(s)); }
    let mut length = (s.len() - pos.len() * p.len()) as u64;
    for &x in &pos { length += tsn_substitution_len(s, x, p.len(), r); }
    if length > TSN_STR_MAX as u64 { return Err(tsn_str_too_long()); }
    let mut out = Vec::with_capacity(length as usize);
    let mut last = 0;
    for &x in &pos {
        out.extend_from_slice(&s[last..x]);
        tsn_substitution(&mut out, s, x, p.len(), r);
        last = x + p.len();
    }
    out.extend_from_slice(&s[last..]);
    Ok(TsnStr::from_vec(out))
}
// String.fromCharCode: ToUint16 of each argument.
pub fn tsn_from_char_code(cs: &[u16]) -> TsnStr { TsnStr::from_slice(cs) }
pub fn tsn_to_uint16(x: f64) -> u16 { tsn_to_int32(x) as u16 }
// String.fromCodePoint: an integer from 0 to 0x10FFFF, otherwise RangeError.
pub fn tsn_code_point_push(out: &mut Vec<u16>, x: f64) -> Result<(), TsnErr> {
    if !(x >= 0.0 && x <= 1114111.0 && x.trunc() == x) {
        let mut m: Vec<u16> = "Invalid code point ".encode_utf16().collect();
        tsn_f64_push(x, &mut m);
        return Err(TsnErr::with(TsnErrKind::RangeError, TsnStr::from_vec(m)));
    }
    let c = x as u32;
    if c < 0x10000 { out.push(c as u16); } else { out.push((0xd800 + ((c - 0x10000) >> 10)) as u16); out.push((0xdc00 + ((c - 0x10000) & 0x3ff)) as u16); }
    Ok(())
}

// toUpperCase / toLowerCase / normalize: the same platform function Hermes calls (String.cpp convertCase and
// stringPrototypeNormalize, docs/measurements/hermes-platform-2026-12-12.md), without going through the JS runtime:
// - ASCII: here, same as Hermes's fast path (mask <= 127). normalize does not change ASCII with any form.
// - Apple: CoreFoundation, as in PlatformUnicodeCF.cpp: CFStringUppercase/CFStringLowercase with a NULL locale and
//   CFStringNormalize, over a CFMutableString created the same way (CFStringCreateMutable + CFStringAppendCharacters).
// - Android: Hermes calls com.facebook.hermes.unicode.AndroidUnicodeUtils through JNI (String#toUpperCase(Locale.ENGLISH),
//   java.text.Normalizer); the bridge makes that same call (XtrHost.string_op, cpp/xtr_jsi.cpp) and, if it cannot, asks
//   the runtime. Without a host (code called from C), uppercase with Rust's tables and normalize with a panic.
#[cfg(target_vendor = "apple")]
mod tsn_cf {
    use std::ffi::c_void;
    type CFIndex = isize;
    #[repr(C)]
    struct CFRange { location: CFIndex, length: CFIndex }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateMutable(alloc: *const c_void, max_length: CFIndex) -> *mut c_void;
        fn CFStringAppendCharacters(s: *mut c_void, chars: *const u16, n: CFIndex);
        fn CFStringUppercase(s: *mut c_void, locale: *const c_void);
        fn CFStringLowercase(s: *mut c_void, locale: *const c_void);
        fn CFStringNormalize(s: *mut c_void, form: CFIndex);
        fn CFStringGetLength(s: *const c_void) -> CFIndex;
        fn CFStringGetCharacters(s: *const c_void, range: CFRange, buffer: *mut u16);
        fn CFRelease(cf: *const c_void);
    }
    // Whoever links the staticlib (the app, with Xcode; the tests, with cc) does not have to add -framework CoreFoundation:
    // the object carrying this symbol requests the framework (LC_LINKER_OPTION, as XtrLink.m requests -lxtr_app), and
    // applyFix() reads the symbol, so the linker always loads that object when these functions are used.
    ::std::arch::global_asm!(
        r#".linker_option "-framework", "CoreFoundation""#,
        ".section __TEXT,__const",
        ".globl _tsn_cf_link",
        ".private_extern _tsn_cf_link",
        "_tsn_cf_link:",
        ".byte 0",
        ".text",
    );
    extern "C" { static tsn_cf_link: u8; }
    /// op: 0 uppercase, 1 lowercase, 2 + form (0 NFC, 1 NFD, 2 NFKC, 3 NFKD, Hermes's order). The result is
    /// written to \`out\` (which can be the same buffer as the input: CoreFoundation has already copied it).
    pub fn applyFix(text: &[u16], op: u8) -> Outcome {
        unsafe {
            std::ptr::read_volatile(std::ptr::addr_of!(tsn_cf_link));
            let cf = CFStringCreateMutable(std::ptr::null(), 0);
            assert!(!cf.is_null(), "CFStringCreateMutable failed");
            CFStringAppendCharacters(cf, text.as_ptr(), text.len() as CFIndex);
            match op {
                0 => CFStringUppercase(cf, std::ptr::null()),
                1 => CFStringLowercase(cf, std::ptr::null()),
                // Hermes's NormalizationForm (C, D, KC, KD) → CFStringNormalizationForm (D = 0, KD = 1, C = 2, KC = 3).
                _ => CFStringNormalize(cf, [2, 0, 3, 1][(op - 2) as usize]),
            }
            Outcome(cf)
        }
    }
    pub struct Outcome(*mut c_void);
    impl Outcome {
        pub fn length(&self) -> usize { unsafe { CFStringGetLength(self.0) as usize } }
        pub fn write(self, out: &mut Vec<u16>) {
            unsafe {
                let n = CFStringGetLength(self.0);
                out.clear();
                out.resize(n as usize, 0);
                CFStringGetCharacters(self.0, CFRange { location: 0, length: n }, out.as_mut_ptr());
            }
        }
    }
    impl Drop for Outcome { fn drop(&mut self) { unsafe { CFRelease(self.0) } } }
}

fn tsn_ascii_case(v: &mut [u16], upper: bool) {
    for c in v.iter_mut() {
        let b = *c as u8;
        *c = (if upper { b.to_ascii_uppercase() } else { b.to_ascii_lowercase() }) as u16;
    }
}

// A platform result (uppercase that lengthens, normalize) that does not fit: Hermes's RangeError when creating it.
#[inline]
#[allow(dead_code)]
fn tsn_fits(v: Vec<u16>) -> Result<TsnStr, TsnErr> { if v.len() > TSN_STR_MAX { return Err(tsn_str_too_long()); } Ok(TsnStr::from_vec(v)) }

pub fn tsn_case(s: &[u16], upper: bool) -> Result<TsnStr, TsnErr> {
    if s.iter().all(|&c| c < 0x80) {
        let mut v = s.to_vec();
        tsn_ascii_case(&mut v, upper);
        return Ok(TsnStr::from_vec(v));
    }
    #[cfg(target_vendor = "apple")]
    {
        let r = tsn_cf::applyFix(s, if upper { 0 } else { 1 });
        if r.length() > TSN_STR_MAX { return Err(tsn_str_too_long()); }
        let mut out = Vec::new();
        r.write(&mut out);
        Ok(TsnStr::from_vec(out))
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        if let Some(r) = tsn_console::string_op(if upper { 0 } else { 1 }, s, 0) {
            match r { Ok(Some(v)) => return tsn_fits(v), _ => panic!("String.prototype.{} did not return a string", if upper { "toUpperCase" } else { "toLowerCase" }) }
        }
        tsn_fits(tsn_case_rust(s, upper).into_vec())
    }
}

/// What the generated code passes as a receiver that is no longer used (a temporary, \`x\` in \`x = x.toUpperCase()\` or in
/// \`return x.toUpperCase()\`): the string itself, or a reference (then it is shared and not changed in place).
pub trait TsnOwn { fn tsn_own(self) -> TsnStr; }
impl TsnOwn for TsnStr { #[inline] fn tsn_own(self) -> TsnStr { self } }
impl TsnOwn for &TsnStr { #[inline] fn tsn_own(self) -> TsnStr { self.clone() } }
impl TsnOwn for &mut TsnStr { #[inline] fn tsn_own(self) -> TsnStr { self.clone() } }
impl TsnOwn for &[u16] { #[inline] fn tsn_own(self) -> TsnStr { TsnStr::from_slice(self) } }

/// toUpperCase/toLowerCase of a string that is no longer used: if nobody else shares it, the result is written into the same
/// buffer (ASCII without copying; on Apple, CoreFoundation's copy and no other). JS cannot see the difference: strings
/// are values.
pub fn tsn_case_own(s: impl TsnOwn, upper: bool) -> Result<TsnStr, TsnErr> {
    let mut s = s.tsn_own();
    if let Some(v) = s.unique() {
        if v.iter().all(|&c| c < 0x80) {
            tsn_ascii_case(v, upper);
            return Ok(s);
        }
        #[cfg(target_vendor = "apple")]
        {
            let r = tsn_cf::applyFix(v, if upper { 0 } else { 1 });
            if r.length() > TSN_STR_MAX { return Err(tsn_str_too_long()); }
            r.write(v);
            return Ok(s);
        }
    }
    tsn_case(&s, upper)
}

// Without a host outside Apple: runs of valid text with str::to_uppercase/to_lowercase (final sigma included);
// lone surrogates, as they are.
#[allow(dead_code)]
fn tsn_case_rust(s: &[u16], upper: bool) -> TsnStr {
    let mut out: Vec<u16> = Vec::with_capacity(s.len());
    let mut leg = String::new();
    let flush = |leg: &mut String, out: &mut Vec<u16>| {
        let t = if upper { leg.to_uppercase() } else { leg.to_lowercase() };
        out.extend(t.encode_utf16());
        leg.clear();
    };
    for r in char::decode_utf16(s.iter().cloned()) {
        match r {
            Ok(c) => leg.push(c),
            Err(e) => { flush(&mut leg, &mut out); out.push(e.unpaired_surrogate()); }
        }
    }
    flush(&mut leg, &mut out);
    TsnStr::from_vec(out)
}

// The normalize form (0 NFC, 1 NFD, 2 NFKC, 3 NFKD), or Hermes's RangeError ("Invalid normalization form: X").
fn tsn_norm_form(form: &[u16]) -> Result<i32, TsnErr> {
    let k = match &String::from_utf16_lossy(form)[..] { "NFC" => 0, "NFD" => 1, "NFKC" => 2, "NFKD" => 3, _ => -1 };
    if k >= 0 && form.iter().all(|&c| c < 0x80) { return Ok(k); }
    let mut m: Vec<u16> = "Invalid normalization form: ".encode_utf16().collect();
    m.extend_from_slice(form);
    Err(TsnErr::with(TsnErrKind::RangeError, TsnStr::from_vec(m)))
}

fn tsn_normalize_k(s: &[u16], k: i32) -> Result<TsnStr, TsnErr> {
    #[cfg(target_vendor = "apple")]
    {
        let r = tsn_cf::applyFix(s, 2 + k as u8);
        if r.length() > TSN_STR_MAX { return Err(tsn_str_too_long()); }
        let mut out = Vec::new();
        r.write(&mut out);
        Ok(TsnStr::from_vec(out))
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        match tsn_console::string_op(2, s, k) {
            Some(Ok(Some(v))) => tsn_fits(v),
            Some(_) => panic!("String.prototype.normalize did not return a string"),
            None => panic!("normalize() of non-ASCII text needs the JavaScript runtime (no host on this thread)"),
        }
    }
}

pub fn tsn_normalize(s: &[u16], form: &[u16]) -> Result<TsnStr, TsnErr> {
    let k = tsn_norm_form(form)?;
    if s.iter().all(|&c| c < 0x80) { return Ok(TsnStr::from_slice(s)); }
    tsn_normalize_k(s, k)
}

/// normalize of a string that is no longer used: ASCII is the same string (no copy); on Apple, if nobody else
/// shares it, the result goes into the same buffer.
pub fn tsn_normalize_own(s: impl TsnOwn, form: &[u16]) -> Result<TsnStr, TsnErr> {
    let k = tsn_norm_form(form)?;
    let mut s = s.tsn_own();
    if s.iter().all(|&c| c < 0x80) { return Ok(s); }
    #[cfg(target_vendor = "apple")]
    {
        if let Some(v) = s.unique() {
            let r = tsn_cf::applyFix(v, 2 + k as u8);
            if r.length() > TSN_STR_MAX { return Err(tsn_str_too_long()); }
            r.write(v);
            return Ok(s);
        }
    }
    tsn_normalize_k(&s, k)
}

// e.message and e.name of an error caught in a catch. Those thrown by XTR code carry their class and message; for
// what the runtime threw (a console that throws) the host is asked, which keeps the original value.
pub fn tsn_err_message(e: &TsnErr) -> TsnStr {
    if e.host_n() != 0 { return tsn_err_host_prop(e, 3, "message"); }
    e.message().cloned().unwrap_or_default()
}
pub fn tsn_err_name(e: &TsnErr) -> TsnStr {
    if e.host_n() != 0 { return tsn_err_host_prop(e, 4, "name"); }
    if let Some(n) = e.own_name() { return n; }
    TsnStr::from_str(e.name())
}
fn tsn_err_host_prop(e: &TsnErr, op: u8, prop: &str) -> TsnStr {
    match tsn_console::string_op(op, &[], e.host_n() as i32) {
        Some(Ok(Some(v))) => TsnStr::from_vec(v),
        _ => panic!("e.{} of a thrown value that has no string {} (undefined in JavaScript)", prop, prop),
    }
}
`;
