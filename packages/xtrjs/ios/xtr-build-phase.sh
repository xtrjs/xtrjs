#!/bin/bash
# XTR Xcode build phase. It is run by the Xtr pod (CocoaPods, script_phase before compiling) or by the
# app target (SwiftPM: added by the autolinking plugin, spm/plugin.cjs). It writes
# libxtr_app.a into CONFIGURATION_BUILD_DIR, which XtrLink.m links:
#   - Debug (or XTR_BUILD=never): a Rust-free stub (only Xcode's clang); the app uses JavaScript.
#   - Release (or XTR_BUILD=always): the app's *.xtr.ts files compiled to Rust for this build's SDK and
#     architectures. Without Rust, it fails with a message that explains how to fix it. Without any
#     *.xtr.ts file, the stub (no Rust needed).
# XTR_BUILD (always | never | auto) is read from the environment or from ios/.xcode.env(.local).
set -euo pipefail

XTR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The app's ios/ folder: the Podfile's (CocoaPods) or the project's (SwiftPM, app target phase).
if [ -n "${PODFILE_DIR:-}" ]; then
  IOS_DIR="$PODFILE_DIR"
elif [ -n "${PODS_ROOT:-}" ]; then
  IOS_DIR="$PODS_ROOT/.."
else
  IOS_DIR="${SRCROOT:-$PWD}"
fi

# The same environment as React Native's phases (NODE_BINARY and, optionally, XTR_BUILD). A
# broken .xcode.env must not stop the build: -e and -u are relaxed while reading it.
set +eu
[ -f "$IOS_DIR/.xcode.env" ] && . "$IOS_DIR/.xcode.env"
[ -f "$IOS_DIR/.xcode.env.local" ] && . "$IOS_DIR/.xcode.env.local"
set -eu

# App root: the first folder with a package.json going up from ios/ (or XTR_PROJECT_ROOT).
APP_ROOT="${XTR_PROJECT_ROOT:-}"
if [ -z "$APP_ROOT" ]; then
  APP_ROOT="$(cd "$IOS_DIR" && pwd)"
  while [ "$APP_ROOT" != "/" ] && [ ! -f "$APP_ROOT/package.json" ]; do APP_ROOT="$(dirname "$APP_ROOT")"; done
fi

OUT_DIR="${XTR_LIB_DIR:-${CONFIGURATION_BUILD_DIR:?CONFIGURATION_BUILD_DIR is not set: run this from an Xcode build phase}}"
LIB="$OUT_DIR/libxtr_app.a"
SDK="${PLATFORM_NAME:?PLATFORM_NAME is not set}"
ARCHS="${ARCHS:-arm64}"
MIN_IOS="${IPHONEOS_DEPLOYMENT_TARGET:-15.1}"
CONFIGURATION="${CONFIGURATION:-Release}"

MODE="${XTR_BUILD:-auto}"
case "$MODE" in
  always | never | auto) ;;
  *) echo "error: XTR: XTR_BUILD must be always, never or auto (it is '$MODE')"; exit 1 ;;
esac
if [ "$MODE" = auto ]; then
# Like React Native: *Debug* configurations load the bundle from Metro and do not need the native code.
  if [[ "$CONFIGURATION" == *Debug* ]]; then MODE=never; else MODE=always; fi
fi

mkdir -p "$OUT_DIR"

if [ "$MODE" = never ]; then
  KEY="stub $SDK $MIN_IOS $ARCHS"
  if [ -f "$LIB" ] && [ "$(cat "$LIB.xtr" 2>/dev/null || true)" = "$KEY" ]; then
    echo "XTR: $CONFIGURATION build without native code (stub up to date); *.xtr.ts files run as JavaScript."
    exit 0
  fi
  # shellcheck disable=SC2086
  bash "$XTR_DIR/ios/xtr-stub.sh" "$LIB" "$SDK" "$MIN_IOS" $ARCHS
  echo "$KEY" > "$LIB.xtr"
  echo "XTR: $CONFIGURATION build without native code (XTR_BUILD=${XTR_BUILD:-auto}); *.xtr.ts files run as JavaScript. Set XTR_BUILD=always to compile them in this configuration."
  exit 0
fi

# ---- Native build: Node (the one from React Native's phases) and cargo (rustup installs it in ~/.cargo/bin).
NODE="${NODE_BINARY:-}"
[ -n "$NODE" ] || NODE="$(command -v node || true)"
if [ -z "$NODE" ] || ! [ -x "$(command -v "$NODE" || true)" ]; then
  echo "error: XTR: Node.js was not found. Set NODE_BINARY in ios/.xcode.env.local, for example: echo \"export NODE_BINARY=\$(command -v node)\" > ios/.xcode.env.local"
  exit 1
fi
# The CLI looks for cargo (on the PATH, which here includes ${CARGO_HOME:-~/.cargo}/bin): with no *.xtr.ts files
# it writes the stub and Rust is not needed; if there are files and cargo is missing, it fails explaining how to fix it.
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"

CLI="$XTR_DIR/src/cli.js"
[ -f "$CLI" ] || CLI="$XTR_DIR/src/cli.ts"
rm -f "$LIB.xtr"
exec "$NODE" "$CLI" build --project "$APP_ROOT" --sdk "$SDK" --archs "$ARCHS" --min-ios "$MIN_IOS" --lib-out "$LIB" --configuration "$CONFIGURATION" --format xcode
