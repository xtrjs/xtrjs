#!/bin/sh
# The persistence benchmark (store/persist.ts, store/README.md) in fresh processes: one launch saves (every save case of
# the four- and six-field stores, the actions and the reference, RUNS runs inside, then the files), then ROUNDS rounds
# of four launches that each load one file cold: the XTR store with persist and MMKV + JSON into Zustand, with four
# fields (the budget's case), then with six. Builds once (Release), then SKIP_BUILD=1. Prints the
# table of medians at the end and writes it next to the logs, in build-persist/<date>-<target>/.
#
#   sh scripts/run-persist.sh sim [UDID]                              # iOS simulator (default: first iPhone 18 Pro Max)
#   DEVELOPMENT_TEAM=<team> sh scripts/run-persist.sh device <UDID>    # iPhone
#   ANDROID_SERIAL=<serial> sh scripts/run-persist.sh android          # Android device or emulator
#
# ROUNDS=3 rounds of cold loads; PAUSE=20 seconds between launches (the phone cools down a little); SKIP_BUILD=1 uses
# the app already installed; TIMEOUT: seconds a launch may take before it counts as failed (180 on a phone or Android,
# 900 on the simulator; the save launch takes about 10 s on an iPhone 16, a cold launch less); RETRIES=1 launches that
# printed no result may be tried again, each written to retries.txt.
set -eu
APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
WHERE=${1:?usage: sh scripts/run-persist.sh sim [UDID] | device <UDID> | android}
UDID=${2:-}
ROUNDS=${ROUNDS:-3}
PAUSE=${PAUSE:-20}
OUTDIR="$APP_DIR/build-persist/$(date +%Y%m%d-%H%M%S)-$WHERE"
mkdir -p "$OUTDIR"
SKIP=${SKIP_BUILD:-0}
case "$WHERE" in sim) TIMEOUT=${TIMEOUT:-900} ;; *) TIMEOUT=${TIMEOUT:-180} ;; esac

RETRIES=${RETRIES:-1}

attempt() { # $1 = phase; 0 when it printed its result, 1 when it printed none
  out="$OUTDIR/$1-$(date +%H%M%S).txt"
  case "$WHERE" in
    # shellcheck disable=SC2086
    sim) SKIP_BUILD=$SKIP MODE="persist-$1" TIMEOUT=$TIMEOUT sh "$APP_DIR/scripts/run-sim.sh" $UDID >"$out" 2>&1 || true ;;
    device) SKIP_BUILD=$SKIP RUNS=1 PAUSE=0 MODE="persist-$1" TIMEOUT=$TIMEOUT sh "$APP_DIR/scripts/run-device.sh" "$UDID" >"$out" 2>&1 || true ;;
    android) SKIP_BUILD=$SKIP MODE="persist-$1" TIMEOUT=$TIMEOUT sh "$APP_DIR/scripts/run-emu.sh" >"$out" 2>&1 || true ;;
    *) echo "unknown target $WHERE" >&2; exit 1 ;;
  esac
  # The log file each script wrote (its last lines name it).
  log=$(grep -Eo '(log: |== run 1: )[^ ]+\.log' "$out" | tail -1 | sed -E 's/^(log: |== run 1: )//')
  if [ -z "$log" ] || ! grep -q 'PERSIST' "$log"; then
    echo "launch $1 failed (no result within $TIMEOUT s: the app may have gone to the background, or the phone may have been locked): $out" >&2
    tail -30 "$out" >&2
    return 1
  fi
  cp "$log" "$OUTDIR/$1-$(date +%H%M%S).log"
  if grep -q "ERROR" "$log"; then echo "launch $1 reported an error: $log" >&2; grep ERROR "$log" | head -5 >&2; exit 1; fi
  echo "$1: $log"
  SKIP=1
}

# A launch that printed no result is tried again, RETRIES times in the whole run (1), and the retry is written to
# retries.txt and printed: it is never hidden. An app that reports an error is not tried again.
launch() { # $1 = phase
  attempt "$1" && return 0
  if [ "$RETRIES" -le 0 ]; then echo "no retries left: stopping" >&2; exit 1; fi
  RETRIES=$((RETRIES - 1))
  echo "RETRY $1: the first launch printed no result ($out)" | tee -a "$OUTDIR/retries.txt" >&2
  sleep "$PAUSE"
  attempt "$1" || { echo "launch $1 failed again: stopping" >&2; exit 1; }
}

launch save
i=1
while [ $i -le "$ROUNDS" ]; do
  for k in xtr4 zustand4 xtr6 zustand6; do sleep "$PAUSE"; launch "$k"; done
  i=$((i + 1))
done
node "$APP_DIR/scripts/persist-table.mjs" "$OUTDIR"/*.log | tee "$OUTDIR/table.md"
echo "table: $OUTDIR/table.md"
