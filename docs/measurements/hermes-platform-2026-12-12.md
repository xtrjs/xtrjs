# What Hermes calls on each platform (2026-12-12)

> A record of its date: "before" and "now" are relative to the changes made then. "Hermes 0.5" and "0.9" are short for `260318099.0.5` (React Native 0.88) and `260318099.0.9` (0.89).

Design rule: when the platform function Hermes itself calls exists, native code calls that same function directly; asking the JavaScript runtime is the last resort (the same approach as `libm` for numbers). This note records what Hermes V1 (the `static_h` line shipped with React Native 0.88 and 0.89) calls for case mapping, `normalize`, local-time `Date` and `localeCompare`. It also records what XTR now does for each.

Sources: tags [`hermes-v260318099.0.5`](https://github.com/facebook/hermes/tree/hermes-v260318099.0.5) (React Native 0.88) and [`hermes-v260318099.0.9`](https://github.com/facebook/hermes/tree/hermes-v260318099.0.9) (React Native 0.89). Line numbers refer to 0.5 unless a link says 0.9. The binaries were checked with `nm -u` on the `hermesvm` framework (iOS and macOS slices). They import `_CFStringUppercase`, `_CFStringLowercase`, `_CFStringNormalize`, `_localtime_r`, `_tzset` and `NSLocale`.

Base URL `H` = `https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/`.

## Case mapping and `normalize`

### Selection

[`include/hermes/Platform/Unicode/PlatformUnicode.h` L21–31](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/include/hermes/Platform/Unicode/PlatformUnicode.h#L21-L31) picks the Java implementation on Android and CoreFoundation on Apple. [`lib/Platform/Unicode/CMakeLists.txt` L19–23](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Unicode/CMakeLists.txt#L19-L23) does the same.

### `toUpperCase` / `toLowerCase`

[`lib/VM/JSLib/String.cpp` `convertCase` L935–1016](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/String.cpp#L935-L1016):

- If every unit is ≤ 127, Hermes maps ASCII itself.
- Otherwise it calls `platform_unicode::convertToCase(buf, ToUpper/ToLower, useCurrentLocale = false)` ([L1010](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/String.cpp#L1010)).

`toLocaleUpperCase` and `toLocaleLowerCase` pass `true`; XTR does not support them.

### `normalize`

[`String.cpp` `stringPrototypeNormalize` L1329–1390](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/String.cpp#L1329-L1390) always calls `platform_unicode::normalize` ([L1386](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/String.cpp#L1386)), with no ASCII shortcut. A bad form throws `RangeError("Invalid normalization form: " + f)` ([L1377](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/String.cpp#L1377)). That is not V8's message; XTR used V8's text before and now uses Hermes's.

### Apple

[`lib/Platform/Unicode/PlatformUnicodeCF.cpp`](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Unicode/PlatformUnicodeCF.cpp):

- `convertToCase` ([L135–161](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Unicode/PlatformUnicodeCF.cpp#L135-L161)): `CFStringCreateMutable(nullptr, 0)`, then `CFStringAppendCharacters`, then `CFStringUppercase` or `CFStringLowercase(cfstr, nullptr)` (locale NULL), then `CFStringGetCharacters`.
- `normalize` ([L163–194](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Unicode/PlatformUnicodeCF.cpp#L163-L194)): the same steps with `CFStringNormalize` (forms C/D/KC/KD).

### Android

[`lib/Platform/Unicode/PlatformUnicodeJava.cpp` L135–170](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Unicode/PlatformUnicodeJava.cpp#L135-L170) makes JNI calls (fbjni) to the static methods of [`com.facebook.hermes.unicode.AndroidUnicodeUtils`](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Unicode/java/com/facebook/hermes/unicode/AndroidUnicodeUtils.java):

- `convertToCase(String, int, boolean)` ([L43](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Unicode/java/com/facebook/hermes/unicode/AndroidUnicodeUtils.java#L43)) returns `input.toUpperCase(Locale.ENGLISH)` or `toLowerCase(Locale.ENGLISH)`.
- `normalize(String, int)` ([L68](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Unicode/java/com/facebook/hermes/unicode/AndroidUnicodeUtils.java#L68)) uses `java.text.Normalizer`.

The class ships inside the Hermes Android library.

### What XTR does now

| | ASCII | Other text, iOS / macOS | Other text, Android | No platform function |
|---|---|---|---|---|
| Before | mapped in Rust | `String.prototype` through JSI (≈ 2.2× Hermes on the simulator) | same | Rust's own tables (async workers, plain C callers): 41 code-point lines differ from CoreFoundation on this Mac |
| Now | mapped in Rust (in place when the string is uniquely owned) | the same `CFString*` calls from Rust, on any thread | the same Java method through JNI from the bridge (`XtrUnicode.cpp`), on any thread (workers attach as daemon threads) | JS thread (`String.prototype`); the worker hops to it |

Android JNI versus the runtime call: both cross into Java for the work. The runtime path adds a JSI round trip (making a `jsi::String`, getting the property, the call, copying back) and can only run on the JS thread, so an async worker has to hop and wait. JNI from the bridge costs one `NewString` and one `GetStringChars`, plus a one-time `AttachCurrentThread` per worker. It runs on the calling thread, so it was implemented. If `JNI_OnLoad` cannot find the class (a Hermes build without it), the bridge logs it and keeps the runtime path.

Equality: `tests/platform.test.ts` checks every code point U+0000–U+10FFFF with upper, lower and the four forms. It also checks context-sensitive texts (final sigma, `İ`, combining marks, Hangul, lone surrogates) and the bad-form error. Native results equal Hermes 0.5 and 0.9 for macOS, which call the same CoreFoundation. Equality with the iOS CoreFoundation and Android's `java.text` can only be checked on a device: done in the [sixth round of device checks](checks-device-2026-12-12.md#sixth-round-number-truthiness-unions-and-tuples-closures-platform-functions-json) (every code point, sync and from `async` workers, also through the runtime path with `debug.xtr.unicode=runtime`: 0 differences; local time in six zones: 0 differences).

Host measurements (Apple M-series, release build, per call):

| | Native before | Native now | Hermes 0.5 (macOS) |
|---|---|---|---|
| `toUpperCase`, 14 chars, non-ASCII | JSI call (≈ 620 ns on the iOS simulator) | 372 ns | 436 ns |
| `normalize('NFD')`, 14 chars, non-ASCII | JSI call (≈ 750 ns on the iOS simulator) | 404 ns | 451 ns |
| `toUpperCase`, ASCII | 48 ns | 48 ns | 101 ns |

Memory, `return text.toUpperCase()` on 2.2 M UTF-16 units (a counting allocator on the Rust heap):

| | Peak before | Peak now | Time before | Time now |
|---|---|---|---|---|
| ASCII | 8.80 MB | 4.40 MB (one native copy) | 1.32 ms | 0.71 ms |
| Non-ASCII | 8.80 MB | 4.40 MB of Rust heap (CoreFoundation's own working copy not counted) | n/a | ≈ 29 ms |

In-place case mapping applies to these forms:

- `return x.toUpperCase()`
- `x = x.toUpperCase()`
- a temporary such as `(a + b).toUpperCase()` or `f().toLowerCase()`

It applies when `x` is a local or parameter of the same function and the native string is not shared at run time (`Arc::get_mut`). Otherwise the result is copied as before. `normalize` works the same way.

## Local-time `Date`

### Offset

[`lib/VM/JSLib/DateUtil.cpp` `localTZA` L211–245](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/DateUtil.cpp#L211-L245) calls `localtime_r(now)`. It takes `tm_gmtoff`, minus 1 h when `tm_isdst` is set. `localTime` ([L376](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/DateUtil.cpp#L376)) and `utcTime` ([L400](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/DateUtil.cpp#L400)) go through a per-runtime `LocalTimeOffsetCache` (`runtime.getJSLibStorage()->localTimeOffsetCache`, [`Date.cpp` L426](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/Date.cpp#L426)).

### The cache

**0.5** ([`DateCache.h`](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/include/hermes/VM/JSLib/DateCache.h), [`DateCache.cpp`](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/DateCache.cpp)):

- `reset()` calls `tzset` and stores `LocalTZA`.
- It keeps 32 intervals of constant DST, evicted by LRU epoch.
- Each miss extends an interval by up to 19 days or binary-searches (5 steps) for a transition, calling `localtime_r`.
- A changed `LocalTZA` seen in any `localtime_r` result schedules a reset.

**0.9** ([`DateCache.cpp`](https://github.com/facebook/hermes/blob/hermes-v260318099.0.9/lib/VM/JSLib/DateCache.cpp), "Cache total timezone offsets"):

- It caches total offsets (`tm_gmtoff`) with a 4-day step ([`DateCache.h` L121](https://github.com/facebook/hermes/blob/hermes-v260318099.0.9/include/hermes/VM/JSLib/DateCache.h#L121)).
- It keeps a second candidate.
- On a miss it checks a reference instant (now, [L21](https://github.com/facebook/hermes/blob/hermes-v260318099.0.9/lib/VM/JSLib/DateCache.cpp#L21)) for a time-zone change.
- It resets when the cache contradicts the system.
- Local → UTC uses probes at ±2 days.

### What XTR does now

It is a line-by-line port of both caches in `dates-runtime.ts`, chosen by the Hermes version the bridge reports (as before). There is one cache per thread, where Hermes has one per runtime. Native code calls `localtime_r` and `tzset` from libc, as Hermes does, on every platform.

`tests/dates-cache.test.ts` runs 3000 mixed local-time operations × 3 seeds × 7 zones through native code and through Hermes 0.5 and 0.9. Both give the same values. They also ask `localtime_r` for **the same instants in the same order**: an interposed `localtime_r` (`tests/c/localtime_log.c`, `DYLD_INSERT_LIBRARIES`) logs both processes.

Host measurements (`Europe/Lisbon`, per `getHours` after `setTime`):

| | Native before (no cache) | Native now | Hermes |
|---|---|---|---|
| 0.5, same day | 384 ns | 49 ns | 105 ns |
| 0.5, hour steps | 280 ns | 52 ns | 125 ns |
| 0.9, same day | 273 ns | 33 ns | 160 ns |
| 0.9, 3-day steps | 287 ns | 510 ns | 430 ns |
| `new Date(y, m, d, h)` (0.9) | 787 ns | 111 ns | 185 ns |

The 3-day row is the cache's worst case for both engines: each step misses, and the reference check adds a second `localtime_r`. On the iOS simulator `localtime_r` costs ≈ 11 µs, against ≈ 0.3 µs on the Mac. There, the earlier no-cache code was ≈ 25× slower than Hermes; with the same cache, native code makes the same number of `localtime_r` calls as Hermes.

### Decision

Mirror the cache exactly instead of asking `localtime_r` every time. Without the cache, native code is exact for the current zone rules but can differ from Hermes:

- after a time-zone change while the app runs, until Hermes notices;
- in zones with two transitions within 19 days (0.5) or 4 days (0.9), where Hermes's answer depends on the earlier queries.

With the cache, native code gives Hermes's answers in both cases, as long as it sees the same queries.

Limit: the native cache is per thread and sees only native queries. JavaScript `Date` calls fill Hermes's cache, not the native one. If the system time zone changes while the app is open, each cache notices at its own next miss (0.9: by checking the reference instant; 0.5: only if a `localtime_r` result shows a different `LocalTZA`). Until then, JavaScript and native code can disagree. In the rare double-transition zones, different query histories can also give different answers. The earlier no-cache code had the same exposure the other way round.

## `localeCompare` and `Intl.Collator#compare`

With `HERMES_ENABLE_INTL` (React Native builds), `String.prototype.localeCompare` ([`String.cpp` L1286](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/String.cpp#L1286)) goes to `intlStringPrototypeLocaleCompare` ([`Intl.cpp` L1626–1663](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/VM/JSLib/Intl.cpp#L1626-L1663)). That function builds a full `platform_intl::Collator` on every call.

**Apple** ([`PlatformIntlApple.mm`](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Intl/PlatformIntlApple.mm)): `CollatorApple::initialize` ([L1010–1189](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Intl/PlatformIntlApple.mm#L1010-L1189)) does the following:

- BCP 47 canonicalisation (`BCP47Parser.cpp`, 464 lines);
- locale resolution against `[NSLocale availableLocaleIdentifiers]`;
- the default locale from `[NSLocale currentLocale]`, cached in a static (`getDefaultLocale` [L58](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Intl/PlatformIntlApple.mm#L58));
- `usage`, `sensitivity`, `ignorePunctuation`, `numeric` and `caseFirst` mapped to `NSStringCompareOptions` and to an `NSLocale` built with `-u-co`/`-kf`.

`compare` ([L1222–1248](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Intl/PlatformIntlApple.mm#L1222-L1248)) calls `-[NSString compare:options:range:locale:]`. `ignorePunctuation` strips characters by hand.

**Android** ([`PlatformIntlAndroid.cpp` L284–340](https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/lib/Platform/Intl/PlatformIntlAndroid.cpp#L284-L340)): JNI to `com.facebook.hermes.intl.Collator`, which wraps `android.icu.text.RuleBasedCollator` (API ≥ 24) or `java.text.RuleBasedCollator`. That Java package is about 6,900 lines.

**Decision: not implemented.** The comparison itself is one call, but reproducing Hermes's exact result requires all of the following:

- the whole option and locale resolution (≈ 600 lines of Objective-C++ plus the BCP 47 parser on Apple);
- on Android, either the Java `Collator` object, with a JNI object per collator, or a port of its option handling;
- the default-locale cache semantics on both platforms.

A faithful port is roughly 1,500–2,000 lines across Objective-C++, JNI and Rust, with tests that only a device can run. Comparisons stay on the runtime path (`XtrHost.intl`), as today.
