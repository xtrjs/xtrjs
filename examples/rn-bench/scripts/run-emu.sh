#!/bin/sh
# Builds the app in release (Hermes without development mode, embedded bundle, no Metro; the xtrBuildRelease task of
# XTR's Android library compiles the *.xtr.ts files with cargo-ndk), installs it on the `adb` emulator or device
# (the only one connected, or ANDROID_SERIAL), launches it and writes its logcat lines to
# android/app/build/bench-<date>.log.
#
#   sh scripts/run-emu.sh
#
# Variables (optional):
#   MODE=checks       runs checks/run.ts (native against the JS of checks/*.xtr.ts) instead of the benchmark
#   MODE=dates       only the dates and the second batch of classes from checks/run.ts
#   MODE=updated        only Intl and leftovers4 from checks/run.ts
#   MODE=state       only exported classes, imports between files and the conveniences (fifth batch)
#   MODE=crash        only the imports (for a .xtr.ts changed after the native build: falls back to JS)
#   MODE=memory      2 MB native instances without references; with RSS=1 samples the process memory
#   MODE=sixth        only the sixth batch (number and truthiness, unions and tuples, closures, platform, JSON)
#   MODE=hours6       only the local time of the sixth batch (to repeat it with TZ_APP)
#   MODE=memory6     toUpperCase of 2.2 M ASCII units and 20,000 async calls (memory and threads sampled outside)
#   MODE=memory7     memory of native state: 2 MB blocks and cycles through functions (memory sampled outside)
#   MODE=boundary8    copies at the boundary: strings and typed arrays, time per phase (memory sampled outside)
#   MODE=storebench  the store benchmark (store/screen.tsx, store/README.md): give it TIMEOUT=1800
#   MODE=persist-save, persist-xtr4|6, persist-zustand4|6  one phase of the persistence benchmark (run-persist.sh runs them)
#   TIMEOUT=600       seconds to wait for END
#   MODE=ninth       only the ninth batch (imports, spread, rest, enums, spread limit, ES2024–2025, indices, RefCell)
#   TZ_APP=<zone>     the time zone of the app process (the `tz` extra: MainActivity sets TZ before starting
#                     React Native); does not change the emulator's
#   LOCALE_APP=<bcp47> the locale of the app process (the `locale` extra: MainActivity calls Locale.setDefault before
#                     starting React Native); does not change the emulator's
#   ABIS=arm64-v8a    the ABIs to build (by default the emulator's)
#   XTR_DISABLED=1   `setprop debug.xtr.disabled 1` before launching (fallback test); removed when done
#   SKIP_BUILD=1      does not build or install; only launches the already installed app
#   UNICODE_RUNTIME=1 `setprop debug.xtr.unicode runtime` before launching: upper case and normalize via the runtime (as
#                     without AndroidUnicodeUtils); removed when done
set -eu

APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
export PATH="$HOME/.volta/bin:$HOME/.cargo/bin:${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools:$PATH"
PKG=dev.xtrjs.bench
OUT="$APP_DIR/android/app/build"
ABIS=${ABIS:-$(adb shell getprop ro.product.cpu.abi | tr -d '\r')}

if [ "${SKIP_BUILD:-0}" != 1 ]; then
  mkdir -p "$OUT"
  (cd "$APP_DIR/android" && ./gradlew assembleRelease -PreactNativeArchitectures="$ABIS" --console=plain >"$OUT/gradle-release.log" 2>&1) ||
    { tail -40 "$OUT/gradle-release.log"; exit 1; }
  adb install -r "$OUT/outputs/apk/release/app-release.apk" >/dev/null
  # With the lock screen up after booting, user storage is still encrypted and `am start` says the
  # activity does not exist: unlock the emulator first.
fi
mkdir -p "$OUT"
LOG="$OUT/bench-$(date +%Y%m%d-%H%M%S)$(echo "${TZ_APP:+-$TZ_APP}${LOCALE_APP:+-$LOCALE_APP}" | tr / _).log"

LABEL=XTR_BENCH
case "${MODE:-bench}" in checks | dates | updated | state | crash | memory | sixth | hours6 | memory6 | memory7 | boundary8 | ninth) LABEL=XTR_CHECK ;; esac
[ "${XTR_DISABLED:-0}" = 1 ] && adb shell setprop debug.xtr.disabled 1
[ "${UNICODE_RUNTIME:-0}" = 1 ] && adb shell setprop debug.xtr.unicode runtime
adb shell am force-stop "$PKG"
adb logcat -c
RAW="$OUT/logcat.log"
adb logcat -v time ReactNativeJS:V xtr:V '*:S' >"$RAW" 2>&1 &
LOGCAT=$!
# shellcheck disable=SC2046
adb shell am start -n "$PKG/.MainActivity" -e mode "${MODE:-bench}" $([ -n "${TZ_APP:-}" ] && echo "-e tz $TZ_APP") $([ -n "${LOCALE_APP:-}" ] && echo "-e locale $LOCALE_APP") >/dev/null
i=0
while [ $i -lt "${TIMEOUT:-600}" ] && ! grep -q "\[$LABEL\]', 'END'\|\[$LABEL\]', 'ERROR'" "$RAW"; do sleep 1; i=$((i + 1)); done
sleep 1
kill $LOGCAT 2>/dev/null || true
[ "${XTR_DISABLED:-0}" = 1 ] && adb shell setprop debug.xtr.disabled 0
[ "${UNICODE_RUNTIME:-0}" = 1 ] && adb shell setprop debug.xtr.unicode none
grep -a "$LABEL\|xtr" "$RAW" | sed "s/.*\[$LABEL\]', //" >"$LOG"
cat "$LOG"
echo "log: $LOG"
