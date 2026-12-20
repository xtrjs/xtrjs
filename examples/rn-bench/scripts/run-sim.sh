#!/bin/sh
# Builds the app in Release (Hermes without development mode, embedded bundle, no Metro), installs it on an
# iOS simulator, launches it and writes the [XTR_BENCH] lines to build/bench-<date>.log.
#
#   sh scripts/run-sim.sh [UDID]     # by default the first available "iPhone 18 Pro Max"
#
# Variables (optional):
#   XTR_DISABLED=1   launches the app with `-XTRDisabled YES`: the Xtr pod does not install global.__xtr and the
#                     Metro wrapper uses the JS implementation (fallback test)
#   SKIP_BUILD=1      does not build or install; only launches the already installed app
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
#   TIMEOUT=300      seconds to wait for END
#   MODE=ninth       only the ninth batch (imports, spread, rest, enums, spread limit, ES2024–2025, indices, RefCell)
#   TZ_APP=<zone>     the time zone of the app process (TZ, SIMCTL_CHILD_TZ): does not change the simulator's
#   LOCALE_APP=<bcp47> the app locale (-AppleLocale and -AppleLanguages arguments): does not change the simulator's
#
# Does not shut the simulator down when done (xcrun simctl shutdown <UDID>).
set -eu

APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
export PATH="$HOME/.volta/bin:$HOME/.rbenv/shims:$HOME/.cargo/bin:$PATH"
UDID=${1:-$(xcrun simctl list devices available | grep 'iPhone 18 Pro Max (' | head -1 | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')}
BUNDLE_ID=dev.xtrjs.bench
OUT="$APP_DIR/ios/build"
mkdir -p "$OUT"
LOG="$OUT/bench-$(date +%Y%m%d-%H%M%S)$(echo "${TZ_APP:+-$TZ_APP}${LOCALE_APP:+-$LOCALE_APP}" | tr / _).log"

if [ "${SKIP_BUILD:-0}" != 1 ]; then
  # XTR: the Xtr pod (autolinking, react-native.config.js) compiles the *.xtr.ts files in its build phase.
  (cd "$APP_DIR/ios" && pod install >/dev/null)
  xcodebuild -workspace "$APP_DIR/ios/RnBench.xcworkspace" -scheme RnBench -configuration Release \
    -sdk iphonesimulator -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath "$OUT" \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=YES build >"$OUT/xcodebuild.log" 2>&1 || { tail -30 "$OUT/xcodebuild.log"; exit 1; }
fi

xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b >/dev/null
[ "${SKIP_BUILD:-0}" = 1 ] || xcrun simctl install "$UDID" "$OUT/Build/Products/Release-iphonesimulator/RnBench.app"
xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
LAUNCH_ARGS="-mode ${MODE:-bench}"
[ "${XTR_DISABLED:-0}" = 1 ] && LAUNCH_ARGS="$LAUNCH_ARGS -XTRDisabled YES"
[ -n "${LOCALE_APP:-}" ] && LAUNCH_ARGS="$LAUNCH_ARGS -AppleLocale $(echo "$LOCALE_APP" | tr - _) -AppleLanguages ($LOCALE_APP)"
LABEL=XTR_BENCH
case "${MODE:-bench}" in checks | dates | updated | state | crash | memory | sixth | hours6 | memory6 | memory7 | boundary8 | ninth) LABEL=XTR_CHECK ;; esac

# In Release console.log reaches os_log at info level: log stream sees it, log show does not keep it.
RAW="$OUT/stream.log"
xcrun simctl spawn "$UDID" log stream --level debug --style compact --predicate 'process == "RnBench"' >"$RAW" 2>&1 &
STREAM=$!
sleep 2
# shellcheck disable=SC2086
if [ -n "${TZ_APP:-}" ]; then
  SIMCTL_CHILD_TZ="$TZ_APP" xcrun simctl launch "$UDID" "$BUNDLE_ID" $LAUNCH_ARGS >/dev/null
else
  xcrun simctl launch "$UDID" "$BUNDLE_ID" $LAUNCH_ARGS >/dev/null
fi
i=0
while [ $i -lt "${TIMEOUT:-300}" ] && ! grep -q "\[$LABEL\]', 'END'\|\[$LABEL\]', 'ERROR'" "$RAW"; do sleep 1; i=$((i + 1)); done
sleep 1
kill $STREAM 2>/dev/null || true
grep -a "$LABEL\|\[xtr\]" "$RAW" | sed "s/.*\[$LABEL\]', //" >"$LOG"
cat "$LOG"
echo "log: $LOG"
