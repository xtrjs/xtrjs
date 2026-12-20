// Dates: the Rust runtime for `Date`. It is a line-by-line translation of Hermes (lib/VM/JSLib/DateUtil.cpp,
// DateCache.cpp and Date.cpp from the React Native 0.88/0.89 release, hermes-v260318099), not of the specification:
// where Hermes departs from it or from V8 (Date.UTC with a single year, "2020-13-01", toString without a zone name, the
// local offset as standard offset + 1 h if tm_isdst…) Hermes is copied. Design and differences: docs/language.md#dates.
//
// Local time comes from the same source as Hermes, in the same process: the system libc's `localtime_r` (Apple's on
// iOS, bionic on Android), with the rule of the Hermes version the app runs, because it changed within the same
// release line:
// - up to hermes-v260318099.0.8 (React Native 0.88): offset = LocalTZA (gmtoff − 1 h if daylight saving time, at the
//   current instant) + 1 h if `tm_isdst` at the requested instant; years outside 1970–2038 use an equivalent year;
// - from hermes-v260318099.0.9 (React Native 0.89, "Cache total timezone offsets in DateCache"): the total offset that
//   localtime_r reports (tm_gmtoff), with its history (local mean time before 1883…).
// The bridge reads the Hermes version at install time (HermesInternal.getRuntimeProperties) and passes it with
// XtrRegistry.set_engine; without it (a C caller, the tests) the new rule is used. Hermes's offset cache
// (LocalTimeOffsetCache) is copied line by line for each rule: native code asks localtime_r for the same instants as
// Hermes, in the same order (tests/dates-cache.test.ts), and calls localtime_r as rarely as it does.

export const DATE_RUNTIME = `
// ---- Dates: Hermes's algorithm (docs/language.md#dates) ----

// A JS Date is an object: copying it shares the same one (setTime is seen through every reference) and === compares
// identity. The time value lives in an AtomicU64 (the f64's bits) so that the date is Send/Sync, like the other
// collections that cross to async function threads; reading and writing with Relaxed costs as much as a plain f64.
#[derive(Clone)]
pub struct TsnDate(::std::sync::Arc<::std::sync::atomic::AtomicU64>);
impl ::std::fmt::Debug for TsnDate {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result { write!(f, "Date({})", self.get()) }
}
impl PartialEq for TsnDate { fn eq(&self, o: &TsnDate) -> bool { self.same(o) } }
impl TsnDate {
    #[inline] pub fn new(t: f64) -> TsnDate { TsnDate(::std::sync::Arc::new(::std::sync::atomic::AtomicU64::new(t.to_bits()))) }
    #[inline] pub fn get(&self) -> f64 { f64::from_bits(self.0.load(::std::sync::atomic::Ordering::Relaxed)) }
    #[inline] pub fn set(&self, t: f64) -> f64 { self.0.store(t.to_bits(), ::std::sync::atomic::Ordering::Relaxed); t }
    #[inline] pub fn same(&self, o: &TsnDate) -> bool { ::std::sync::Arc::ptr_eq(&self.0, &o.0) }
    /// Object identity (for the bridge: the same date twice in a result is the same JS object).
    #[inline] pub fn id(&self) -> usize { ::std::sync::Arc::as_ptr(&self.0) as usize }
}

const TSN_MS_SEC: f64 = 1000.0;
const TSN_MS_MIN: f64 = 60000.0;
const TSN_MS_HOUR: f64 = 3600000.0;
const TSN_MS_DAY: f64 = 86400000.0;
const TSN_TIME_RANGE_MS: f64 = 8.64e15;
const TSN_MAX_EPOCH_MS: i64 = 2147483647000;

fn tsn_posfmod(x: f64, y: f64) -> f64 { let r = x % y; if r < 0.0 { r + y } else { r } }

/// Date.now() and new Date(): whole milliseconds from the system clock (C++ system_clock, the same as Hermes).
pub fn tsn_now() -> f64 {
    match ::std::time::SystemTime::now().duration_since(::std::time::UNIX_EPOCH) {
        Ok(d) => d.as_millis() as f64,
        Err(e) => -(e.duration().as_millis() as f64),
    }
}

pub fn tsn_day(t: f64) -> f64 { (t / TSN_MS_DAY).floor() }
pub fn tsn_time_within_day(t: f64) -> f64 { tsn_posfmod(t, TSN_MS_DAY) }
fn tsn_leap(y: f64) -> bool { if y % 4.0 != 0.0 { false } else if y % 100.0 != 0.0 { true } else { y % 400.0 == 0.0 } }
fn tsn_leap_i(y: i32) -> bool { if y % 4 != 0 { false } else if y % 100 != 0 { true } else { y % 400 == 0 } }
fn tsn_days_in_year(y: f64) -> f64 { if tsn_leap(y) { 366.0 } else { 365.0 } }
fn tsn_day_from_year(y: f64) -> f64 {
    365.0 * (y - 1970.0) + ((y - 1969.0) / 4.0).floor() - ((y - 1901.0) / 100.0).floor() + ((y - 1601.0) / 400.0).floor()
}
fn tsn_time_from_year(y: f64) -> f64 { TSN_MS_DAY * tsn_day_from_year(y) }
pub fn tsn_year_from_time(t: f64) -> f64 {
    if !t.is_finite() { return t; }
    let mut y = (t / (TSN_MS_DAY * 365.2425)).floor() + 1970.0;
    let mut yt = tsn_time_from_year(y);
    while yt > t { y -= 1.0; yt = tsn_time_from_year(y); }
    while yt + tsn_days_in_year(y) * TSN_MS_DAY <= t { y += 1.0; yt = tsn_time_from_year(y); }
    y
}
fn tsn_in_leap_year(t: f64) -> bool { tsn_days_in_year(tsn_year_from_time(t)) == 366.0 }
pub fn tsn_month_from_time(t: f64) -> f64 {
    let dwy = tsn_day(t) - tsn_day_from_year(tsn_year_from_time(t));
    const DIM: [i32; 11] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30];
    let mut cur = 0.0;
    for i in 0..11 {
        cur += (if i == 1 && tsn_in_leap_year(t) { DIM[i] + 1 } else { DIM[i] }) as f64;
        if dwy < cur { return i as f64; }
    }
    11.0
}
fn tsn_day_from_month(m: u32, leap: bool) -> f64 {
    const STD: [u16; 13] = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365];
    const LEAP: [u16; 13] = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335, 366];
    (if leap { LEAP[m as usize] } else { STD[m as usize] }) as f64
}
pub fn tsn_date_from_time(t: f64) -> f64 {
    let dwy = tsn_day(t) - tsn_day_from_year(tsn_year_from_time(t));
    let leap = tsn_in_leap_year(t);
    dwy - tsn_day_from_month(tsn_month_from_time(t) as u32, leap) + 1.0
}
pub fn tsn_week_day(t: f64) -> f64 { (tsn_posfmod(tsn_day(t) + 4.0, 7.0) as i32) as f64 }
pub fn tsn_hour_from_time(t: f64) -> f64 { tsn_posfmod((t / TSN_MS_HOUR).floor(), 24.0) }
pub fn tsn_min_from_time(t: f64) -> f64 { tsn_posfmod((t / TSN_MS_MIN).floor(), 60.0) }
pub fn tsn_sec_from_time(t: f64) -> f64 { tsn_posfmod((t / TSN_MS_SEC).floor(), 60.0) }
pub fn tsn_ms_from_time(t: f64) -> f64 { tsn_posfmod(t, TSN_MS_SEC) }
pub fn tsn_make_time(h: f64, m: f64, s: f64, ms: f64) -> f64 {
    if !h.is_finite() || !m.is_finite() || !s.is_finite() || !ms.is_finite() { return f64::NAN; }
    h.trunc() * TSN_MS_HOUR + m.trunc() * TSN_MS_MIN + s.trunc() * TSN_MS_SEC + ms.trunc()
}
pub fn tsn_make_day(year: f64, month: f64, date: f64) -> f64 {
    if !year.is_finite() || !month.is_finite() || !date.is_finite() { return f64::NAN; }
    let (y, m, dt) = (year.trunc(), month.trunc(), date.trunc());
    let ym = y + (m / 12.0).floor();
    let mn = tsn_posfmod(m, 12.0);
    let leap = tsn_leap(ym);
    let yd = (tsn_time_from_year(ym) / TSN_MS_DAY).floor();
    let md = tsn_day_from_month(mn as u32, leap);
    yd + md + dt - 1.0
}
pub fn tsn_make_date(day: f64, t: f64) -> f64 {
    if !day.is_finite() || !t.is_finite() { return f64::NAN; }
    let day_ms = day * TSN_MS_DAY;
    day_ms + t
}
pub fn tsn_time_clip(t: f64) -> f64 {
    if !t.is_finite() || t.abs() > 8.64e15 { return f64::NAN; }
    t.trunc() + 0.0
}

// ---- Local time: localtime_r, as in Hermes (DateUtil.cpp localTZA, DateCache.cpp computeDaylightSaving) ----

#[repr(C)]
struct TsnTm {
    tm_sec: ::std::os::raw::c_int, tm_min: ::std::os::raw::c_int, tm_hour: ::std::os::raw::c_int,
    tm_mday: ::std::os::raw::c_int, tm_mon: ::std::os::raw::c_int, tm_year: ::std::os::raw::c_int,
    tm_wday: ::std::os::raw::c_int, tm_yday: ::std::os::raw::c_int, tm_isdst: ::std::os::raw::c_int,
    tm_gmtoff: ::std::os::raw::c_long, tm_zone: *const ::std::os::raw::c_char,
}
extern "C" {
    fn localtime_r(t: *const ::std::os::raw::c_long, out: *mut TsnTm) -> *mut TsnTm;
    fn tzset();
}
fn tsn_localtime(t: ::std::os::raw::c_long) -> Option<TsnTm> {
    let mut tm: TsnTm = unsafe { ::std::mem::zeroed() };
    let r = unsafe { localtime_r(&t, &mut tm) };
    if r.is_null() { None } else { Some(tm) }
}
// LocalTZA: the current instant's offset without daylight saving time (gmtoff − 1 h if tm_isdst).
fn tsn_local_tza() -> f64 {
    let now = (tsn_now() / 1000.0).floor() as ::std::os::raw::c_long;
    match tsn_localtime(now) {
        None => 0.0,
        Some(tm) => tm.tm_gmtoff as f64 * TSN_MS_SEC - (if tm.tm_isdst != 0 { TSN_MS_HOUR } else { 0.0 }),
    }
}
// Hermes's equivalent year (1970–2037) for instants outside localtime's range (DateUtil.cpp equivalentTime).
fn tsn_floor_div_mod(x: i64, y: i64) -> (i64, i64) { let mut q = x / y; if (x ^ y) < 0 && q * y != x { q -= 1; } (q, x - y * q) }
fn tsn_equivalent_time(epoch_secs: i64) -> i32 {
    const D1: i32 = 365; const D4: i32 = D1 * 4 + 1; const D100: i32 = D4 * 25 - 1; const D400: i32 = D100 * 4 + 1;
    const BASE: i32 = -274000;
    const FROM_BASE: i32 = (-BASE / 400) * D400 + 4 * D400 + 3 * D100 + 17 * D4 + 2 * D1;
    const TABLE: [i32; 28] = [13149, 13514, 13879, 14245, 14610, 14975, 15340, 15706, 16071, 16436, 16801, 17167, 17532, 17897,
        18262, 18628, 18993, 19358, 19723, 20089, 20454, 20819, 21184, 21550, 21915, 22280, 22645, 23011];
    let (epoch_days, secs_of_day) = tsn_floor_div_mod(epoch_secs, 86400);
    let mut year = BASE;
    let mut year_days = -FROM_BASE;
    let mut doy = epoch_days as i32 + FROM_BASE;
    for (n, d) in [(400, D400), (100, D100), (4, D4), (1, D1)] {
        let c = doy / d;
        year += c * n;
        year_days += c * d;
        doy -= c * d;
    }
    let eq = if (1970..=2037).contains(&year) { year_days } else {
        let wk = tsn_floor_div_mod(year_days as i64 + 4, 7).1 as i32;
        let mut e = (if tsn_leap_i(year) { 2012 } else { 2006 }) + (wk * 12) % 28;
        e = 2006 + (e - 2006) % 28;
        TABLE[(e - 2006) as usize]
    };
    ((eq + doy) as f64 * 86400.0 + secs_of_day as f64) as i32
}

// Hermes's offset cache (LocalTimeOffsetCache, lib/VM/JSLib/DateCache.cpp), copied line by line in the two versions
// found in React Native 0.88/0.89: native code asks localtime_r for the same instants as Hermes, in the same order, for
// the same sequence of operations (tests/dates-cache.test.ts). Hermes has one per runtime and creates it with the
// runtime; here there is one per thread (async functions run on other threads), created with the thread's first local
// date. A cache gives the same results as asking localtime_r every time, except when the system time zone changes while
// the app is open (each cache notices on its next miss, as in Hermes) or with two clock changes less than 19 days
// (old rule) or 4 days (new rule) apart (docs/language.md#dates).
#[derive(Clone, Copy)]
struct TsnInterval { start: i64, end: i64, offset: i32, epoch: i32 }
impl TsnInterval {
    #[inline] fn empty(&self) -> bool { self.start > self.end }
    #[inline] fn includes(&self, t: i64) -> bool { self.start <= t && t <= self.end }
}
const TSN_CACHE_N: usize = 32;
fn tsn_lru_except(c: &mut [TsnInterval; TSN_CACHE_N], skip: Option<usize>, empty: TsnInterval) -> usize {
    let mut r: Option<usize> = None;
    for i in 0..TSN_CACHE_N {
        if Some(i) == skip { continue; }
        if r.map_or(true, |k| c[k].epoch > c[i].epoch) { r = Some(i); }
    }
    let r = r.unwrap();
    c[r] = empty;
    r
}
fn tsn_before_and_after(c: &[TsnInterval; TSN_CACHE_N], t: i64) -> (Option<usize>, Option<usize>) {
    let (mut before, mut after): (Option<usize>, Option<usize>) = (None, None);
    for i in 0..TSN_CACHE_N {
        if c[i].start <= t {
            if before.map_or(true, |k| c[k].start < c[i].start) { before = Some(i); }
        } else if t < c[i].end {
            if after.map_or(true, |k| c[k].end > c[i].end) { after = Some(i); }
        }
    }
    (before, after)
}

// ---- Old rule (up to hermes-v260318099.0.8): LocalTZA + 1 h with tm_isdst, daylight saving intervals ----
const TSN_V_DELTA: i64 = 19 * 86400 * 1000;
const TSN_V_EMPTY: TsnInterval = TsnInterval { start: TSN_MAX_EPOCH_MS, end: -TSN_MAX_EPOCH_MS, offset: 0, epoch: 0 };
struct TsnCacheOld { epoch: i32, candidate: usize, c: [TsnInterval; TSN_CACHE_N], ltza: i64, needsReset: bool }
impl TsnCacheOld {
    fn fresh() -> TsnCacheOld {
        let mut x = TsnCacheOld { epoch: 0, candidate: 0, c: [TSN_V_EMPTY; TSN_CACHE_N], ltza: 0, needsReset: false };
        x.reset();
        x
    }
    fn reset(&mut self) {
        unsafe { tzset() };
        self.ltza = tsn_local_tza() as i64;
        self.c = [TSN_V_EMPTY; TSN_CACHE_N];
        self.candidate = 0;
        self.epoch = 0;
        self.needsReset = false;
    }
    #[inline] fn climb(&mut self) -> i32 { self.epoch += 1; self.epoch }
    fn offset(&mut self, t: f64, utc: bool) -> f64 {
        if self.needsReset { self.reset(); }
        let ltza = self.ltza;
        if utc {
            if t < -TSN_TIME_RANGE_MS || t > TSN_TIME_RANGE_MS { return f64::NAN; }
            return (ltza + self.dst(t as i64) as i64) as f64;
        }
        let guess = t - ltza as f64 - TSN_MS_HOUR;
        if guess < -TSN_TIME_RANGE_MS || guess > TSN_TIME_RANGE_MS { return f64::NAN; }
        (ltza + self.dst(guess as i64) as i64) as f64
    }
    fn calculate(&mut self, utc_ms: i64) -> i32 {
        let t = (utc_ms as f64 / TSN_MS_SEC) as ::std::os::raw::c_long;
        let tm = match tsn_localtime(t) { None => return 0, Some(tm) => tm };
        let dst: i32 = if tm.tm_isdst != 0 { 3600000 } else { 0 };
        let ltza = (tm.tm_gmtoff as f64 * TSN_MS_SEC - dst as f64) as i32;
        if ltza as i64 != self.ltza { self.needsReset = true; }
        dst
    }
    fn extend(&mut self, e: &mut usize, t: i64, d: i32) {
        let x = self.c[*e];
        if x.offset == d && x.start - TSN_V_DELTA <= t && t <= x.end {
            self.c[*e].start = t;
        } else {
            if !x.empty() { *e = tsn_lru_except(&mut self.c, Some(self.candidate), TSN_V_EMPTY); }
            let ep = self.climb();
            self.c[*e] = TsnInterval { start: t, end: t, offset: d, epoch: ep };
        }
    }
    fn dst(&mut self, utc_ms: i64) -> i32 {
        if self.needsReset { self.reset(); }
        let mut u = utc_ms;
        if u < 0 || u > TSN_MAX_EPOCH_MS { u = (tsn_equivalent_time((u as f64 / TSN_MS_SEC) as i64) as f64 * TSN_MS_SEC) as i64; }
        if self.epoch >= i32::MAX - 10 { self.reset(); }
        if self.c[self.candidate].includes(u) {
            let ep = self.climb();
            self.c[self.candidate].epoch = ep;
            return self.c[self.candidate].offset;
        }
        let (a, d) = tsn_before_and_after(&self.c, u);
        let before = match a { Some(k) => k, None => tsn_lru_except(&mut self.c, d, TSN_V_EMPTY) };
        let mut after = match d { Some(k) => k, None => tsn_lru_except(&mut self.c, Some(before), TSN_V_EMPTY) };
        self.candidate = before;
        if self.c[before].empty() {
            let dst = self.calculate(u);
            let ep = self.climb();
            self.c[before] = TsnInterval { start: u, end: u, offset: dst, epoch: ep };
            return dst;
        }
        if self.c[before].includes(u) {
            let ep = self.climb();
            self.c[before].epoch = ep;
            return self.c[before].offset;
        }
        if u - TSN_V_DELTA > self.c[before].end {
            let dst = self.calculate(u);
            self.extend(&mut after, u, dst);
            self.candidate = after;
            return dst;
        }
        let ep = self.climb();
        self.c[before].epoch = ep;
        let end = self.c[before].end;
        let updated = if end < TSN_MAX_EPOCH_MS - TSN_V_DELTA { end + TSN_V_DELTA } else { TSN_MAX_EPOCH_MS };
        if updated <= self.c[after].start {
            let dst = self.calculate(updated);
            self.extend(&mut after, updated, dst);
        } else {
            let ep = self.climb();
            self.c[after].epoch = ep;
        }
        if self.c[before].offset == self.c[after].offset {
            self.c[before].end = self.c[after].end;
            self.c[after] = TSN_V_EMPTY;
            return self.c[before].offset;
        }
        for _ in 0..5 {
            let delta = (self.c[after].start - self.c[before].end) as i32;
            let mid = self.c[before].end + (delta / 2) as i64;
            let m = self.calculate(mid);
            if self.c[before].offset == m {
                self.c[before].end = mid;
                if u <= self.c[before].end { return m; }
            } else {
                self.c[after].start = mid;
                if u >= self.c[after].start { self.candidate = after; return m; }
            }
        }
        self.calculate(u)
    }
}

// ---- New rule (from hermes-v260318099.0.9, "Cache total timezone offsets in DateCache"): the total offset ----
// With a 64-bit time_t almost every instant goes to localtime_r as is; with a 32-bit one (Android armv7), outside
// 1901–2038, an equivalent year is used.
const TSN_BOUND_MS: f64 = 172800000.0;
const TSN_N_DELTA: i64 = 4 * 86400 * 1000;
const TSN_MAX_NATIVE: i64 = if ::std::mem::size_of::<::std::os::raw::c_long>() >= 8 { 8640000000000000 + 2 * 172800000 } else { TSN_MAX_EPOCH_MS };
const TSN_N_EMPTY: TsnInterval = TsnInterval { start: TSN_MAX_NATIVE + 1, end: -(TSN_MAX_NATIVE + 1), offset: 0, epoch: 0 };
struct TsnCacheNew { epoch: i32, candidate: usize, previous: usize, c: [TsnInterval; TSN_CACHE_N], ref_t: i64, ref_offset: i32, ref_dst: bool }
fn tsn_total(utc_ms: i64) -> (i32, bool) {
    let t = (utc_ms as f64 / TSN_MS_SEC).floor() as ::std::os::raw::c_long;
    match tsn_localtime(t) { None => (0, false), Some(tm) => ((tm.tm_gmtoff as f64 * TSN_MS_SEC) as i32, tm.tm_isdst > 0) }
}
impl TsnCacheNew {
    fn fresh() -> TsnCacheNew {
        let mut x = TsnCacheNew { epoch: 0, candidate: 0, previous: 0, c: [TSN_N_EMPTY; TSN_CACHE_N], ref_t: 0, ref_offset: 0, ref_dst: false };
        x.reset();
        x
    }
    fn reset(&mut self) {
        unsafe { tzset() };
        self.c = [TSN_N_EMPTY; TSN_CACHE_N];
        self.candidate = 0;
        self.previous = 0;
        self.epoch = 0;
        let now = (tsn_now() / 1000.0).floor() as i64;
        self.ref_t = (now * 1000).min(TSN_MAX_NATIVE);
        let (d, dst) = tsn_total(self.ref_t);
        self.ref_offset = d;
        self.ref_dst = dst;
    }
    #[inline] fn climb(&mut self) -> i32 { self.epoch += 1; self.epoch }
    fn offset(&mut self, t: f64, utc: bool) -> f64 {
        if !t.is_finite() { return f64::NAN; }
        if utc {
            if t < -TSN_TIME_RANGE_MS || t > TSN_TIME_RANGE_MS { return f64::NAN; }
            return self.total(t.floor() as i64, &mut true) as f64;
        }
        // Local time → UTC: the offset before and after a possible nearby change; skipped or repeated instants take the
        // earlier one, as UTC(t) requires. The three lookups share one time zone change check.
        if t < -TSN_TIME_RANGE_MS - TSN_BOUND_MS || t > TSN_TIME_RANGE_MS + TSN_BOUND_MS { return f64::NAN; }
        let mut check = true;
        let before = self.total((t - TSN_BOUND_MS).floor() as i64, &mut check);
        let after = self.total((t + TSN_BOUND_MS).floor() as i64, &mut check);
        let guess = t - before.max(after) as f64;
        if guess < -TSN_TIME_RANGE_MS - 2.0 * TSN_BOUND_MS || guess > TSN_TIME_RANGE_MS + 2.0 * TSN_BOUND_MS { return f64::NAN; }
        self.total(guess.floor() as i64, &mut check) as f64
    }
    fn extend(&mut self, e: &mut usize, t: i64, d: i32) {
        let x = self.c[*e];
        if x.offset == d && x.start - TSN_N_DELTA <= t && t <= x.end {
            self.c[*e].start = t;
        } else {
            if !x.empty() { *e = tsn_lru_except(&mut self.c, Some(self.candidate), TSN_N_EMPTY); }
            let ep = self.climb();
            self.c[*e] = TsnInterval { start: t, end: t, offset: d, epoch: ep };
        }
    }
    fn total(&mut self, utc_ms: i64, check: &mut bool) -> i32 {
        let mut u = utc_ms;
        if u < -TSN_MAX_NATIVE || u > TSN_MAX_NATIVE { u = (tsn_equivalent_time((u as f64 / TSN_MS_SEC).floor() as i64) as f64 * TSN_MS_SEC) as i64; }
        if self.epoch >= i32::MAX - 10 { self.reset(); }
        if self.c[self.candidate].includes(u) {
            let ep = self.climb();
            self.c[self.candidate].epoch = ep;
            return self.c[self.candidate].offset;
        }
        if self.c[self.previous].includes(u) {
            ::std::mem::swap(&mut self.candidate, &mut self.previous);
            let ep = self.climb();
            self.c[self.candidate].epoch = ep;
            return self.c[self.candidate].offset;
        }
        self.previous = self.candidate;
        let (mut a, mut d) = tsn_before_and_after(&self.c, u);
        if let Some(k) = a {
            if self.c[k].includes(u) {
                self.candidate = k;
                let ep = self.climb();
                self.c[k].epoch = ep;
                return self.c[k].offset;
            }
        }
        // A miss: before asking the system, did the time zone change? (a fixed instant and its daylight saving flag)
        if *check {
            *check = false;
            let (r, dst) = tsn_total(self.ref_t);
            if r != self.ref_offset || dst != self.ref_dst {
                self.reset();
                (a, d) = tsn_before_and_after(&self.c, u);
            }
        }
        let before = match a { Some(k) => k, None => tsn_lru_except(&mut self.c, d, TSN_N_EMPTY) };
        let mut after = match d { Some(k) => k, None => tsn_lru_except(&mut self.c, Some(before), TSN_N_EMPTY) };
        self.candidate = before;
        if self.c[before].empty() {
            let o = tsn_total(u).0;
            let ep = self.climb();
            self.c[before] = TsnInterval { start: u, end: u, offset: o, epoch: ep };
            return o;
        }
        if u - TSN_N_DELTA > self.c[before].end {
            let o = tsn_total(u).0;
            self.extend(&mut after, u, o);
            self.candidate = after;
            return o;
        }
        let ep = self.climb();
        self.c[before].epoch = ep;
        let end = self.c[before].end;
        let updated = if end < TSN_MAX_NATIVE - TSN_N_DELTA { end + TSN_N_DELTA } else { TSN_MAX_NATIVE };
        if updated <= self.c[after].start {
            let o = tsn_total(updated).0;
            // The system contradicts the cache at the same instant: the cache is stale (an unnoticed time zone change).
            if updated == self.c[after].start && o != self.c[after].offset {
                self.reset();
                return tsn_total(u).0;
            }
            self.extend(&mut after, updated, o);
        } else {
            let ep = self.climb();
            self.c[after].epoch = ep;
        }
        if self.c[before].offset == self.c[after].offset {
            self.c[before].end = self.c[after].end;
            self.c[after] = TSN_N_EMPTY;
            return self.c[before].offset;
        }
        for _ in 0..5 {
            let delta = (self.c[after].start - self.c[before].end) as i32;
            let mid = self.c[before].end + (delta / 2) as i64;
            let m = tsn_total(mid).0;
            if self.c[before].offset == m {
                self.c[before].end = mid;
                if u <= self.c[before].end { return m; }
            } else if self.c[after].offset == m {
                self.c[after].start = mid;
                if u >= self.c[after].start { self.candidate = after; return m; }
            } else {
                // A third offset in a window with at most one change: the cache is stale.
                self.reset();
                return tsn_total(u).0;
            }
        }
        tsn_total(u).0
    }
}

/// The local time rule: 1 the old one, 2 the new one; 0 unspecified (the new one). Set by the bridge (XtrRegistry.set_engine).
pub static TSN_LOCAL_TIME: ::std::sync::atomic::AtomicU8 = ::std::sync::atomic::AtomicU8::new(0);
/// The Hermes version ("260318099.0.5"): picks the local time rule. Anything else (empty, another engine) keeps the new one.
pub fn tsn_dates_engine(version: &str) {
    let n: Vec<u64> = version.split('.').map(|x| x.parse::<u64>().unwrap_or(u64::MAX)).collect();
    let old = n.len() == 3 && n.iter().all(|x| *x != u64::MAX) && (n[0] < 260318099 || (n[0] == 260318099 && n[1] == 0 && n[2] < 9));
    TSN_LOCAL_TIME.store(if old { 1 } else { 2 }, ::std::sync::atomic::Ordering::Relaxed);
}
thread_local! {
    static TSN_CACHE_OLD: ::std::cell::RefCell<Option<TsnCacheOld>> = const { ::std::cell::RefCell::new(None) };
    static TSN_CACHE_NEW: ::std::cell::RefCell<Option<TsnCacheNew>> = const { ::std::cell::RefCell::new(None) };
}
/// LocalTimeOffsetCache::getLocalTimeOffset: the offset of \`t\`, a UTC instant (utc) or a local time.
fn tsn_offset(t: f64, utc: bool) -> f64 {
    if TSN_LOCAL_TIME.load(::std::sync::atomic::Ordering::Relaxed) == 1 {
        TSN_CACHE_OLD.with(|c| c.borrow_mut().get_or_insert_with(TsnCacheOld::fresh).offset(t, utc))
    } else {
        TSN_CACHE_NEW.with(|c| c.borrow_mut().get_or_insert_with(TsnCacheNew::fresh).offset(t, utc))
    }
}
pub fn tsn_local_time(t: f64) -> f64 { if !t.is_finite() { f64::NAN } else { t + tsn_offset(t, true) } }
pub fn tsn_utc_time(t: f64) -> f64 { if !t.is_finite() { f64::NAN } else { t - tsn_offset(t, false) } }

// ---- Constructors and statics ----

/// The fields of new Date(y, m, …) and Date.UTC(y, m, …) (makeTimeFromArgs): missing ones are NaN (year and month), 1 (day) or 0.
pub fn tsn_date_args(a: &[f64]) -> f64 {
    let mut f = [f64::NAN, f64::NAN, 1.0, 0.0, 0.0, 0.0, 0.0];
    for (i, x) in a.iter().take(7).enumerate() { f[i] = *x; }
    let yi = f[0].trunc();
    let yr = if !f[0].is_nan() && 0.0 <= yi && yi <= 99.0 { 1900.0 + yi } else { f[0] };
    tsn_make_date(tsn_make_day(yr, f[1], f[2]), tsn_make_time(f[3], f[4], f[5], f[6]))
}
/// new Date(y, m, …), two or more arguments: local time.
pub fn tsn_date_local(a: &[f64]) -> f64 { tsn_time_clip(tsn_utc_time(tsn_date_args(a))) }
/// Date.UTC(…). With a single argument Hermes does not add 1900 to years 0–99 (V8 does): Date.UTC(50) is year 50.
pub fn tsn_date_utc(a: &[f64]) -> f64 {
    if a.len() == 1 { return tsn_time_clip(tsn_make_date(tsn_make_day(a[0], 0.0, 1.0), tsn_make_time(0.0, 0.0, 0.0, 0.0))); }
    tsn_time_clip(tsn_date_args(a))
}

// ---- Reading fields (datePrototypeGetterHelper) ----

/// 0 FullYear, 1 Month, 2 Date, 3 Day, 4 Hours, 5 Minutes, 6 Seconds, 7 Milliseconds, 8 TimezoneOffset.
#[inline]
pub fn tsn_date_get(d: &TsnDate, field: u8, utc: bool) -> f64 {
    let u = d.get();
    if u.is_nan() { return f64::NAN; }
    let t = if utc { u } else { tsn_local_time(u) };
    match field {
        0 => tsn_year_from_time(t), 1 => tsn_month_from_time(t), 2 => tsn_date_from_time(t), 3 => tsn_week_day(t),
        4 => tsn_hour_from_time(t), 5 => tsn_min_from_time(t), 6 => tsn_sec_from_time(t), 7 => tsn_ms_from_time(t),
        _ => (u - t) / TSN_MS_MIN,
    }
}

// ---- Writing (datePrototypeSet*_RJS): they return the new value, as in JS ----

fn tsn_date_end(d: &TsnDate, updated: f64, utc: bool) -> f64 { d.set(if utc { tsn_time_clip(updated) } else { tsn_time_clip(tsn_utc_time(updated)) }) }
fn tsn_date_base(d: &TsnDate, utc: bool) -> f64 { let t = d.get(); if utc { t } else { tsn_local_time(t) } }
pub fn tsn_date_set_time(d: &TsnDate, t: f64) -> f64 { d.set(tsn_time_clip(t)) }
pub fn tsn_date_set_ms(d: &TsnDate, utc: bool, ms: f64) -> f64 {
    let t = tsn_date_base(d, utc);
    tsn_date_end(d, tsn_make_date(tsn_day(t), tsn_make_time(tsn_hour_from_time(t), tsn_min_from_time(t), tsn_sec_from_time(t), ms)), utc)
}
pub fn tsn_date_set_sec(d: &TsnDate, utc: bool, s: f64, ms: Option<f64>) -> f64 {
    let t = tsn_date_base(d, utc);
    let ms = ms.unwrap_or_else(|| tsn_ms_from_time(t));
    tsn_date_end(d, tsn_make_date(tsn_day(t), tsn_make_time(tsn_hour_from_time(t), tsn_min_from_time(t), s, ms)), utc)
}
pub fn tsn_date_set_min(d: &TsnDate, utc: bool, m: f64, s: Option<f64>, ms: Option<f64>) -> f64 {
    let t = tsn_date_base(d, utc);
    let s = s.unwrap_or_else(|| tsn_sec_from_time(t));
    let ms = ms.unwrap_or_else(|| tsn_ms_from_time(t));
    tsn_date_end(d, tsn_make_date(tsn_day(t), tsn_make_time(tsn_hour_from_time(t), m, s, ms)), utc)
}
pub fn tsn_date_set_hours(d: &TsnDate, utc: bool, h: f64, m: Option<f64>, s: Option<f64>, ms: Option<f64>) -> f64 {
    let t = tsn_date_base(d, utc);
    let m = m.unwrap_or_else(|| tsn_min_from_time(t));
    let s = s.unwrap_or_else(|| tsn_sec_from_time(t));
    let ms = ms.unwrap_or_else(|| tsn_ms_from_time(t));
    tsn_date_end(d, tsn_make_date(tsn_day(t), tsn_make_time(h, m, s, ms)), utc)
}
pub fn tsn_date_set_date(d: &TsnDate, utc: bool, dt: f64) -> f64 {
    let t = tsn_date_base(d, utc);
    tsn_date_end(d, tsn_make_date(tsn_make_day(tsn_year_from_time(t), tsn_month_from_time(t), dt), tsn_time_within_day(t)), utc)
}
pub fn tsn_date_set_month(d: &TsnDate, utc: bool, m: f64, dt: Option<f64>) -> f64 {
    let t = tsn_date_base(d, utc);
    let dt = dt.unwrap_or_else(|| tsn_date_from_time(t));
    tsn_date_end(d, tsn_make_date(tsn_make_day(tsn_year_from_time(t), m, dt), tsn_time_within_day(t)), utc)
}
/// setFullYear on an invalid date starts from t = 0 (in local time unless UTC), as the specification requires.
pub fn tsn_date_set_full_year(d: &TsnDate, utc: bool, y: f64, m: Option<f64>, dt: Option<f64>) -> f64 {
    let mut t = tsn_date_base(d, utc);
    if t.is_nan() { t = 0.0; }
    let m = m.unwrap_or_else(|| tsn_month_from_time(t));
    let dt = dt.unwrap_or_else(|| tsn_date_from_time(t));
    tsn_date_end(d, tsn_make_date(tsn_make_day(y, m, dt), tsn_time_within_day(t)), utc)
}

// ---- Text (datePrototypeToStringHelper) ----

const TSN_DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TSN_MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// printf("%0.4d", y): at least four digits, with the sign in front.
fn tsn_year4(y: i32) -> String { if y < 0 { format!("-{:04}", -(y as i64)) } else { format!("{:04}", y) } }
fn tsn_date_txt(t: f64) -> String {
    format!("{} {} {:02} {}", TSN_DAYS[tsn_week_day(t) as usize], TSN_MONTHS[tsn_month_from_time(t) as usize], tsn_date_from_time(t) as i32, tsn_year4(tsn_year_from_time(t) as i32))
}
fn tsn_time_txt(t: f64) -> String {
    format!("{:02}:{:02}:{:02} GMT", tsn_hour_from_time(t) as i32, tsn_min_from_time(t) as i32, tsn_sec_from_time(t) as i32)
}
// Hermes does not add the zone name in parentheses (V8 does): "GMT+0100", not "GMT+0100 (CET)".
fn tsn_zone_txt(tza: f64) -> String {
    let a = tza.abs();
    format!("{}{:02}{:02}", if tza >= 0.0 { '+' } else { '-' }, tsn_hour_from_time(a) as i32, tsn_min_from_time(a) as i32)
}
/// 0 toString, 1 toDateString, 2 toTimeString, 3 toUTCString; an invalid date is "Invalid Date".
pub fn tsn_date_text(u: f64, typ: u8) -> TsnStr {
    if !u.is_finite() { return TsnStr::from_str("Invalid Date"); }
    let s = if typ == 3 {
        format!("{}, {:02} {} {} {}", TSN_DAYS[tsn_week_day(u) as usize], tsn_date_from_time(u) as i32, TSN_MONTHS[tsn_month_from_time(u) as usize], tsn_year4(tsn_year_from_time(u) as i32), tsn_time_txt(u))
    } else {
        let l = tsn_local_time(u);
        match typ {
            0 => format!("{} {}{}", tsn_date_txt(l), tsn_time_txt(l), tsn_zone_txt(l - u)),
            1 => tsn_date_txt(l),
            _ => format!("{}{}", tsn_time_txt(l), tsn_zone_txt(l - u)),
        }
    };
    TsnStr::from_str(&s)
}
/// toISOString: RangeError for an invalid date.
pub fn tsn_date_iso(t: f64) -> Result<TsnStr, TsnErr> {
    if !t.is_finite() { return Err(TsnErr::new(TsnErrKind::RangeError, "Date value out of bounds")); }
    let y = tsn_year_from_time(t) as i32;
    let date = if y < 0 || y > 9999 { format!("{:+07}", y) } else { format!("{:04}", y) };
    Ok(TsnStr::from_str(&format!("{}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", date, tsn_month_from_time(t) as i32 + 1, tsn_date_from_time(t) as i32,
        tsn_hour_from_time(t) as i32, tsn_min_from_time(t) as i32, tsn_sec_from_time(t) as i32, tsn_ms_from_time(t) as i32)))
}

// ---- Date.parse (DateUtil.cpp parseISODate and parseESDate, unit by unit) ----

fn tsn_is_digit(c: u16) -> bool { (48..=57).contains(&c) }
fn tsn_is_letter(c: u16) -> bool { let c = c | 0x20; (97..=122).contains(&c) }
// The libc's std::isspace in the "C" locale: space, \\t, \\n, \\v, \\f, \\r.
fn tsn_is_blank(c: u16) -> bool { c == 32 || (9..=13).contains(&c) }
// scanInt: the digits from *i up to end (or the first non-digit); fails with no digits or if it does not fit in an int32.
fn tsn_scan_int(s: &[u16], i: &mut usize, end: usize, x: &mut i32) -> bool {
    if *i == end { return false; }
    let ini = *i;
    while *i != end && *i < s.len() && tsn_is_digit(s[*i]) { *i += 1; }
    if *i == ini { return false; }
    let mut v: u64 = 0;
    for &c in &s[ini..*i] {
        v = match v.checked_mul(10).and_then(|v| v.checked_add((c - 48) as u64)) { Some(v) => v, None => return false };
    }
    if v > i32::MAX as u64 { return false; }
    *x = v as i32;
    true
}
fn tsn_parse_iso(s: &[u16]) -> f64 {
    let nan = f64::NAN;
    let end = s.len();
    let mut i = 0usize;
    let (mut y, mut m, mut d, mut h, mut min, mut sec, mut ms, mut tzh, mut tzm) = (0i32, 1i32, 1i32, 0i32, 0i32, 0i32, 0i32, 0i32, 0i32);
    let consume = |i: &mut usize, c: u8| -> bool { if *i != end && s[*i] == c as u16 { *i += 1; true } else { false } };
    let mut sign = 1.0;
    if consume(&mut i, b'+') { sign = 1.0; } else if consume(&mut i, b'-') { sign = -1.0; }
    if !tsn_scan_int(s, &mut i, end, &mut y) { return nan; }
    y = (y as f64 * sign) as i32;
    if consume(&mut i, b'-') {
        if !tsn_scan_int(s, &mut i, end, &mut m) { return nan; }
        if consume(&mut i, b'-') && !tsn_scan_int(s, &mut i, end, &mut d) { return nan; }
    }
    if consume(&mut i, b'T') || consume(&mut i, b' ') {
        if !tsn_scan_int(s, &mut i, end, &mut h) { return nan; }
        if !consume(&mut i, b':') { return nan; }
        if !tsn_scan_int(s, &mut i, end, &mut min) { return nan; }
        if consume(&mut i, b':') {
            if !tsn_scan_int(s, &mut i, end, &mut sec) { return nan; }
            if consume(&mut i, b'.') {
                if i == end || !tsn_is_digit(s[i]) { return nan; }
                let mut pos = 100;
                while i != end && tsn_is_digit(s[i]) { ms += pos * (s[i] - 48) as i32; pos /= 10; i += 1; }
            }
        }
        if i == end {
            // With a time and no zone: local time (a date alone, without a time, is UTC).
            let t = tsn_make_date(tsn_make_day(y as f64, (m - 1) as f64, d as f64), tsn_make_time(h as f64, min as f64, sec as f64, ms as f64));
            return tsn_utc_time(t);
        }
        if consume(&mut i, b'Z') {
            tzh = 0; tzm = 0;
        } else {
            if consume(&mut i, b'+') { sign = 1.0; } else if consume(&mut i, b'-') { sign = -1.0; } else { return nan; }
            if i + 2 > end { return nan; }
            let lim = i + 2;
            if !tsn_scan_int(s, &mut i, lim, &mut tzh) { return nan; }
            tzh = (tzh as f64 * sign) as i32;
            consume(&mut i, b':');
            if i + 2 > end { return nan; }
            let lim = i + 2;
            if !tsn_scan_int(s, &mut i, lim, &mut tzm) { return nan; }
            tzm = (tzm as f64 * sign) as i32;
        }
    }
    if i != end { return nan; }
    tsn_make_date(tsn_make_day(y as f64, (m - 1) as f64, d as f64), tsn_make_time((h - tzh) as f64, (min - tzm) as f64, sec as f64, ms as f64))
}
fn tsn_parse_es(s: &[u16]) -> f64 {
    let nan = f64::NAN;
    let end = s.len();
    let mut i = 0usize;
    let (mut y, mut m, mut d, mut h, mut min, mut sec, mut tzh, mut tzm) = (0i32, 1i32, 1i32, 0i32, 0i32, 0i32, 0i32, 0i32);
    let ms = 0i32;
    let mut sign = 1.0;
    let equal = |tok: &[u16], w: &str| tok.len() == w.len() && tok.iter().zip(w.bytes()).all(|(a, b)| *a == b as u16);
    // scanStr: the next len characters.
    macro_rules! scan_str { ($len:expr) => {{ if i + $len > end { None } else { let t = &s[i..i + $len]; i += $len; Some(t) } }}; }
    // scanStrAndSkipWord: reads len characters but skips the whole word (up to whitespace or a hyphen).
    macro_rules! scan_word { ($len:expr) => {{ if i + $len > end { None } else { let t = &s[i..i + $len]; while i != end && !tsn_is_blank(s[i]) && s[i] != 45 { i += 1; } Some(t) } }}; }
    macro_rules! consume { ($c:expr) => {{ if i != end && s[i] == $c as u16 { i += 1; true } else { false } }}; }
    macro_rules! namespaces { () => {{ while i != end && tsn_is_blank(s[i]) { i += 1; } }}; }
    macro_rules! spaces_or_dash { () => {{ let mut first = true; while i != end { if tsn_is_blank(s[i]) || (first && s[i] == 45) { i += 1; } else { break; } first = false; } }}; }
    let month = |tok: &[u16], m: &mut i32| -> bool { for (k, n) in TSN_MONTHS.iter().enumerate() { if equal(tok, n) { *m = k as i32 + 1; return true; } } false };
    match scan_str!(3) { None => return nan, Some(tok) => if !TSN_DAYS.iter().any(|n| equal(tok, n)) { return nan; } }
    while i != end {
        if tsn_is_digit(s[i]) {
            tsn_scan_int(s, &mut i, end, &mut d);
            spaces_or_dash!();
            match scan_word!(3) { None => return nan, Some(tok) => if !month(tok, &mut m) { return nan; } }
            break;
        }
        if tsn_is_letter(s[i]) {
            match scan_word!(3) {
                None => return nan,
                Some(tok) => if month(tok, &mut m) {
                    spaces_or_dash!();
                    if !tsn_scan_int(s, &mut i, end, &mut d) { return nan; }
                    break;
                },
            }
            continue;
        }
        i += 1;
    }
    spaces_or_dash!();
    if !tsn_scan_int(s, &mut i, end, &mut y) { return nan; }
    spaces_or_dash!();
    if i != end {
        if !tsn_scan_int(s, &mut i, end, &mut h) { return nan; }
        if !consume!(b':') { return nan; }
        if !tsn_scan_int(s, &mut i, end, &mut min) { return nan; }
        if !consume!(b':') { return nan; }
        if !tsn_scan_int(s, &mut i, end, &mut sec) { return nan; }
    }
    namespaces!();
    let date = |y: i32, m: i32, d: i32, h: i32, min: i32| tsn_make_date(tsn_make_day(y as f64, (m - 1) as f64, d as f64), tsn_make_time(h as f64, min as f64, sec as f64, ms as f64));
    if i == end { return tsn_utc_time(date(y, m, d, h, min)); }
    // RFC 2822 zones; any other three capital letters count as +00:00.
    const ZONES: [(&str, i32); 9] = [("GMT", 0), ("EDT", -4), ("EST", -5), ("CDT", -5), ("CST", -6), ("MDT", -6), ("MST", -7), ("PDT", -7), ("PST", -8)];
    if (65..=90).contains(&s[i]) {
        match scan_str!(3) { None => return nan, Some(tok) => { for (z, o) in ZONES { if equal(tok, z) { tzh = o; break; } } } }
    }
    if i != end {
        if tzh != 0 { return nan; }
        if consume!(b'+') { sign = 1.0; } else if consume!(b'-') { sign = -1.0; } else { return nan; }
        if i + 4 > end { return nan; }
        let lim = i + 2;
        if !tsn_scan_int(s, &mut i, lim, &mut tzh) { return nan; }
        tzh = (tzh as f64 * sign) as i32;
        let lim = i + 2;
        if !tsn_scan_int(s, &mut i, lim, &mut tzm) { return nan; }
        tzm = (tzm as f64 * sign) as i32;
        if i != end {
            if !consume!(b' ') { return nan; }
            if !consume!(b'(') { return nan; }
            while i != end && s[i] != 41 { i += 1; }
            if !consume!(b')') { return nan; }
        }
        if i != end { return nan; }
    }
    date(y, m, d, h - tzh, min - tzm)
}
/// Date.parse and new Date(text) (no TimeClip: new Date applies it afterwards).
pub fn tsn_date_parse(s: &[u16]) -> f64 {
    let r = tsn_parse_iso(s);
    if !r.is_nan() { return r; }
    tsn_parse_es(s)
}
`;
