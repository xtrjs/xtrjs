#!/bin/sh
# Repeats, N times on a real iPhone, what preceded the save launch that stopped on 2026-12-17: uninstall the app, install
# it again (so xtr-store, Documents/mmkv and the rest of the container do not exist), then launch MODE=persist-save with a
# limit of LIMIT seconds. The save phase prints a `STEP <ms> <what>` line before each of its steps (store/persist.ts),
# so a launch that stops says where it was. On a launch past the limit, or without END, it saves the console, the last
# step, the app's processes and the listing of its data container next to the logs, and stops (KEEP_GOING=1 goes on).
# Builds nothing: build and install once with scripts/run-device.sh (or run-persist.sh) first.
#
#   sh scripts/repeat-save-device.sh <UDID> [N=20]
#
# LIMIT=60 seconds per launch (the save launch takes about 10 s on an iPhone 16); PAUSE=5 seconds between launches.
# The phone must stay unlocked, with the app in front: run-device.sh's own conditions.
set -eu
APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
UDID=${1:?usage: sh scripts/repeat-save-device.sh <UDID> [N]}
N=${2:-20}
LIMIT=${LIMIT:-60}
PAUSE=${PAUSE:-5}
BUNDLE_ID=dev.xtrjs.bench
APP="$APP_DIR/ios/build-device/Build/Products/Release-iphoneos/RnBench.app"
OUT="$APP_DIR/build-persist/$(date +%Y%m%d-%H%M%S)-repeat-save"
mkdir -p "$OUT"
[ -d "$APP" ] || { echo "no $APP: build it with scripts/run-device.sh first" >&2; exit 1; }

stopped=0
i=1
while [ $i -le "$N" ]; do
  xcrun devicectl device uninstall app --device "$UDID" "$BUNDLE_ID" >"$OUT/$i-uninstall.txt" 2>&1 || true
  xcrun devicectl device install app --device "$UDID" "$APP" >"$OUT/$i-install.txt" 2>&1
  RAW="$OUT/$i-console.log"
  start=$(date +%s)
  xcrun devicectl device process launch --device "$UDID" --terminate-existing --console -- "$BUNDLE_ID" -mode persist-save >"$RAW" 2>&1 &
  PID=$!
  while [ $(( $(date +%s) - start )) -lt "$LIMIT" ] && kill -0 $PID 2>/dev/null && ! grep -q '^\[XTR_BENCH\] \(END\|ERROR\)' "$RAW"; do
    sleep 1
  done
  secs=$(( $(date +%s) - start ))
  last=$(grep -a '^\[XTR_BENCH\] STEP ' "$RAW" | tail -1 || true)
  if grep -q '^\[XTR_BENCH\] END' "$RAW"; then
    echo "launch $i: END in $secs s"
  else
    stopped=$((stopped + 1))
    echo "launch $i: STOPPED after $secs s; last step: ${last:-(none)}" | tee "$OUT/$i-stopped.txt"
    # While the app still lives: is it running, and what is on disk (dates included).
    xcrun devicectl device info processes --device "$UDID" >"$OUT/$i-processes.txt" 2>&1 || true
    xcrun devicectl device info files --device "$UDID" --domain-type appDataContainer --domain-identifier "$BUNDLE_ID" >"$OUT/$i-files.txt" 2>&1 || true
    grep -i rnbench "$OUT/$i-processes.txt" >>"$OUT/$i-stopped.txt" || echo "(no RnBench process listed)" >>"$OUT/$i-stopped.txt"
  fi
  kill $PID 2>/dev/null || true
  wait $PID 2>/dev/null || true
  if [ "$stopped" -gt 0 ] && [ "${KEEP_GOING:-0}" != 1 ]; then break; fi
  i=$((i + 1))
  [ $i -le "$N" ] && sleep "$PAUSE"
done
echo "$((i > N ? N : i)) launches, $stopped stopped; logs in $OUT"
[ "$stopped" -eq 0 ]
