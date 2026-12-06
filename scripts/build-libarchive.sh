#!/usr/bin/env bash
# Builds a minimal, self-contained static bsdtar from libarchive (BSD-2-Clause)
# for RAR/RAR5 read-only listing and extraction.
#
# Usage:
#   ./scripts/build-libarchive.sh [output_dir] [sources_dir]
#
# Outputs:
#   <output_dir>/bsdtar (or bsdtar.exe on Windows/MSYS2)
#   <sources_dir>/libarchive-3.8.11.tar.xz (if sources_dir is provided)

set -euo pipefail

LIBARCHIVE_VERSION="3.8.11"
LIBARCHIVE_URL="https://github.com/libarchive/libarchive/releases/download/v${LIBARCHIVE_VERSION}/libarchive-${LIBARCHIVE_VERSION}.tar.xz"
LIBARCHIVE_SHA256="a3dc0872b1b39da34dc18ef1b944f0f11ffd37425d70ae04be679279f1cf43d2"

OUT_DIR="${1:-$(pwd)/apps/desktop/src-tauri/resources/bin}"
SOURCES_DIR="${2:-}"
WORK_DIR="/tmp/editfiles-libarchive-build"
rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT
export SOURCE_DATE_EPOCH=1700000000

mkdir -p "$OUT_DIR"

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

TARBALL="$WORK_DIR/libarchive-${LIBARCHIVE_VERSION}.tar.xz"
echo "Downloading libarchive ${LIBARCHIVE_VERSION}..."
curl -fsSL "$LIBARCHIVE_URL" -o "$TARBALL"
ACTUAL_SHA="$(sha256_file "$TARBALL")"
if [[ "$ACTUAL_SHA" != "$LIBARCHIVE_SHA256" ]]; then
  echo "SHA-256 mismatch for libarchive: expected $LIBARCHIVE_SHA256, got $ACTUAL_SHA" >&2
  exit 1
fi

if [[ -n "$SOURCES_DIR" ]]; then
  mkdir -p "$SOURCES_DIR"
  cp "$TARBALL" "$SOURCES_DIR/"
fi

tar -xf "$TARBALL" -C "$WORK_DIR"
SRC_DIR="$WORK_DIR/libarchive-${LIBARCHIVE_VERSION}"
BUILD_DIR="$WORK_DIR/build"

CMAKE_ARGS=(
  -S "$SRC_DIR"
  -B "$BUILD_DIR"
  -DCMAKE_BUILD_TYPE=Release
  -DBUILD_SHARED_LIBS=OFF
  -DBUILD_TESTING=OFF
  -DENABLE_TEST=OFF
  -DENABLE_TAR=ON
  -DENABLE_TAR_SHARED=OFF
  -DENABLE_CAT=OFF
  -DENABLE_CPIO=OFF
  -DENABLE_UNZIP=OFF
  -DENABLE_ZLIB=ON
  -DENABLE_BZip2=OFF
  -DENABLE_LIBB2=OFF
  -DENABLE_LZ4=OFF
  -DENABLE_LZO=OFF
  -DENABLE_LZMA=OFF
  -DENABLE_ZSTD=OFF
  -DENABLE_OPENSSL=OFF
  -DENABLE_MBEDTLS=OFF
  -DENABLE_NETTLE=OFF
  -DENABLE_CNG=OFF
  -DENABLE_ICONV=ON
  -DENABLE_LIBXML2=OFF
  -DENABLE_EXPAT=OFF
  -DENABLE_PCREPOSIX=OFF
  -DENABLE_PCRE2POSIX=OFF
  -DENABLE_LIBGCC=OFF
  -DENABLE_ACL=OFF
  -DENABLE_XATTR=OFF
  -DENABLE_WERROR=OFF
)

if [[ "$(uname -s)" == "Darwin" ]]; then
  SDK_PATH="$(xcrun --show-sdk-path)"
  CMAKE_ARGS+=(
    -DCMAKE_OSX_ARCHITECTURES=arm64
    -DCMAKE_OSX_DEPLOYMENT_TARGET=14.4
    -DCMAKE_OSX_SYSROOT="$SDK_PATH"
    -DCMAKE_IGNORE_PREFIX_PATH="/opt/homebrew;/usr/local"
    -DZLIB_LIBRARY="$SDK_PATH/usr/lib/libz.tbd"
    -DZLIB_INCLUDE_DIR="$SDK_PATH/usr/include"
  )
fi

if command -v ninja >/dev/null 2>&1; then
  CMAKE_ARGS+=(-G Ninja)
fi

cmake "${CMAKE_ARGS[@]}"
cmake --build "$BUILD_DIR" --target bsdtar --config Release

BIN_NAME="bsdtar"
BUILT_BIN="$BUILD_DIR/bin/bsdtar"
if [[ ! -f "$BUILT_BIN" && -f "$BUILD_DIR/bin/Release/bsdtar.exe" ]]; then
  BIN_NAME="bsdtar.exe"
  BUILT_BIN="$BUILD_DIR/bin/Release/bsdtar.exe"
elif [[ ! -f "$BUILT_BIN" && -f "$BUILD_DIR/bin/bsdtar.exe" ]]; then
  BIN_NAME="bsdtar.exe"
  BUILT_BIN="$BUILD_DIR/bin/bsdtar.exe"
fi

if [[ ! -f "$BUILT_BIN" ]]; then
  echo "Built bsdtar binary not found under $BUILD_DIR/bin" >&2
  exit 1
fi

DEST="$OUT_DIR/$BIN_NAME"
cp "$BUILT_BIN" "$DEST"
if [[ "$(uname -s)" == "Darwin" ]]; then
  strip -x "$DEST" || true
  chmod 0755 "$DEST"
  ARCHES="$(lipo -archs "$DEST")"
  if [[ "$ARCHES" != "arm64" ]]; then
    echo "Expected arm64 bsdtar, got: $ARCHES" >&2
    exit 1
  fi
  if otool -L "$DEST" | grep -E '/opt/homebrew/|/usr/local/'; then
    echo "bsdtar links a non-system library!" >&2
    exit 1
  fi
fi

"$DEST" --version
echo "Built: $DEST ($(du -h "$DEST" | awk '{print $1}'), sha256=$(sha256_file "$DEST"))"
