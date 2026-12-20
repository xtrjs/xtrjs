#!/bin/sh
# Everything in section 9 of the store design on one phone, with the code as it is: the store benchmark
# (MODE=storebench: the tables and React at 60 ticks/s, 3 runs inside one launch), then the persistence benchmark
# (scripts/run-persist.sh: one save launch and 3 rounds of cold loads), then one table (scripts/final-table.mjs): case,
# XTR, reference, budget, met or not, and how many runs or launches went over. The app is built and installed by the
# first launch only. A launch that prints no result is tried again once, written to retries.txt and printed, never
# hidden. Everything goes to build-final/<date>-<target>/ (git-ignored); the table is table.md there.
#
#   DEVELOPMENT_TEAM=<team> sh scripts/run-final.sh device <UDID>     # iPhone 16 (paired, Developer Mode, unlocked)
#   ANDROID_SERIAL=<serial> sh scripts/run-final.sh android           # moto g8 plus (USB debugging, unlocked)
#   sh scripts/run-final.sh sim [UDID]                                # iOS simulator: a check of the scripts, not a result
#
# STORE_TIMEOUT: seconds for the store benchmark's launch (600 on the iPhone and the simulator, 1500 on Android: it takes
# about 5 minutes on the iPhone and up to 20 on the moto); TIMEOUT, ROUNDS and PAUSE go to run-persist.sh (180 s, 3,
# 20 s); SKIP_BUILD=1 uses the app already installed for the first launch too.
set -eu
APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
WHERE=${1:?usage: sh scripts/run-final.sh device <UDID> | android | sim [UDID]}
UDID=${2:-}
OUTDIR="$APP_DIR/build-final/$(date +%Y%m%d-%H%M%S)-$WHERE"
mkdir -p "$OUTDIR"
case "$WHERE" in android) STORE_TIMEOUT=${STORE_TIMEOUT:-1500} ;; *) STORE_TIMEOUT=${STORE_TIMEOUT:-600} ;; esac
SKIP=${SKIP_BUILD:-0}
START=$(date +%s)

store_once() { # the store benchmark's launch; 0 when its log has the STORE line
  out="$OUTDIR/storebench-$(date +%H%M%S).txt"
  case "$WHERE" in
    # shellcheck disable=SC2086
    sim) SKIP_BUILD=$SKIP MODE=storebench TIMEOUT=$STORE_TIMEOUT sh "$APP_DIR/scripts/run-sim.sh" $UDID >"$out" 2>&1 || true ;;
    device) SKIP_BUILD=$SKIP RUNS=1 PAUSE=0 MODE=storebench TIMEOUT=$STORE_TIMEOUT sh "$APP_DIR/scripts/run-device.sh" "$UDID" >"$out" 2>&1 || true ;;
    android) SKIP_BUILD=$SKIP MODE=storebench TIMEOUT=$STORE_TIMEOUT sh "$APP_DIR/scripts/run-emu.sh" >"$out" 2>&1 || true ;;
    *) echo "unknown target $WHERE" >&2; exit 1 ;;
  esac
  log=$(grep -Eo '(log: |== run 1: )[^ ]+\.log' "$out" | tail -1 | sed -E 's/^(log: |== run 1: )//')
  if [ -z "$log" ] || ! grep -q 'STORE' "$log"; then
    echo "the store benchmark printed no result within $STORE_TIMEOUT s (the app may have gone to the background, or the phone may have been locked): $out" >&2
    tail -20 "$out" >&2
    return 1
  fi
  if grep -q "ERROR" "$log"; then echo "the store benchmark reported an error: $log" >&2; grep ERROR "$log" | head -5 >&2; exit 1; fi
  cp "$log" "$OUTDIR/storebench.log"
  SKIP=1
}

echo "== store benchmark ($(date +%T))"
if ! store_once; then
  echo "RETRY storebench: the first launch printed no result ($out)" | tee -a "$OUTDIR/retries.txt" >&2
  store_once || { echo "the store benchmark failed again: stopping" >&2; exit 1; }
fi
echo "== persistence benchmark ($(date +%T))"
SKIP_BUILD=$SKIP sh "$APP_DIR/scripts/run-persist.sh" "$WHERE" $UDID | tee "$OUTDIR/persist.txt"
PERSIST_DIR=$(sed -n 's/^table: \(.*\)\/table\.md$/\1/p' "$OUTDIR/persist.txt" | tail -1)
[ -n "$PERSIST_DIR" ] || { echo "run-persist.sh named no folder" >&2; exit 1; }
echo "$PERSIST_DIR" >"$OUTDIR/persist-dir.txt"
node "$APP_DIR/scripts/final-table.mjs" "$OUTDIR/storebench.log" "$PERSIST_DIR" "$OUTDIR" "$WHERE" | tee "$OUTDIR/table.md"
echo "took $((($(date +%s) - START) / 60)) min; table: $OUTDIR/table.md"
