#!/bin/bash
# Writes a Rust-free libxtr_app.a (xtr_stub.c): it only needs Xcode's clang.
#   xtr-stub.sh <output.a> <iphoneos|iphonesimulator> <minimum iOS version> <arch>...
set -euo pipefail
OUT="$1"
SDK="$2"
MIN="$3"
shift 3
# The stub and the ABI are shared with Android (the package's cpp/).
CPP="$(cd "$(dirname "${BASH_SOURCE[0]}")/../cpp" && pwd)"
case "$SDK" in
  iphoneos) VERSION_FLAG="-miphoneos-version-min=$MIN" ;;
  iphonesimulator) VERSION_FLAG="-mios-simulator-version-min=$MIN" ;;
  *) echo "error: XTR: unsupported SDK '$SDK' (iphoneos or iphonesimulator)" >&2; exit 1 ;;
esac
ARCH_FLAGS=()
for a in "$@"; do ARCH_FLAGS+=(-arch "$a"); done
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
xcrun --sdk "$SDK" clang -c "$CPP/stub/xtr_stub.c" -I "$CPP" -o "$TMP/xtr_stub.o" "${ARCH_FLAGS[@]}" "$VERSION_FLAG"
# ZERO_AR_DATE: the same stub produces the same file (it does not force a relink).
ZERO_AR_DATE=1 xcrun libtool -static -no_warning_for_no_symbols -o "$TMP/libxtr_app.a" "$TMP/xtr_stub.o"
mkdir -p "$(dirname "$OUT")"
mv -f "$TMP/libxtr_app.a" "$OUT"
