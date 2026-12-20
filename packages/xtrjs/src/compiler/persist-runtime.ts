// The native save and load of stores (store stage 3, docs/store-format.md): the Rust runtime that writes and reads store
// files, emitted only by programs with an exported store (persist-emit.ts; a program without one emits the same Rust as
// before). It is the Rust half of the JavaScript twin, store/format.cjs: the same bytes for the same values, and for any
// file the same result (`ok`, or the cause: damaged, incompatible, newer), found by the same checks in the same order.
// Each function below says which function of the twin it ports; a change to one is a change to both.
//
// Decisions:
// - Columns in between (TsnPCol): saving turns the store's values into columns on the JavaScript thread (numbers copied,
//   strings shared: a TsnStr is an Arc that nobody changes in place while shared), and the files worker writes the
//   bytes from them. Loading reads the whole file into columns, the app's types already applied, and only then does
//   the generated code build the values and assign them: a file that is not `ok` changes nothing. TsnPCol holds only
//   numbers, Vecs and TsnStr, so it is Send by itself (no `unsafe impl`).
// - The app's types are the schema the store writes (persist-emit.ts makes its bytes at compile time), read with the same
//   parser as a file's: one description, no code per type for the reader or the writer.
// - The app's nodes and the file's live in one arena (Vec<TsnPN>), so "the same node" (f === a in the twin: reading the
//   old data, or enum keys read with their own type) is the same index.
// - Never trusts a length: each count is checked against the bytes left before anything is allocated for it, every
//   position stays within the file, and nothing in here panics on any input (tests/store-persist-native.test.ts runs the
//   twin's sweep of damaged files under ASan). The C entry points catch any panic anyway.
// - Only the cause leaves: the twin's details and its old data are for JavaScript (store/index.cjs decodes the file again
//   with the twin when the cause is `incompatible`).
// - Loaded strings are one allocation each (TsnStr::from_vec), not views of a shared buffer: a TsnStr owns its units,
//   and sharing one buffer per column would add a cost to every string operation afterwards.
export const PERSIST_RUNTIME = `
// ---- Store files: native save and load (docs/store-format.md; persist-runtime.ts) ----

const TSN_P_DAMAGED: u8 = 1;
const TSN_P_INCOMPATIBLE: u8 = 2;
const TSN_P_NEWER: u8 = 3;
type TsnPR<T> = Result<T, u8>;
const TSN_P_HEADER: usize = 24;
const TSN_P_MAX_DEPTH: u32 = 64;
// Type tags (format.cjs).
const TSN_T_I32: u8 = 1;
const TSN_T_F64: u8 = 2;
const TSN_T_BOOL: u8 = 3;
const TSN_T_STRING: u8 = 4;
const TSN_T_RECORD: u8 = 8;

/// A literal: a value of a \`oneOf\` or a union's tag.
#[derive(Clone)]
pub enum TsnPLit { S(Vec<u16>), F(f64), B(bool) }
/// An f64 as SameValueZero sees it: every NaN alike, -0 as +0.
#[inline]
fn tsn_p_fkey(v: f64) -> u64 { if v != v { 0x7ff8_0000_0000_0000 } else if v == 0.0 { 0 } else { v.to_bits() } }
impl TsnPLit {
    fn same(&self, o: &TsnPLit) -> bool {
        match (self, o) {
            (TsnPLit::S(a), TsnPLit::S(b)) => a == b,
            (TsnPLit::F(a), TsnPLit::F(b)) => tsn_p_fkey(*a) == tsn_p_fkey(*b),
            (TsnPLit::B(a), TsnPLit::B(b)) => a == b,
            _ => false,
        }
    }
}

/// A union (unionNode): its tag, the kind of its tag values, each variant's tag value (and enum member name), its
/// records, where the tag is in each and each record without its tag (the data written).
pub struct TsnPU { tag: Vec<u16>, prim: u8, tags: Vec<TsnPLit>, names: Option<Vec<Vec<u16>>>, vars: Vec<usize>, data: Vec<usize> }

/// A node of a type (format.cjs), the app's or a file's; the inner types are indices in the same arena.
pub enum TsnPN {
    /// A file's field whose type has something this version does not know.
    Unknown,
    I32, F64, Bool, Str, Date,
    OneOf(u8, Vec<TsnPLit>),
    Enum(Vec<Vec<u16>>, Vec<f64>),
    Opt(u8, usize),
    Rec(Vec<Vec<u16>>, Vec<usize>),
    Tup(Vec<usize>),
    Arr(usize),
    Typed(u8),
    Map(usize, usize),
    Set(usize),
    Union(Box<TsnPU>),
    /// The key's name, the row (a record) and where the key is in it.
    Table(Vec<u16>, usize, usize),
}

impl TsnPN {
    /// The tag of its kind in the schema (0 for Unknown).
    fn t(&self) -> u8 {
        match self {
            TsnPN::Unknown => 0, TsnPN::I32 => 1, TsnPN::F64 => 2, TsnPN::Bool => 3, TsnPN::Str => 4, TsnPN::Date => 5,
            TsnPN::OneOf(..) => 6, TsnPN::Opt(..) => 7, TsnPN::Rec(..) => 8, TsnPN::Tup(..) => 9, TsnPN::Arr(..) => 10,
            TsnPN::Typed(..) => 11, TsnPN::Map(..) => 12, TsnPN::Set(..) => 13, TsnPN::Union(..) => 14, TsnPN::Table(..) => 15,
            TsnPN::Enum(..) => 16,
        }
    }
    /// The primitive of a literal type, an enum (f64) or a union's tags; 0 otherwise.
    fn prim(&self) -> u8 {
        match self { TsnPN::OneOf(p, _) => *p, TsnPN::Enum(..) => TSN_T_F64, TsnPN::Union(u) => u.prim, _ => 0 }
    }
    fn is_key(&self) -> bool {
        matches!(self, TsnPN::I32 | TsnPN::F64 | TsnPN::Bool | TsnPN::Str | TsnPN::OneOf(..) | TsnPN::Enum(..))
    }
}

/// Values of one type in columns, in the app's types (Rec and Union slots by the app's fields and variants): what the
/// JavaScript thread hands to the writer, and what the reader hands to the generated code.
pub enum TsnPCol {
    I32(Vec<i32>),
    /// f64, Date (its time), enums and number literals.
    F64(Vec<f64>),
    Bool(Vec<bool>),
    Str(Vec<TsnStr>),
    /// Each value's state (0 present, 1 undefined, 2 null) and the present values.
    Opt(Vec<u8>, Box<TsnPCol>),
    /// Each field of the record (None: not in the file, or a union's tag).
    Rec(Vec<Option<TsnPCol>>),
    Tup(Vec<TsnPCol>),
    /// Where each array ends in the elements, and the elements.
    List(Vec<u32>, Box<TsnPCol>),
    /// Where each typed array ends, and all of their elements' bytes (little-endian).
    Typed(Vec<u32>, Vec<u8>),
    Map(Vec<u32>, Box<TsnPCol>, Box<TsnPCol>),
    Set(Vec<u32>, Box<TsnPCol>),
    /// Each value's variant (the app's), and each variant's records.
    Union(Vec<u32>, Vec<Option<TsnPCol>>),
    /// The number of rows, and the rows.
    Table(usize, Box<TsnPCol>),
}

/// The impossible: columns that do not match their type (generated code and the reader agree by construction).
#[cold]
#[inline(never)]
fn tsn_p_bad() -> ! { panic!("[xtr] persist: columns of another type") }

#[inline]
fn tsn_p_pad8(x: usize) -> usize { (x + 7) & !7 }
/// The bytes of a bitmap of \`m\` bits, without overflow when usize is 32 bits (m can be any u32 from a file).
#[inline]
fn tsn_p_bitmap_len(m: usize) -> usize { m / 8 + (m % 8 != 0) as usize }

/// The sets and maps the reader builds from a file's data to check it (names, literals, members, keys): SipHash for
/// every type, since a file chooses them and could otherwise hold the JavaScript thread for seconds.
type TsnPSet<T> = ::std::collections::HashSet<T, ::std::collections::hash_map::RandomState>;
type TsnPMap<K, V> = ::std::collections::HashMap<K, V, ::std::collections::hash_map::RandomState>;

/// Distinct under \`eq\`: by scanning when there are few (every real store), hashed by \`key\` otherwise, so that a
/// hostile schema with many names or literals costs linear time, as in the twin (a Set there).
fn tsn_p_all_distinct<'a, T>(xs: &'a [T], eq: impl Fn(&T, &T) -> bool, key: impl Fn(&'a T) -> TsnPKey<'a>) -> bool {
    if xs.len() <= 16 { return (1..xs.len()).all(|i| !xs[..i].iter().any(|y| eq(y, &xs[i]))); }
    let mut seen: TsnPSet<TsnPKey<'a>> = TsnPSet::with_capacity(xs.len());
    xs.iter().all(|x| seen.insert(key(x)))
}
/// A literal as a hash key: strings by their units, numbers by SameValueZero, booleans as 0 and 1.
#[derive(Hash, PartialEq, Eq)]
enum TsnPKey<'a> { S(&'a [u16]), N(u64) }
fn tsn_p_lit_key(x: &TsnPLit) -> TsnPKey<'_> {
    match x { TsnPLit::S(s) => TsnPKey::S(s), TsnPLit::F(v) => TsnPKey::N(tsn_p_fkey(*v)), TsnPLit::B(b) => TsnPKey::N(*b as u64) }
}
/// A set of literals to test values against: scanned when small, hashed otherwise.
struct TsnPLits<'a> { all: &'a [TsnPLit], keys: Option<TsnPSet<TsnPKey<'a>>> }
impl<'a> TsnPLits<'a> {
    fn new(all: &'a [TsnPLit]) -> TsnPLits<'a> {
        TsnPLits { all, keys: if all.len() > 16 { Some(all.iter().map(tsn_p_lit_key).collect()) } else { None } }
    }
    /// Whether value \`i\` of the column is one of the literals (a NaN never is).
    fn has(&self, c: &TsnPCol, i: usize) -> bool {
        let k = match c {
            TsnPCol::Str(v) => TsnPKey::S(&v[i][..]),
            TsnPCol::Bool(v) => TsnPKey::N(v[i] as u64),
            TsnPCol::F64(v) => { if v[i] != v[i] { return false; } TsnPKey::N(tsn_p_fkey(v[i])) }
            _ => return false,
        };
        match &self.keys {
            Some(h) => h.contains(&k),
            None => self.all.iter().any(|x| tsn_p_lit_key(x) == k),
        }
    }
}
#[inline]
fn tsn_p_u16(b: &[u8], p: usize) -> u16 { u16::from_le_bytes([b[p], b[p + 1]]) }
#[inline]
fn tsn_p_u32(b: &[u8], p: usize) -> u32 { u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]]) }
/// The \`m\` little-endian u32 and f64 at \`p\` (checked against the column before): over chunks, which the compiler turns
/// into a plain copy, instead of an index and its bounds check per value.
fn tsn_p_u32s(b: &[u8], p: usize, m: usize) -> impl Iterator<Item = u32> + '_ {
    b[p..p + 4 * m].chunks_exact(4).map(|q| u32::from_le_bytes([q[0], q[1], q[2], q[3]]))
}
fn tsn_p_f64s(b: &[u8], p: usize, m: usize) -> impl Iterator<Item = f64> + '_ {
    b[p..p + 8 * m].chunks_exact(8).map(|q| f64::from_le_bytes([q[0], q[1], q[2], q[3], q[4], q[5], q[6], q[7]]))
}
#[inline]
fn tsn_p_f64(b: &[u8], p: usize) -> f64 { f64::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7]]) }

// ---- CRC-32C (store/bytes.cjs crc32c; cpp/xtr_files.cpp): in hardware on arm64, slicing by 8 elsewhere ----
static TSN_P_CRC: ::std::sync::OnceLock<Box<[[u32; 256]; 8]>> = ::std::sync::OnceLock::new();
fn tsn_p_crc_tables() -> &'static [[u32; 256]; 8] {
    TSN_P_CRC.get_or_init(|| {
        let mut t = Box::new([[0u32; 256]; 8]);
        for i in 0..256u32 {
            let mut c = i;
            for _ in 0..8 { c = if c & 1 != 0 { (c >> 1) ^ 0x82F6_3B78 } else { c >> 1 }; }
            t[0][i as usize] = c;
        }
        for i in 0..256 { for k in 1..8 { t[k][i] = (t[k - 1][i] >> 8) ^ t[0][(t[k - 1][i] & 0xFF) as usize]; } }
        t
    })
}
fn tsn_p_crc_sw(b: &[u8]) -> u32 {
    let t = tsn_p_crc_tables();
    let mut c = !0u32;
    let mut ch = b.chunks_exact(8);
    for x in &mut ch {
        let lo = c ^ u32::from_le_bytes([x[0], x[1], x[2], x[3]]);
        let hi = u32::from_le_bytes([x[4], x[5], x[6], x[7]]);
        c = t[7][(lo & 0xFF) as usize] ^ t[6][((lo >> 8) & 0xFF) as usize] ^ t[5][((lo >> 16) & 0xFF) as usize] ^ t[4][(lo >> 24) as usize]
            ^ t[3][(hi & 0xFF) as usize] ^ t[2][((hi >> 8) & 0xFF) as usize] ^ t[1][((hi >> 16) & 0xFF) as usize] ^ t[0][(hi >> 24) as usize];
    }
    for &x in ch.remainder() { c = t[0][((c ^ x as u32) & 0xFF) as usize] ^ (c >> 8); }
    !c
}
#[cfg(target_arch = "aarch64")]
#[target_feature(enable = "crc")]
unsafe fn tsn_p_crc_hw(b: &[u8]) -> u32 {
    use ::std::arch::aarch64::{__crc32cb, __crc32cd};
    let mut c = !0u32;
    let mut ch = b.chunks_exact(8);
    for x in &mut ch { c = __crc32cd(c, u64::from_le_bytes([x[0], x[1], x[2], x[3], x[4], x[5], x[6], x[7]])); }
    for &x in ch.remainder() { c = __crc32cb(c, x); }
    !c
}
fn tsn_p_crc32c(b: &[u8]) -> u32 {
    #[cfg(all(target_arch = "aarch64", any(target_os = "macos", target_os = "ios")))]
    { return unsafe { tsn_p_crc_hw(b) }; }
    #[cfg(all(target_arch = "aarch64", not(any(target_os = "macos", target_os = "ios"))))]
    { if ::std::arch::is_aarch64_feature_detected!("crc") { return unsafe { tsn_p_crc_hw(b) }; } }
    #[allow(unreachable_code)]
    tsn_p_crc_sw(b)
}

// ---- The schema: the app's (bytes made by the compiler) and a file's ----

/// A cursor over the schema (Bytes in format.cjs). Invariant: pos <= end <= b.len().
struct TsnPB<'a> { b: &'a [u8], pos: usize, end: usize }
impl<'a> TsnPB<'a> {
    #[inline]
    fn need(&self, k: usize) -> TsnPR<()> { if self.end - self.pos < k { Err(TSN_P_DAMAGED) } else { Ok(()) } }
    fn byte(&mut self) -> TsnPR<u8> { self.need(1)?; let x = self.b[self.pos]; self.pos += 1; Ok(x) }
    fn u32(&mut self) -> TsnPR<u32> { self.need(4)?; let x = tsn_p_u32(self.b, self.pos); self.pos += 4; Ok(x) }
    fn f64(&mut self) -> TsnPR<f64> { self.need(8)?; let x = tsn_p_f64(self.b, self.pos); self.pos += 8; Ok(x) }
    /// A count of things of at least \`least\` bytes each: never more than the bytes left justify.
    fn count(&mut self, least: u64) -> TsnPR<usize> {
        let k = self.u32()? as u64;
        if k * least > (self.end - self.pos) as u64 { return Err(TSN_P_DAMAGED); }
        Ok(k as usize)
    }
    fn text(&mut self) -> TsnPR<Vec<u16>> {
        let k = self.count(2)?;
        let v = (0..k).map(|i| tsn_p_u16(self.b, self.pos + 2 * i)).collect();
        self.pos += 2 * k;
        Ok(v)
    }
}

fn tsn_p_push(a: &mut Vec<TsnPN>, n: TsnPN) -> usize { a.push(n); a.len() - 1 }

/// recordNode: the field names are distinct.
fn tsn_p_record(a: &mut Vec<TsnPN>, names: Vec<Vec<u16>>, types: Vec<usize>) -> TsnPR<usize> {
    if !tsn_p_all_distinct(&names, |x, y| x == y, |x| TsnPKey::S(&x[..])) { return Err(TSN_P_DAMAGED); }
    Ok(tsn_p_push(a, TsnPN::Rec(names, types)))
}

/// oneOfNode.
fn tsn_p_one_of(prim: u8, vs: &[TsnPLit]) -> TsnPR<()> {
    if vs.is_empty() { return Err(TSN_P_DAMAGED); }
    for v in vs {
        if let TsnPLit::F(x) = v { if *x != *x || (*x == 0.0 && x.is_sign_negative()) { return Err(TSN_P_DAMAGED); } }
    }
    if !tsn_p_all_distinct(vs, |x, y| x.same(y), tsn_p_lit_key) { return Err(TSN_P_DAMAGED); }
    Ok(())
}

/// enumNode.
fn tsn_p_enum(names: &[Vec<u16>], values: &[f64]) -> TsnPR<()> {
    if names.is_empty() { return Err(TSN_P_DAMAGED); }
    if values.iter().any(|x| *x == 0.0 && x.is_sign_negative()) { return Err(TSN_P_DAMAGED); }
    if !tsn_p_all_distinct(names, |x, y| x == y, |x| TsnPKey::S(&x[..])) { return Err(TSN_P_DAMAGED); }
    Ok(())
}

/// unionNode: each variant has the tag field with one literal or one enum member, all of one kind, distinct.
fn tsn_p_union(a: &mut Vec<TsnPN>, tag: Vec<u16>, vars: Vec<usize>) -> TsnPR<usize> {
    if vars.is_empty() { return Err(TSN_P_DAMAGED); }
    let mut tags: Vec<TsnPLit> = Vec::new();
    let mut names: Option<Vec<Vec<u16>>> = None;
    let mut data = Vec::new();
    let mut prim = 0u8;
    for (v, &r) in vars.iter().enumerate() {
        let (rn, rt) = match &a[r] { TsnPN::Rec(n, t) => (n.clone(), t.clone()), _ => return Err(TSN_P_DAMAGED) };
        let at = rn.iter().position(|x| *x == tag);
        let tt = match at { Some(i) => rt[i], None => return Err(TSN_P_DAMAGED) };
        let (value, member, tp) = match &a[tt] {
            TsnPN::OneOf(p, vs) if vs.len() == 1 => (vs[0].clone(), None, *p),
            TsnPN::Enum(ns, xs) if ns.len() == 1 => (TsnPLit::F(xs[0]), Some(ns[0].clone()), TSN_T_F64),
            _ => return Err(TSN_P_DAMAGED),
        };
        if v > 0 && (tp != prim || member.is_some() != names.is_some()) { return Err(TSN_P_DAMAGED); }
        prim = tp;
        if let Some(m) = member { names.get_or_insert_with(Vec::new).push(m); }
        tags.push(value);
        let at = at.unwrap_or(0);
        let dn: Vec<Vec<u16>> = rn.iter().enumerate().filter(|(i, _)| *i != at).map(|(_, x)| x.clone()).collect();
        let dt: Vec<usize> = rt.iter().enumerate().filter(|(i, _)| *i != at).map(|(_, x)| *x).collect();
        data.push(tsn_p_push(a, TsnPN::Rec(dn, dt)));
    }
    if !tsn_p_all_distinct(&tags, |x, y| x.same(y), tsn_p_lit_key) { return Err(TSN_P_DAMAGED); }
    Ok(tsn_p_push(a, TsnPN::Union(Box::new(TsnPU { tag, prim, tags, names, vars, data }))))
}

/// unknownField: a union's tag or a table's key whose type this version does not know makes the whole type newer.
fn tsn_p_unknown_field(a: &[TsnPN], r: usize, name: &[u16]) -> TsnPR<()> {
    if let TsnPN::Rec(n, t) = &a[r] {
        if let Some(i) = n.iter().position(|x| x[..] == *name) { if let TsnPN::Unknown = a[t[i]] { return Err(TSN_P_NEWER); } }
    }
    Ok(())
}

/// typeIn: a type at level \`depth\`.
fn tsn_p_type_in(a: &mut Vec<TsnPN>, b: &mut TsnPB, depth: u32, top: bool) -> TsnPR<usize> {
    if depth > TSN_P_MAX_DEPTH { return Err(TSN_P_DAMAGED); }
    let t = b.byte()?;
    let d = depth + 1;
    let n = match t {
        1 => TsnPN::I32,
        2 => TsnPN::F64,
        3 => TsnPN::Bool,
        4 => TsnPN::Str,
        5 => TsnPN::Date,
        6 => {
            let prim = b.byte()?;
            if prim != TSN_T_STRING && prim != TSN_T_F64 && prim != TSN_T_BOOL { return Err(TSN_P_NEWER); }
            let k = b.count(1)?;
            let mut vs = Vec::with_capacity(k);
            for _ in 0..k {
                vs.push(match prim {
                    TSN_T_STRING => TsnPLit::S(b.text()?),
                    TSN_T_F64 => TsnPLit::F(b.f64()?),
                    _ => { let x = b.byte()?; if x > 1 { return Err(TSN_P_DAMAGED); } TsnPLit::B(x == 1) }
                });
            }
            tsn_p_one_of(prim, &vs)?;
            TsnPN::OneOf(prim, vs)
        }
        16 => {
            let k = b.count(12)?;
            let (mut names, mut values) = (Vec::with_capacity(k), Vec::with_capacity(k));
            for _ in 0..k { names.push(b.text()?); values.push(b.f64()?); }
            tsn_p_enum(&names, &values)?;
            TsnPN::Enum(names, values)
        }
        7 => {
            let absent = b.byte()?;
            if !(1..=3).contains(&absent) { return Err(TSN_P_DAMAGED); }
            let of = tsn_p_type_in(a, b, d, false)?;
            if let TsnPN::Opt(..) = a[of] { return Err(TSN_P_DAMAGED); }
            TsnPN::Opt(absent, of)
        }
        8 => return tsn_p_record_in(a, b, depth),
        9 => {
            let k = b.count(1)?;
            if k == 0 { return Err(TSN_P_DAMAGED); }
            let mut ts = Vec::with_capacity(k);
            for _ in 0..k { ts.push(tsn_p_type_in(a, b, d, false)?); }
            TsnPN::Tup(ts)
        }
        10 => TsnPN::Arr(tsn_p_type_in(a, b, d, false)?),
        11 => {
            let kind = b.byte()?;
            if !(1..=9).contains(&kind) { return Err(TSN_P_NEWER); }
            TsnPN::Typed(kind)
        }
        12 => {
            let k = tsn_p_type_in(a, b, d, false)?;
            let v = tsn_p_type_in(a, b, d, false)?;
            if !a[k].is_key() { return Err(TSN_P_DAMAGED); }
            TsnPN::Map(k, v)
        }
        13 => {
            let k = tsn_p_type_in(a, b, d, false)?;
            if !a[k].is_key() { return Err(TSN_P_DAMAGED); }
            TsnPN::Set(k)
        }
        14 => {
            let tag = b.text()?;
            let k = b.count(1)?;
            if k == 0 { return Err(TSN_P_DAMAGED); }
            let mut vars = Vec::with_capacity(k);
            for _ in 0..k {
                if b.byte()? != TSN_T_RECORD { return Err(TSN_P_DAMAGED); }
                vars.push(tsn_p_record_in(a, b, d)?);
            }
            for &v in &vars { tsn_p_unknown_field(a, v, &tag)?; }
            return tsn_p_union(a, tag, vars);
        }
        15 => {
            if !top { return Err(TSN_P_DAMAGED); }
            let key = b.text()?;
            if b.byte()? != TSN_T_RECORD { return Err(TSN_P_DAMAGED); }
            let row = tsn_p_record_in(a, b, d)?;
            tsn_p_unknown_field(a, row, &key)?;
            // tableNode: the key is an i32 or string field of the row.
            let at = match &a[row] { TsnPN::Rec(n, t) => n.iter().position(|x| *x == key).filter(|&i| matches!(a[t[i]], TsnPN::I32 | TsnPN::Str)), _ => None };
            match at { Some(i) => TsnPN::Table(key, row, i), None => return Err(TSN_P_DAMAGED) }
        }
        _ => return Err(TSN_P_NEWER),
    };
    Ok(tsn_p_push(a, n))
}

/// recordIn: a record's body (its tag byte already read) at level \`depth\`.
fn tsn_p_record_in(a: &mut Vec<TsnPN>, b: &mut TsnPB, depth: u32) -> TsnPR<usize> {
    if depth > TSN_P_MAX_DEPTH { return Err(TSN_P_DAMAGED); }
    tsn_p_fields_in(a, b, depth, false)
}

/// fieldsIn: the fields of a record, or of the store (\`top\`); a field whose type is newer is Unknown.
fn tsn_p_fields_in(a: &mut Vec<TsnPN>, b: &mut TsnPB, depth: u32, top: bool) -> TsnPR<usize> {
    let k = b.count(9)?;
    if k == 0 && !top { return Err(TSN_P_DAMAGED); }
    let (mut names, mut types) = (Vec::with_capacity(k), Vec::with_capacity(k));
    for _ in 0..k {
        let name = b.text()?;
        let len = b.count(1)?;
        if len == 0 { return Err(TSN_P_DAMAGED); }
        let end = b.pos + len;
        let outer = b.end;
        b.end = end;
        let t = match tsn_p_type_in(a, b, depth + 1, top) {
            Ok(t) => t,
            Err(TSN_P_NEWER) => { b.pos = end; tsn_p_push(a, TsnPN::Unknown) }
            Err(e) => return Err(e),
        };
        if b.pos != end { return Err(TSN_P_DAMAGED); }
        b.end = outer;
        names.push(name);
        types.push(t);
    }
    tsn_p_record(a, names, types)
}

fn tsn_p_zeros(b: &[u8], from: usize, to: usize, end: usize) -> TsnPR<()> {
    if to > end { return Err(TSN_P_DAMAGED); }
    if b[from..to].iter().any(|&x| x != 0) { return Err(TSN_P_DAMAGED); }
    Ok(())
}

/// What open() finds: the store's fields (a record node) and each one's block.
struct TsnPFile { rec: usize, starts: Vec<usize>, ends: Vec<usize>, flags: Vec<u32> }

/// open: the header, the checksum, the schema and the blocks of the store's fields.
fn tsn_p_open(a: &mut Vec<TsnPN>, b: &[u8]) -> TsnPR<TsnPFile> {
    let size = b.len();
    if size < 10 || &b[0..4] != b"XTRS" { return Err(TSN_P_DAMAGED); }
    let version = tsn_p_u16(b, 8);
    if version > 1 { return Err(TSN_P_NEWER); }
    if tsn_p_crc32c(&b[8..]) != tsn_p_u32(b, 4) { return Err(TSN_P_DAMAGED); }
    if version == 0 { return Err(TSN_P_DAMAGED); }
    if size < TSN_P_HEADER { return Err(TSN_P_DAMAGED); }
    if tsn_p_u32(b, 12) != 0 { return Err(TSN_P_NEWER); }
    if tsn_p_u32(b, 20) as usize != size { return Err(TSN_P_DAMAGED); }
    let header = tsn_p_u16(b, 10) as usize;
    if header < TSN_P_HEADER || header % 8 != 0 || header > size { return Err(TSN_P_DAMAGED); }
    let mut s = TsnPB { b, pos: header, end: size };
    let rec = tsn_p_fields_in(a, &mut s, 0, true)?;
    let k = match &a[rec] { TsnPN::Rec(n, _) => n.len(), _ => 0 };
    tsn_p_zeros(b, s.pos, tsn_p_pad8(s.pos), size)?;
    let mut p = tsn_p_pad8(s.pos);
    let (mut starts, mut ends, mut flags) = (Vec::with_capacity(k), Vec::with_capacity(k), Vec::with_capacity(k));
    for _ in 0..k {
        if size - p < 8 { return Err(TSN_P_DAMAGED); }
        let len = tsn_p_u32(b, p) as usize;
        if len % 8 != 0 || len > size - p - 8 { return Err(TSN_P_DAMAGED); }
        flags.push(tsn_p_u32(b, p + 4));
        starts.push(p + 8);
        ends.push(p + 8 + len);
        p += 8 + len;
    }
    if p != size { return Err(TSN_P_DAMAGED); }
    Ok(TsnPFile { rec, starts, ends, flags })
}

/// The app's nodes: its schema (the bytes it writes after the header), read as a file's. The record of its fields.
fn tsn_p_app(a: &mut Vec<TsnPN>, schema: &[u8]) -> usize {
    let mut s = TsnPB { b: schema, pos: 0, end: schema.len() };
    match tsn_p_fields_in(a, &mut s, 0, true) { Ok(r) => r, Err(_) => tsn_p_bad() }
}

// ---- Reading the values ----

/// The columns of one field block (Reader in format.cjs). Invariant: pos <= end <= b.len().
struct TsnPRd<'a> { b: &'a [u8], pos: usize, end: usize, off: usize, size: usize, enc: u8 }

impl<'a> TsnPRd<'a> {
    /// The next column's header and padding; \`text\`: a text column (encoding 1 or 2), otherwise encoding 0.
    fn column(&mut self, text: bool) -> TsnPR<()> {
        let (p, b) = (self.pos, self.b);
        if self.end - p < 8 { return Err(TSN_P_DAMAGED); }
        let size = tsn_p_u32(b, p) as usize;
        if b[p + 5] | b[p + 6] | b[p + 7] != 0 { return Err(TSN_P_DAMAGED); }
        if size > self.end - p - 8 { return Err(TSN_P_DAMAGED); }
        self.off = p + 8;
        self.size = size;
        self.enc = b[p + 4];
        self.pos = tsn_p_pad8(p + 8 + size);
        tsn_p_zeros(b, p + 8 + size, self.pos, self.end)?;
        let unknown = if text { self.enc != 1 && self.enc != 2 } else { self.enc != 0 };
        if unknown { return Err(TSN_P_NEWER); }
        Ok(())
    }
    /// A column of \`m\` values of \`width\` bytes each: where they start.
    fn fixed(&mut self, m: usize, width: usize) -> TsnPR<usize> {
        self.column(false)?;
        if self.size as u64 != m as u64 * width as u64 { return Err(TSN_P_DAMAGED); }
        Ok(self.off)
    }
    /// A bitmap of \`m\` bits, its unused bits zero.
    fn bitmap(&mut self, m: usize) -> TsnPR<usize> {
        self.column(false)?;
        let len = tsn_p_bitmap_len(m);
        if self.size != len { return Err(TSN_P_DAMAGED); }
        if m % 8 != 0 && self.b[self.off + len - 1] >> (m % 8) != 0 { return Err(TSN_P_DAMAGED); }
        Ok(self.off)
    }
    fn bit(&self, at: usize, i: usize) -> bool { self.b[at + (i >> 3)] & (1 << (i & 7)) != 0 }
    fn ends(&mut self, m: usize) -> TsnPR<Vec<u32>> {
        let off = self.fixed(m, 4)?;
        let e: Vec<u32> = tsn_p_u32s(self.b, off, m).collect();
        if e.windows(2).any(|w| w[1] < w[0]) { return Err(TSN_P_DAMAGED); }
        Ok(e)
    }
    /// A text column of \`m\` strings (textColumn and the twin's strings helper).
    fn strings(&mut self, m: usize) -> TsnPR<Vec<TsnStr>> {
        self.column(true)?;
        let w = self.enc as usize;
        if (self.size as u64) < 4 * m as u64 || (self.size - 4 * m) % w != 0 { return Err(TSN_P_DAMAGED); }
        let (off, units) = (self.off, (self.size - 4 * m) / w);
        // Every end checked before the first string is made.
        let mut last = 0u32;
        for x in tsn_p_u32s(self.b, off, m) {
            if x < last { return Err(TSN_P_DAMAGED); }
            last = x;
        }
        if last as usize != units { return Err(TSN_P_DAMAGED); }
        let b = self.b;
        let units = &b[off + 4 * m..off + self.size];
        let mut from = 0usize;
        let mut out = Vec::with_capacity(m);
        for to in tsn_p_u32s(b, off, m) {
            let to = to as usize;
            let v: Vec<u16> = if w == 1 { units[from..to].iter().map(|&x| x as u16).collect() } else { units[2 * from..2 * to].chunks_exact(2).map(|q| u16::from_le_bytes([q[0], q[1]])).collect() };
            out.push(TsnStr::from_vec(v));
            from = to;
        }
        Ok(out)
    }
    /// fieldBlock: where the block of the record field at the reader's position ends.
    fn field_block(&self) -> TsnPR<usize> {
        let p = self.pos;
        if self.end - p < 8 { return Err(TSN_P_DAMAGED); }
        let len = tsn_p_u32(self.b, p) as usize;
        if len % 8 != 0 || len > self.end - p - 8 { return Err(TSN_P_DAMAGED); }
        Ok(p + 8 + len)
    }
}

fn tsn_p_rec(a: &[TsnPN], r: usize) -> (&[Vec<u16>], &[usize]) {
    match &a[r] { TsnPN::Rec(n, t) => (n, t), _ => tsn_p_bad() }
}
fn tsn_p_uni(a: &[TsnPN], u: usize) -> &TsnPU {
    match &a[u] { TsnPN::Union(x) => x, _ => tsn_p_bad() }
}

/// variantOf: the app's variant for the file's variant \`v\` (by enum member name when both tag by enum, else by value).
fn tsn_p_variant_of(a: &[TsnPN], f: usize, ap: usize, v: usize) -> Option<usize> {
    if f == ap { return Some(v); }
    let (fu, au) = (tsn_p_uni(a, f), tsn_p_uni(a, ap));
    if let (Some(fnames), Some(anames)) = (&fu.names, &au.names) { return anames.iter().position(|x| *x == fnames[v]); }
    au.tags.iter().position(|x| x.same(&fu.tags[v]))
}

/// Whether the keys \`from..to\` of a column are distinct under SameValueZero (Map.prototype.set).
fn tsn_p_distinct(c: &TsnPCol, from: usize, to: usize) -> bool {
    if to - from < 2 { return true; }
    type Set<T> = TsnPSet<T>;
    match c {
        // Numbers sorted, not hashed: no seed to choose keys against, and faster than SipHash for a table's keys.
        TsnPCol::I32(v) => { let mut k = v[from..to].to_vec(); k.sort_unstable(); k.windows(2).all(|w| w[0] != w[1]) }
        TsnPCol::F64(v) => { let mut k: Vec<u64> = v[from..to].iter().map(|&x| tsn_p_fkey(x)).collect(); k.sort_unstable(); k.windows(2).all(|w| w[0] != w[1]) }
        TsnPCol::Bool(v) => to - from < 3 && v[from] != v[from + 1],
        TsnPCol::Str(v) => { let mut s: Set<TsnPKey> = Set::with_capacity_and_hasher(to - from, Default::default()); v[from..to].iter().all(|x| s.insert(TsnPKey::S(&x[..]))) }
        _ => tsn_p_bad(),
    }
}

fn tsn_p_col_len(c: &TsnPCol) -> usize {
    match c { TsnPCol::I32(v) => v.len(), TsnPCol::F64(v) => v.len(), TsnPCol::Bool(v) => v.len(), TsnPCol::Str(v) => v.len(), _ => 0 }
}

/// readChoices: \`m\` values of the file's literal type or enum \`f\`, as the app's \`ap\`; every value is checked against
/// the file's type (damaged) before any is converted (incompatible).
fn tsn_p_choices(r: &mut TsnPRd, a: &[TsnPN], f: usize, ap: usize, m: usize) -> TsnPR<TsnPCol> {
    let fp = a[f].prim();
    let col = match fp {
        TSN_T_STRING => TsnPCol::Str(r.strings(m)?),
        TSN_T_BOOL => { let off = r.bitmap(m)?; TsnPCol::Bool((0..m).map(|i| r.bit(off, i)).collect()) }
        _ => { let off = r.fixed(m, 8)?; TsnPCol::F64(tsn_p_f64s(r.b, off, m).map(|x| if x == 0.0 { 0.0 } else { x }).collect()) }
    };
    if let TsnPN::OneOf(_, set) = &a[f] {
        let set = TsnPLits::new(set);
        for i in 0..m { if !set.has(&col, i) { return Err(TSN_P_DAMAGED); } }
    }
    if fp != TSN_T_F64 {
        let set = match &a[ap] { TsnPN::OneOf(_, s) => TsnPLits::new(s), _ => tsn_p_bad() };
        for i in 0..m { if !set.has(&col, i) { return Err(TSN_P_INCOMPATIBLE); } }
        return Ok(col);
    }
    let mut v = match col { TsnPCol::F64(v) => v, _ => tsn_p_bad() };
    match (&a[f], &a[ap]) {
        (TsnPN::Enum(fnames, fvalues), TsnPN::Enum(anames, avalues)) if f != ap => {
            // enumPlan: each value of the file's enum, by member name; a number that was not a member is kept, unless the
            // app now has a member with that value.
            // One pass over the file's members, hashed: (the app's value, two members disagree).
            type Map<K, V> = TsnPMap<K, V>;
            // Every key a TsnPKey: one instantiation of the hashed set and map in the binary.
            let by_name: Map<TsnPKey, f64> = anames.iter().zip(avalues.iter()).map(|(n, &x)| (TsnPKey::S(&n[..]), x)).collect();
            let app_values: TsnPSet<TsnPKey> = avalues.iter().map(|&x| TsnPKey::N(tsn_p_fkey(x))).collect();
            let mut plan: Map<TsnPKey, (Option<f64>, bool)> = Map::default();
            for (i, nm) in fnames.iter().enumerate() {
                let e = plan.entry(TsnPKey::N(tsn_p_fkey(fvalues[i]))).or_insert((None, false));
                let x = match by_name.get(&TsnPKey::S(&nm[..])) { Some(&x) => x, None => continue };
                if let Some(t) = e.0 { if tsn_p_fkey(t) != tsn_p_fkey(x) { e.1 = true; } }
                e.0 = Some(x);
            }
            for x in v.iter_mut() {
                match plan.get(&TsnPKey::N(tsn_p_fkey(*x))) {
                    None => { if app_values.contains(&TsnPKey::N(tsn_p_fkey(*x))) { return Err(TSN_P_INCOMPATIBLE); } }
                    Some((_, true)) | Some((None, false)) => return Err(TSN_P_INCOMPATIBLE),
                    Some((Some(to), false)) => *x = *to,
                }
            }
        }
        (_, TsnPN::OneOf(_, set)) => {
            let set = TsnPLits::new(set);
            let c = TsnPCol::F64(v);
            for i in 0..m { if !set.has(&c, i) { return Err(TSN_P_INCOMPATIBLE); } }
            v = match c { TsnPCol::F64(v) => v, _ => tsn_p_bad() };
        }
        _ => {}
    }
    Ok(TsnPCol::F64(v))
}

/// read: \`m\` values of the file's type \`f\` as the app's \`ap\` (the same node for the old data). The types were checked
/// before (compat); this checks the values.
fn tsn_p_read(r: &mut TsnPRd, a: &[TsnPN], f: usize, ap: usize, m: usize) -> TsnPR<TsnPCol> {
    if let (TsnPN::Opt(_, of), false) = (&a[ap], matches!(a[f], TsnPN::Opt(..))) {
        // T as an optional: all present.
        let inner = tsn_p_read(r, a, f, *of, m)?;
        return Ok(TsnPCol::Opt(vec![0; m], Box::new(inner)));
    }
    Ok(match &a[f] {
        TsnPN::I32 => {
            let off = r.fixed(m, 4)?;
            let v = tsn_p_u32s(r.b, off, m).map(|x| x as i32);
            if let TsnPN::F64 = a[ap] { TsnPCol::F64(v.map(|x| x as f64).collect()) } else { TsnPCol::I32(v.collect()) }
        }
        TsnPN::F64 => { let off = r.fixed(m, 8)?; TsnPCol::F64(tsn_p_f64s(r.b, off, m).collect()) }
        TsnPN::Bool => { let off = r.bitmap(m)?; TsnPCol::Bool((0..m).map(|i| r.bit(off, i)).collect()) }
        TsnPN::Str => TsnPCol::Str(r.strings(m)?),
        TsnPN::Date => {
            let off = r.fixed(m, 8)?;
            let mut v = Vec::with_capacity(m);
            for x in tsn_p_f64s(r.b, off, m) {
                if x == x && (x.floor() != x || x < -8.64e15 || x > 8.64e15 || (x == 0.0 && x.is_sign_negative())) { return Err(TSN_P_DAMAGED); }
                v.push(x);
            }
            TsnPCol::F64(v)
        }
        TsnPN::OneOf(..) | TsnPN::Enum(..) => tsn_p_choices(r, a, f, ap, m)?,
        TsnPN::Opt(absent, fof) => {
            let at = r.bitmap(m)?;
            let nulls = if *absent == 3 { Some(r.bitmap(m)?) } else { None };
            let mut k = 0usize;
            for i in 0..tsn_p_bitmap_len(m) {
                let x = r.b[at + i];
                if let Some(n) = nulls { if x & r.b[n + i] != 0 { return Err(TSN_P_DAMAGED); } }
                k += x.count_ones() as usize;
            }
            let aof = match &a[ap] { TsnPN::Opt(_, x) => *x, _ => tsn_p_bad() };
            let inner = tsn_p_read(r, a, *fof, aof, k)?;
            let none = if *absent == 2 { 2 } else { 1 };
            let st = (0..m).map(|i| if r.bit(at, i) { 0 } else if nulls.is_some_and(|n| r.bit(n, i)) { 2 } else { none }).collect();
            TsnPCol::Opt(st, Box::new(inner))
        }
        TsnPN::Rec(..) => tsn_p_read_record(r, a, f, ap, m)?,
        TsnPN::Tup(fts) => {
            let ats = match &a[ap] { TsnPN::Tup(x) => x, _ => tsn_p_bad() };
            let mut cols = Vec::with_capacity(fts.len());
            for j in 0..fts.len() { cols.push(tsn_p_read(r, a, fts[j], ats[j], m)?); }
            TsnPCol::Tup(cols)
        }
        TsnPN::Arr(fof) => {
            let e = r.ends(m)?;
            let total = e.last().copied().unwrap_or(0) as usize;
            let aof = match &a[ap] { TsnPN::Arr(x) => *x, _ => tsn_p_bad() };
            let inner = tsn_p_read(r, a, *fof, aof, total)?;
            TsnPCol::List(e, Box::new(inner))
        }
        TsnPN::Typed(kind) => {
            let e = r.ends(m)?;
            let total = e.last().copied().unwrap_or(0) as usize;
            let w = [0usize, 1, 1, 1, 2, 2, 4, 4, 4, 8][*kind as usize];
            let off = r.fixed(total, w)?;
            TsnPCol::Typed(e, r.b[off..off + total * w].to_vec())
        }
        TsnPN::Map(..) | TsnPN::Set(..) => {
            let e = r.ends(m)?;
            let n = e.last().copied().unwrap_or(0) as usize;
            let (kf, ka, vv) = match (&a[f], &a[ap]) {
                (TsnPN::Map(k, v), TsnPN::Map(ka, va)) => (*k, *ka, Some((*v, *va))),
                (TsnPN::Set(k), TsnPN::Set(ka)) => (*k, *ka, None),
                _ => tsn_p_bad(),
            };
            // Enum keys read by member name can merge: they are also read with the file's type, to tell a key repeated
            // in the file (damaged) from keys merged in the app (incompatible).
            let own = if matches!(a[kf], TsnPN::Enum(..)) && matches!(a[ka], TsnPN::Enum(..)) && kf != ka {
                let start = r.pos;
                let o = tsn_p_read(r, a, kf, kf, n)?;
                r.pos = start;
                Some(o)
            } else { None };
            let keys = tsn_p_read(r, a, kf, ka, n)?;
            let values = match vv { Some((fv, av)) => Some(tsn_p_read(r, a, fv, av, n)?), None => None };
            if let Some(o) = &own {
                let mut from = 0usize;
                for &to in &e { if !tsn_p_distinct(o, from, to as usize) { return Err(TSN_P_DAMAGED); } from = to as usize; }
            }
            let mut from = 0usize;
            for &to in &e {
                if !tsn_p_distinct(&keys, from, to as usize) { return Err(if own.is_some() { TSN_P_INCOMPATIBLE } else { TSN_P_DAMAGED }); }
                from = to as usize;
            }
            match values { Some(v) => TsnPCol::Map(e, Box::new(keys), Box::new(v)), None => TsnPCol::Set(e, Box::new(keys)) }
        }
        TsnPN::Union(fu) => {
            let k = fu.vars.len();
            let off = r.fixed(m, 4)?;
            let mut idx = Vec::with_capacity(m);
            let mut counts = vec![0usize; k];
            for x in tsn_p_u32s(r.b, off, m) {
                let x = x as usize;
                if x >= k { return Err(TSN_P_DAMAGED); }
                counts[x] += 1;
                idx.push(x);
            }
            let avars = tsn_p_uni(a, ap).vars.len();
            let mut recs: Vec<Option<TsnPCol>> = (0..avars).map(|_| None).collect();
            let mut to_app = vec![0u32; k];
            for w in 0..k {
                match tsn_p_variant_of(a, f, ap, w) {
                    None => {
                        if counts[w] > 0 { return Err(TSN_P_INCOMPATIBLE); }
                        let (names, _) = tsn_p_rec(a, fu.data[w]);
                        for _ in 0..names.len() { r.pos = r.field_block()?; }
                    }
                    Some(av) => {
                        to_app[w] = av as u32;
                        recs[av] = Some(tsn_p_read_record(r, a, fu.data[w], tsn_p_uni(a, ap).vars[av], counts[w])?);
                    }
                }
            }
            TsnPCol::Union(idx.into_iter().map(|x| to_app[x]).collect(), recs)
        }
        TsnPN::Table(_, frow, _) => {
            let e = r.ends(m)?;
            if m != 1 { return Err(TSN_P_DAMAGED); }
            let (arow, akey) = match &a[ap] { TsnPN::Table(_, row, key) => (*row, *key), _ => tsn_p_bad() };
            let n = e[0] as usize;
            let rows = tsn_p_read_record(r, a, *frow, arow, n)?;
            let keys = match &rows { TsnPCol::Rec(s) => s[akey].as_ref(), _ => None };
            match keys {
                Some(c) if tsn_p_col_len(c) == n => { if !tsn_p_distinct(c, 0, n) { return Err(TSN_P_DAMAGED); } }
                _ => tsn_p_bad(),
            }
            TsnPCol::Table(n, Box::new(rows))
        }
        TsnPN::Unknown => return Err(TSN_P_DAMAGED),
    })
}

/// readRecord: \`m\` records of the file's fields \`f\`, each in its block, read or skipped, as the app's record \`ap\`
/// (a union variant's tag stays None: the file has it in the schema, not in the data).
fn tsn_p_read_record(r: &mut TsnPRd, a: &[TsnPN], f: usize, ap: usize, m: usize) -> TsnPR<TsnPCol> {
    let (fnames, ftypes) = tsn_p_rec(a, f);
    let (anames, atypes) = tsn_p_rec(a, ap);
    let mut slots: Vec<Option<TsnPCol>> = (0..anames.len()).map(|_| None).collect();
    for j in 0..fnames.len() {
        let at = anames.iter().position(|x| *x == fnames[j]);
        let t = ftypes[j];
        let p = r.pos;
        let end = r.field_block()?;
        let at = match at {
            Some(i) if !matches!(a[t], TsnPN::Unknown) => i,
            _ => {
                // Every type gives each value at least a bit of its first column.
                if end - p - 8 < tsn_p_bitmap_len(m) { return Err(TSN_P_DAMAGED); }
                r.pos = end;
                continue;
            }
        };
        if tsn_p_u32(r.b, p + 4) != 0 { return Err(TSN_P_NEWER); }
        let outer = r.end;
        r.pos = p + 8;
        r.end = end;
        slots[at] = Some(tsn_p_read(r, a, t, atypes[at], m)?);
        if r.pos != end { return Err(TSN_P_DAMAGED); }
        r.end = outer;
    }
    Ok(TsnPCol::Rec(slots))
}

/// compat: why the file's type \`f\` cannot be read as the app's \`ap\` (newer, or incompatible), or nothing.
fn tsn_p_compat(a: &[TsnPN], f: usize, ap: usize) -> Option<u8> {
    if let TsnPN::Unknown = a[f] { return Some(TSN_P_NEWER); }
    let (fo, ao) = (matches!(a[f], TsnPN::Opt(..)), matches!(a[ap], TsnPN::Opt(..)));
    if fo || ao {
        let (fm, fi) = match &a[f] { TsnPN::Opt(x, i) => (*x, *i), _ => (0, f) };
        let (am, ai) = match &a[ap] { TsnPN::Opt(x, i) => (*x, *i), _ => (0, ap) };
        if fm & !am != 0 { return Some(TSN_P_INCOMPATIBLE); }
        return tsn_p_compat(a, fi, ai);
    }
    let (ft, at) = (a[f].t(), a[ap].t());
    if ft != at {
        if ft == 1 && at == 2 { return None; }
        let choice = |t: u8| t == 6 || t == 16;
        if choice(ft) && choice(at) && a[f].prim() == TSN_T_F64 && a[ap].prim() == TSN_T_F64 { return None; }
        return Some(TSN_P_INCOMPATIBLE);
    }
    match (&a[f], &a[ap]) {
        (TsnPN::OneOf(p, _), TsnPN::OneOf(q, _)) => if p == q { None } else { Some(TSN_P_INCOMPATIBLE) },
        (TsnPN::Rec(..), TsnPN::Rec(..)) => tsn_p_compat_record(a, f, ap, None),
        (TsnPN::Tup(x), TsnPN::Tup(y)) => {
            if x.len() != y.len() { return Some(TSN_P_INCOMPATIBLE); }
            x.iter().zip(y.iter()).find_map(|(&p, &q)| tsn_p_compat(a, p, q))
        }
        (TsnPN::Arr(x), TsnPN::Arr(y)) => tsn_p_compat(a, *x, *y),
        (TsnPN::Typed(x), TsnPN::Typed(y)) => if x == y { None } else { Some(TSN_P_INCOMPATIBLE) },
        (TsnPN::Map(k, v), TsnPN::Map(ka, va)) => tsn_p_compat(a, *k, *ka).or_else(|| tsn_p_compat(a, *v, *va)),
        (TsnPN::Set(k), TsnPN::Set(ka)) => tsn_p_compat(a, *k, *ka),
        (TsnPN::Union(fu), TsnPN::Union(au)) => {
            if fu.tag != au.tag || fu.prim != au.prim { return Some(TSN_P_INCOMPATIBLE); }
            for v in 0..fu.tags.len() {
                let av = match tsn_p_variant_of(a, f, ap, v) { Some(x) => x, None => continue };
                if let Some(why) = tsn_p_compat_record(a, fu.data[v], au.vars[av], Some(&fu.tag)) { return Some(why); }
            }
            None
        }
        (TsnPN::Table(fk, frow, _), TsnPN::Table(ak, arow, _)) => {
            if fk != ak { return Some(TSN_P_INCOMPATIBLE); }
            tsn_p_compat_record(a, *frow, *arow, None)
        }
        _ => None,
    }
}

/// compatRecord: by the app's fields; one missing in the file must be optional with undefined.
fn tsn_p_compat_record(a: &[TsnPN], f: usize, ap: usize, tag: Option<&[u16]>) -> Option<u8> {
    let (fnames, ftypes) = tsn_p_rec(a, f);
    let (anames, atypes) = tsn_p_rec(a, ap);
    for j in 0..anames.len() {
        if tag.is_some_and(|t| *t == anames[j][..]) { continue; }
        match fnames.iter().position(|x| *x == anames[j]) {
            None => { if !matches!(a[atypes[j]], TsnPN::Opt(x, _) if x & 1 != 0) { return Some(TSN_P_INCOMPATIBLE); } }
            Some(i) => { if let Some(why) = tsn_p_compat(a, ftypes[i], atypes[j]) { return Some(why); } }
        }
    }
    None
}

/// readField: a store field's value, as the app's type \`ap\` (its own type for the old data).
fn tsn_p_read_field(b: &[u8], a: &[TsnPN], file: &TsnPFile, i: usize, f: usize, ap: usize) -> TsnPR<TsnPCol> {
    if file.flags[i] != 0 { return Err(TSN_P_NEWER); }
    let mut r = TsnPRd { b, pos: file.starts[i], end: file.ends[i], off: 0, size: 0, enc: 0 };
    let v = tsn_p_read(&mut r, a, f, ap, 1)?;
    if r.pos != r.end { return Err(TSN_P_DAMAGED); }
    Ok(v)
}

/// decode: the fields of \`file\` that the app has, by the app's field (None: not in the file), or the cause. After an
/// incompatible type or value, the old data is read with the file's types: a problem there is the cause instead.
pub fn tsn_p_decode(schema: &[u8], b: &[u8]) -> TsnPR<Vec<Option<TsnPCol>>> {
    let mut a: Vec<TsnPN> = Vec::new();
    let app = tsn_p_app(&mut a, schema);
    let file = tsn_p_open(&mut a, b)?;
    let a = a;
    let (anames, atypes) = tsn_p_rec(&a, app);
    let (fnames, ftypes) = tsn_p_rec(&a, file.rec);
    let mut out: Vec<Option<TsnPCol>> = (0..anames.len()).map(|_| None).collect();
    let mut why = None;
    for j in 0..anames.len() {
        if let Some(i) = fnames.iter().position(|x| *x == anames[j]) {
            if let Some(c) = tsn_p_compat(&a, ftypes[i], atypes[j]) { why = Some(c); break; }
        }
    }
    if why.is_none() {
        for i in 0..fnames.len() {
            let j = match anames.iter().position(|x| *x == fnames[i]) { Some(j) => j, None => continue };
            match tsn_p_read_field(b, &a, &file, i, ftypes[i], atypes[j]) {
                Ok(v) => out[j] = Some(v),
                Err(c) => { why = Some(c); break; }
            }
        }
    }
    match why {
        None => Ok(out),
        Some(TSN_P_INCOMPATIBLE) => {
            for i in 0..fnames.len() {
                if let TsnPN::Unknown = a[ftypes[i]] { continue; }
                tsn_p_read_field(b, &a, &file, i, ftypes[i], ftypes[i])?;
            }
            Err(TSN_P_INCOMPATIBLE)
        }
        Some(c) => Err(c),
    }
}

// ---- Writing ----

/// The bytes being written; \`big\`: a column, a field or the file past 4 GiB (a RangeError in the twin).
struct TsnPW { out: Vec<u8>, big: bool }

impl TsnPW {
    fn open(&mut self) -> usize { let at = self.out.len(); self.out.extend_from_slice(&[0; 8]); at }
    fn close(&mut self, at: usize) {
        let size = self.out.len() - at - 8;
        if size > u32::MAX as usize { self.big = true; }
        self.out[at..at + 4].copy_from_slice(&(size as u32).to_le_bytes());
    }
    /// A column: its header (size, encoding, three zero bytes), what \`put\` writes, and zeros to a multiple of 8.
    fn column(&mut self, enc: u8, put: impl FnOnce(&mut Vec<u8>)) {
        let at = self.out.len();
        self.out.extend_from_slice(&[0, 0, 0, 0, enc, 0, 0, 0]);
        put(&mut self.out);
        let size = self.out.len() - at - 8;
        if size > u32::MAX as usize { self.big = true; }
        self.out[at..at + 4].copy_from_slice(&(size as u32).to_le_bytes());
        let end = tsn_p_pad8(self.out.len());
        self.out.resize(end, 0);
    }
    fn u32s(&mut self, v: &[u32]) { self.column(0, |o| for x in v { o.extend_from_slice(&x.to_le_bytes()) }); }
    /// An f64 column, NaN canonical; \`zero\`: -0 as +0 (keys, literals and enums).
    fn numbers(&mut self, v: &[f64], zero: bool) {
        self.column(0, |o| {
            o.reserve(8 * v.len());
            for &x in v {
                let x = if x != x { f64::from_bits(0x7ff8_0000_0000_0000) } else if zero && x == 0.0 { 0.0 } else { x };
                o.extend_from_slice(&x.to_le_bytes());
            }
        });
    }
    fn bits(&mut self, m: usize, test: impl Fn(usize) -> bool) {
        self.column(0, |o| {
            let at = o.len();
            o.resize(at + tsn_p_bitmap_len(m), 0);
            for i in 0..m { if test(i) { o[at + (i >> 3)] |= 1 << (i & 7); } }
        });
    }
    /// A text column: Latin-1 when every unit is below 256, UTF-16 otherwise.
    fn strings(&mut self, v: &[TsnStr]) {
        // In u64: the same string can be in a column many times (a TsnStr is shared), so the units of a column are not
        // bounded by memory, and on a 32-bit target their sum, or its bytes, can pass usize.
        let mut total = 0u64;
        let mut wide = false;
        for s in v { total += s.len() as u64; if !wide && s.iter().any(|&u| u > 255) { wide = true; } }
        if 4 * v.len() as u64 + if wide { 2 * total } else { total } > u32::MAX as u64 {
            // Larger than a column can be: the file is not written (None), so its bytes do not matter.
            self.big = true;
            return;
        }
        self.column(if wide { 2 } else { 1 }, |o| {
            o.reserve(4 * v.len() + if wide { 2 * total as usize } else { total as usize });
            let mut end = 0usize;
            for s in v { end += s.len(); o.extend_from_slice(&(end as u32).to_le_bytes()); }
            for s in v { if wide { for &u in s.iter() { o.extend_from_slice(&u.to_le_bytes()); } } else { o.extend(s.iter().map(|&u| u as u8)); } }
        });
    }
}

/// put: the columns of \`m\` values \`c\` of the app's type \`n\`; \`key\`: Map keys and Set elements (-0 as +0).
fn tsn_p_put(w: &mut TsnPW, a: &[TsnPN], n: usize, c: &TsnPCol, m: usize, key: bool) {
    match (&a[n], c) {
        (TsnPN::I32, TsnPCol::I32(v)) => w.column(0, |o| for x in v { o.extend_from_slice(&x.to_le_bytes()) }),
        (TsnPN::F64, TsnPCol::F64(v)) => w.numbers(v, key),
        (TsnPN::Date, TsnPCol::F64(v)) => w.numbers(v, true),
        (TsnPN::Enum(..), TsnPCol::F64(v)) | (TsnPN::OneOf(..), TsnPCol::F64(v)) => w.numbers(v, true),
        (TsnPN::Bool, TsnPCol::Bool(v)) | (TsnPN::OneOf(..), TsnPCol::Bool(v)) => w.bits(m, |i| v[i]),
        (TsnPN::Str, TsnPCol::Str(v)) | (TsnPN::OneOf(..), TsnPCol::Str(v)) => w.strings(v),
        (TsnPN::Opt(absent, of), TsnPCol::Opt(st, inner)) => {
            w.bits(m, |i| st[i] == 0);
            if *absent == 3 { w.bits(m, |i| st[i] == 2); }
            let k = st.iter().filter(|&&x| x == 0).count();
            tsn_p_put(w, a, *of, inner, k, key);
        }
        (TsnPN::Rec(..), TsnPCol::Rec(slots)) => tsn_p_put_fields(w, a, n, slots, m, None),
        (TsnPN::Tup(ts), TsnPCol::Tup(cols)) => { for (j, &t) in ts.iter().enumerate() { tsn_p_put(w, a, t, &cols[j], m, false); } }
        (TsnPN::Arr(of), TsnPCol::List(e, inner)) => {
            w.u32s(e);
            tsn_p_put(w, a, *of, inner, e.last().copied().unwrap_or(0) as usize, false);
        }
        (TsnPN::Typed(kind), TsnPCol::Typed(e, raw)) => {
            w.u32s(e);
            let kind = *kind;
            w.column(0, |o| {
                let at = o.len();
                o.extend_from_slice(raw);
                // Every NaN canonical, whatever its payload.
                if kind == 8 {
                    for q in o[at..].chunks_exact_mut(4) { let x = f32::from_le_bytes([q[0], q[1], q[2], q[3]]); if x != x { q.copy_from_slice(&0x7fc0_0000u32.to_le_bytes()); } }
                } else if kind == 9 {
                    for q in o[at..].chunks_exact_mut(8) { let x = f64::from_le_bytes([q[0], q[1], q[2], q[3], q[4], q[5], q[6], q[7]]); if x != x { q.copy_from_slice(&0x7ff8_0000_0000_0000u64.to_le_bytes()); } }
                }
            });
        }
        (TsnPN::Map(k, v), TsnPCol::Map(e, keys, values)) => {
            w.u32s(e);
            let total = e.last().copied().unwrap_or(0) as usize;
            tsn_p_put(w, a, *k, keys, total, true);
            tsn_p_put(w, a, *v, values, total, false);
        }
        (TsnPN::Set(k), TsnPCol::Set(e, keys)) => {
            w.u32s(e);
            tsn_p_put(w, a, *k, keys, e.last().copied().unwrap_or(0) as usize, true);
        }
        (TsnPN::Union(u), TsnPCol::Union(idx, recs)) => {
            w.u32s(idx);
            for (k, &var) in u.vars.iter().enumerate() {
                let count = idx.iter().filter(|&&x| x as usize == k).count();
                match &recs[k] {
                    Some(TsnPCol::Rec(slots)) => tsn_p_put_fields(w, a, var, slots, count, Some(&u.tag)),
                    _ => tsn_p_bad(),
                }
            }
        }
        (TsnPN::Table(_, row, _), TsnPCol::Table(rows, c)) => {
            w.u32s(&[*rows as u32]);
            tsn_p_put(w, a, *row, c, *rows, false);
        }
        _ => tsn_p_bad(),
    }
}

/// putFields: each field of a record in its block (a union variant's without its tag).
fn tsn_p_put_fields(w: &mut TsnPW, a: &[TsnPN], r: usize, slots: &[Option<TsnPCol>], m: usize, tag: Option<&[u16]>) {
    let (names, types) = tsn_p_rec(a, r);
    for j in 0..names.len() {
        if tag.is_some_and(|t| *t == names[j][..]) { continue; }
        let at = w.open();
        match &slots[j] { Some(c) => tsn_p_put(w, a, types[j], c, m, false), None => tsn_p_bad() }
        w.close(at);
    }
}

/// encode: the file of the store whose schema is \`schema\` (padded to 8) and whose fields' values are \`cols\`; None if
/// it would be larger than 4 GiB.
pub fn tsn_p_encode(schema: &[u8], cols: &[TsnPCol]) -> Option<Vec<u8>> {
    let mut a: Vec<TsnPN> = Vec::new();
    let app = tsn_p_app(&mut a, schema);
    let mut w = TsnPW { out: Vec::with_capacity(TSN_P_HEADER + schema.len() + 64), big: false };
    w.out.extend_from_slice(b"XTRS\\0\\0\\0\\0");
    w.out.extend_from_slice(&1u16.to_le_bytes());
    w.out.extend_from_slice(&(TSN_P_HEADER as u16).to_le_bytes());
    w.out.extend_from_slice(&[0; 12]);
    w.out.extend_from_slice(schema);
    let types = tsn_p_rec(&a, app).1.to_vec();
    for (i, &t) in types.iter().enumerate() {
        let at = w.open();
        tsn_p_put(&mut w, &a, t, &cols[i], 1, false);
        w.close(at);
    }
    let total = w.out.len();
    if w.big || total > u32::MAX as usize { return None; }
    w.out[20..24].copy_from_slice(&(total as u32).to_le_bytes());
    let crc = tsn_p_crc32c(&w.out[8..]);
    w.out[4..8].copy_from_slice(&crc.to_le_bytes());
    Some(w.out)
}

// ---- Saving through the files queue (cpp/xtr_files.h) ----

type TsnPSink = unsafe extern "C" fn(*mut ::std::ffi::c_void, *const u8, usize);
type TsnPProduce = unsafe extern "C" fn(*mut ::std::ffi::c_void, *mut ::std::ffi::c_void, TsnPSink) -> i32;
type TsnPRelease = unsafe extern "C" fn(*mut ::std::ffi::c_void);
pub type TsnPWrite = unsafe extern "C" fn(*const ::std::ffi::c_char, usize, *mut ::std::ffi::c_void, TsnPProduce, Option<TsnPRelease>) -> u64;

/// xtr_files_write, once the bridge gives it (the registry's set_files); None until then.
static TSN_P_FILES: ::std::sync::RwLock<Option<TsnPWrite>> = ::std::sync::RwLock::new(None);
pub fn tsn_persist_files(f: Option<TsnPWrite>) {
    match TSN_P_FILES.write() { Ok(mut g) => *g = f, Err(p) => *p.into_inner() = f }
}

/// A save on its way to the files worker: the schema and the columns taken on the JavaScript thread. It crosses to the
/// worker as a pointer, so the compiler would not check that it may: this does.
struct TsnPSave { schema: &'static [u8], cols: Vec<TsnPCol> }
const _: () = { const fn tsn_p_send<T: Send>() {} tsn_p_send::<TsnPSave>() };

unsafe extern "C" fn tsn_p_produce(ctx: *mut ::std::ffi::c_void, sink: *mut ::std::ffi::c_void, write: TsnPSink) -> i32 {
    let r = ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(|| {
        let s = &*(ctx as *const TsnPSave);
        match tsn_p_encode(s.schema, &s.cols) {
            Some(bytes) => { write(sink, bytes.as_ptr(), bytes.len()); 0 }
            // Larger than 4 GiB (XTR_FILE_TOO_LARGE, xtr_abi.h): the write fails and the previous file stays.
            None => 1,
        }
    }));
    r.unwrap_or(2)
}

unsafe extern "C" fn tsn_p_release(ctx: *mut ::std::ffi::c_void) {
    let _ = ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(|| drop(Box::from_raw(ctx as *mut TsnPSave))));
}

/// Queues the write of the file \`name\` with \`cols\`: its ticket, or 0 if the name is not ASCII or invalid, or the
/// process has no folder (or the bridge gave no files queue).
pub fn tsn_p_save(schema: &'static [u8], cols: Vec<TsnPCol>, name: &[u16]) -> u64 {
    let f = match TSN_P_FILES.read() { Ok(g) => *g, Err(p) => *p.into_inner() };
    let write = match f { Some(w) => w, None => return 0 };
    if name.iter().any(|&u| u == 0 || u > 127) { return 0; }
    let n: Vec<u8> = name.iter().map(|&u| u as u8).collect();
    let ctx = Box::into_raw(Box::new(TsnPSave { schema, cols })) as *mut ::std::ffi::c_void;
    // The queue releases ctx exactly once, whatever happens (also when it returns 0).
    unsafe { write(n.as_ptr() as *const ::std::ffi::c_char, n.len(), ctx, tsn_p_produce, Some(tsn_p_release)) }
}

/// A path in a writer's message (format.cjs \`path\`): the field and each step inside it.
pub enum TsnPPath<'a> { Root(&'static str), In(&'a TsnPPath<'a>, &'static str) }
impl<'a> TsnPPath<'a> {
    fn text(&self) -> String { match self { TsnPPath::Root(s) => s.to_string(), TsnPPath::In(p, s) => p.text() + s } }
}
/// \`[xtr] persist: <path> must be <expected>\` (format.cjs wrong), a TypeError.
#[cold]
#[inline(never)]
pub fn tsn_p_wrong(p: &TsnPPath, expected: &[u16]) -> TsnErr {
    let mut m: Vec<u16> = "[xtr] persist: ".encode_utf16().collect();
    m.extend(p.text().encode_utf16());
    m.extend(" must be ".encode_utf16());
    m.extend_from_slice(expected);
    TsnErr::with(TsnErrKind::TypeError, TsnStr::from_vec(m))
}

/// The present values of an optional column, in order.
#[inline]
pub fn tsn_p_opt_states(st: &[u8]) -> usize { st.iter().filter(|&&x| x == 0).count() }
`;

/** The entry point the registry calls (ffi.rs), when a program has stores with native save and load. */
export const PERSIST_FFI = `/// The files queue of the bridge (cpp/xtr_abi.h, set_files): for the native save of stores.
unsafe extern "C" fn xtr_set_files(f: Option<XtrFilesWrite>) {
    crate::tsn_persist_files(f)
}`;

let USED = false;

/** A program has a store with native save and load: it gets PERSIST_RUNTIME. */
export function usePersist() {
  USED = true;
}

export function resetPersist() {
  USED = false;
}

/** The persist runtime, if the program has a store (otherwise its Rust is the same as without this file). */
export function pendingPersist(): string[] {
  return USED ? [PERSIST_RUNTIME] : [];
}
