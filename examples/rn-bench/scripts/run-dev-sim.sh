#!/bin/sh
# Development mode: builds the app in Debug (Metro serves the JS, it is not in the app), installs it on a
# simulator, launches it and writes the app log ([XTR_BENCH]) to ios/build/dev-<date>.log for
# LOG_SECONDS seconds (60 by default; meanwhile you can edit a .xtr.ts and watch it reload).
#
#   npx react-native start            # in another terminal (Metro, dev: true)
#   sh scripts/run-dev-sim.sh [UDID]
#
# METRO_PORT=8088: if Metro is not on 8081 (npx react-native start --port 8088), the app is launched with
# `-RCT_jsLocation localhost:<port>` (NSUserDefaults read by RCTBundleURLProvider).
#
# Requires the Xtr pod already generated (node ../../packages/compiler/src/cli.ts build --project . --ios and pod install): in Debug
# global.__xtr is installed too, but the wrapper is not active, so the app uses the JS.
set -eu

APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
export PATH="$HOME/.volta/bin:$HOME/.rbenv/shims:$HOME/.cargo/bin:$PATH"
UDID=${1:-$(xcrun simctl list devices available | grep 'iPhone 18 Pro Max (' | head -1 | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')}
BUNDLE_ID=dev.xtrjs.bench
OUT="$APP_DIR/ios/build"
mkdir -p "$OUT"
LOG="$OUT/dev-$(date +%Y%m%d-%H%M%S).log"

if [ "${SKIP_BUILD:-0}" != 1 ]; then
  xcodebuild -workspace "$APP_DIR/ios/RnBench.xcworkspace" -scheme RnBench -configuration Debug \
    -sdk iphonesimulator -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath "$OUT" \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=YES build >"$OUT/xcodebuild-debug.log" 2>&1 || { tail -30 "$OUT/xcodebuild-debug.log"; exit 1; }
fi

xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b >/dev/null
[ "${SKIP_BUILD:-0}" = 1 ] || xcrun simctl install "$UDID" "$OUT/Build/Products/Debug-iphonesimulator/RnBench.app"
xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true

xcrun simctl spawn "$UDID" log stream --level debug --style compact --predicate 'process == "RnBench"' >"$OUT/stream-dev.log" 2>&1 &
STREAM=$!
sleep 2
LAUNCH_ARGS=""
[ -n "${METRO_PORT:-}" ] && LAUNCH_ARGS="-RCT_jsLocation localhost:$METRO_PORT"
# shellcheck disable=SC2086
xcrun simctl launch "$UDID" "$BUNDLE_ID" $LAUNCH_ARGS >/dev/null
echo "app launched; recording ${LOG_SECONDS:-60} s to $LOG"
sleep "${LOG_SECONDS:-60}"
kill $STREAM 2>/dev/null || true
grep -a "XTR_BENCH\|\[xtr\]" "$OUT/stream-dev.log" | sed "s/.*\[XTR_BENCH\]', //" >"$LOG"
cat "$LOG"
echo "log: $LOG"
