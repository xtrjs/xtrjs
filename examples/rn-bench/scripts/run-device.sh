#!/bin/sh
# Builds the app in Release for a real iPhone (automatic signing), installs it with devicectl, launches it
# N times and saves the [XTR_BENCH] lines of each run to ios/build-device/bench-<date>-<n>.log.
#
#   DEVELOPMENT_TEAM=<team> sh scripts/run-device.sh <UDID>
#
# Variables:
#   DEVELOPMENT_TEAM=<team>       signing team (required); it must be in Xcode › Settings › Accounts
#   RUNS=3                        full runs (relaunching the app)
#   PAUSE=120                     seconds to wait between runs (to let the phone cool down)
#   SKIP_BUILD=1                  does not build or install; only launches the already installed app
#   MODE=<mode>                   launch argument -mode (as in scripts/run-sim.sh: storebench, checks…)
#   TIMEOUT=300                   seconds to wait for END in each run (MODE=storebench: 1800)
#
# Phone requirements: paired, Developer Mode on and unlocked. The first time, iOS asks you to
# trust the developer (Settings › General › VPN & Device Management).
# The output arrives through stdout (global.__xtrOut from the native bridge), which `devicectl … --console` forwards
# to the Mac; os_log does not work because on the phone it truncates long messages.
set -eu

APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
export PATH="$HOME/.volta/bin:$HOME/.rbenv/shims:$HOME/.cargo/bin:$PATH"
UDID=${1:?usage: DEVELOPMENT_TEAM=<team> sh scripts/run-device.sh <UDID>}
TEAM=${DEVELOPMENT_TEAM:?set DEVELOPMENT_TEAM to your signing team id}
RUNS=${RUNS:-3}
PAUSE=${PAUSE:-120}
BUNDLE_ID=dev.xtrjs.bench
TIMEOUT=${TIMEOUT:-300}
LAUNCH_ARGS=""
[ -n "${MODE:-}" ] && LAUNCH_ARGS="-mode $MODE"
OUT="$APP_DIR/ios/build-device"
APP="$OUT/Build/Products/Release-iphoneos/RnBench.app"
mkdir -p "$OUT"

xcrun devicectl list devices 2>/dev/null | grep "$UDID" | grep -Eq 'available \(paired\)|connected' || {
  echo "device $UDID is not listed as \"available (paired)\" in xcrun devicectl list devices" >&2
  exit 1
}

if [ "${SKIP_BUILD:-0}" != 1 ]; then
  # XTR: the Xtr pod (autolinking, react-native.config.js) compiles the *.xtr.ts files in its build phase (as in run-sim.sh).
  (cd "$APP_DIR/ios" && pod install >/dev/null)
  xcodebuild -workspace "$APP_DIR/ios/RnBench.xcworkspace" -scheme RnBench -configuration Release \
    -destination "id=$UDID" -derivedDataPath "$OUT" -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic build >"$OUT/xcodebuild.log" 2>&1 || {
    grep -E 'error:' "$OUT/xcodebuild.log" | sort -u
    tail -5 "$OUT/xcodebuild.log"
    exit 1
  }
  xcrun devicectl device install app --device "$UDID" "$APP"
fi

DATE=$(date +%Y%m%d-%H%M%S)
n=1
while [ $n -le "$RUNS" ]; do
  RAW="$OUT/console-$DATE-$n.log"
  LOG="$OUT/bench-$DATE-$n.log"
  # --console stays attached to the app while it lives: it is cut when END (end) or ERROR shows up.
  # The launch arguments go after `--` (without it, devicectl reads `-mode` as options of its own).
  # shellcheck disable=SC2086
  xcrun devicectl device process launch --device "$UDID" --terminate-existing --console -- "$BUNDLE_ID" $LAUNCH_ARGS >"$RAW" 2>&1 &
  PID=$!
  i=0
  while [ $i -lt "$TIMEOUT" ] && kill -0 $PID 2>/dev/null && ! grep -q '^\[XTR_BENCH\] \(END\|ERROR\)' "$RAW"; do
    sleep 1
    i=$((i + 1))
  done
  sleep 1
  kill $PID 2>/dev/null || true
  wait $PID 2>/dev/null || true
  if ! grep -q '^\[XTR_BENCH\] END' "$RAW"; then
    echo "run $n without END; devicectl output:" >&2
    tail -20 "$RAW" >&2
    exit 1
  fi
  grep -a '^\[XTR_BENCH\]' "$RAW" | grep -v '^\[XTR_BENCH\] RESULT ' >"$LOG"
  echo "== run $n: $LOG"
  grep -v '^\[XTR_BENCH\] JSON' "$LOG"
  n=$((n + 1))
  if [ $n -le "$RUNS" ]; then sleep "$PAUSE"; fi
done
