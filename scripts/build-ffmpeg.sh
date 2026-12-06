#!/usr/bin/env bash
# Builds a minimal, GPL-3.0-or-later FFmpeg 7.1.6 static binary with ZERO nonfree
# components, ZERO network protocols, and ZERO ffplay/ffprobe bloat.
#
# Usage:
#   ./scripts/build-ffmpeg.sh [output_dir] [sources_dir]
#
# Outputs:
#   <output_dir>/ffmpeg (or ffmpeg.exe on Windows/MSYS2)
#   <sources_dir>/* (pinned source tarballs for GPL-3.0 §6 corresponding source)

set -euo pipefail

FFMPEG_VERSION="7.1.6"
FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"
FFMPEG_SHA256="d1406dea139dba8b99409d78222272fe25fe30cc5dad7e11c70874f45e4ed17f"

X264_COMMIT="b35605ace3ddf7c1a5d67a2eb553f034aef41d55"
X264_URL="https://code.videolan.org/videolan/x264/-/archive/${X264_COMMIT}/x264-${X264_COMMIT}.tar.bz2"
X264_SHA256="6eeb82934e69fd51e043bd8c5b0d152839638d1ce7aa4eea65a3fedcf83ff224"

LIBVPX_VERSION="1.17.0"
LIBVPX_URL="https://github.com/webmproject/libvpx/archive/refs/tags/v${LIBVPX_VERSION}.tar.gz"
LIBVPX_SHA256="1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a"

OPUS_VERSION="1.5.2"
OPUS_URL="https://github.com/xiph/opus/releases/download/v${OPUS_VERSION}/opus-${OPUS_VERSION}.tar.gz"
OPUS_SHA256="65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1"

LAME_VERSION="3.100"
LAME_URL="https://downloads.sourceforge.net/project/lame/lame/${LAME_VERSION}/lame-${LAME_VERSION}.tar.gz"
LAME_SHA256="ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e"

OUT_DIR="${1:-$(pwd)/apps/desktop/src-tauri/resources/bin}"
SOURCES_DIR="${2:-}"
# Use a fixed build path + SOURCE_DATE_EPOCH so binaries do not embed random temp paths.
WORK_DIR="/tmp/editfiles-ffmpeg-build"
rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1700000000}"

PREFIX="$WORK_DIR/prefix"
SRC_CACHE="$WORK_DIR/sources"
mkdir -p "$OUT_DIR" "$PREFIX/lib/pkgconfig" "$SRC_CACHE"

NPROC="$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 4)"
OS_NAME="$(uname -s)"

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

fetch_and_verify() {
  local name="$1" url="$2" expected="$3" dest="$4"
  echo "Downloading ${name}..."
  curl -fsSL -L "$url" -o "$dest"
  local actual
  actual="$(sha256_file "$dest")"
  if [[ "$expected" != "VERIFY_FIRST" && "$actual" != "$expected" ]]; then
    echo "SHA-256 mismatch for ${name}: expected ${expected}, got ${actual}" >&2
    exit 1
  fi
  echo "  ${name} sha256=${actual}"
  if [[ -n "$SOURCES_DIR" ]]; then
    mkdir -p "$SOURCES_DIR"
    cp "$dest" "$SOURCES_DIR/"
  fi
}

# Provide a minimal self-contained pkg-config shim if pkg-config/pkgconf is absent.
ensure_pkg_config() {
  if command -v pkg-config >/dev/null 2>&1; then
    export PKG_CONFIG="pkg-config"
    return
  fi
  if command -v pkgconf >/dev/null 2>&1; then
    export PKG_CONFIG="pkgconf"
    return
  fi
  local shim="$WORK_DIR/pkg-config"
  cat > "$shim" <<'PY'
#!/usr/bin/env python3
import os, re, sys
from pathlib import Path

args = sys.argv[1:]
if "--version" in args:
    print("0.29.2")
    sys.exit(0)

static_mode = "--static" in args
want_cflags = "--cflags" in args
want_libs = "--libs" in args
want_exists = "--exists" in args
want_modversion = "--modversion" in args
var_req = None
for a in args:
    if a.startswith("--variable="):
        var_req = a.split("=", 1)[1]

pkgs = []
i = 0
while i < len(args):
    a = args[i]
    if a.startswith("-"):
        i += 1
        continue
    if a in (">=", "<=", "=", ">", "<") and i + 1 < len(args):
        i += 2
        continue
    pkgs.append(a)
    i += 1

search_dirs = [Path(p) for p in os.environ.get("PKG_CONFIG_PATH", "").split(":") if p]

def load_pc(name):
    for d in search_dirs:
        p = d / f"{name}.pc"
        if p.is_file():
            vars_map = {}
            fields = {}
            for line in p.read_text().splitlines():
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                if "=" in line and (":" not in line or line.index("=") < line.index(":")):
                    k, v = line.split("=", 1)
                    vars_map[k.strip()] = v.strip()
                elif ":" in line:
                    k, v = line.split(":", 1)
                    fields[k.strip()] = v.strip()
            def expand(val):
                for _ in range(8):
                    nxt = re.sub(r"\$\{([^}]+)\}", lambda m: vars_map.get(m.group(1), ""), val)
                    if nxt == val:
                        break
                    val = nxt
                return val
            for k in list(vars_map):
                vars_map[k] = expand(vars_map[k])
            for k in list(fields):
                fields[k] = expand(fields[k])
            return vars_map, fields
    return None

out = []
for pkg in pkgs:
    res = load_pc(pkg)
    if res is None:
        sys.exit(1)
    vars_map, fields = res
    if var_req is not None:
        print(vars_map.get(var_req, ""))
        sys.exit(0)
    if want_modversion:
        print(fields.get("Version", "0"))
        sys.exit(0)
    if want_cflags:
        if fields.get("Cflags"):
            out.append(fields["Cflags"])
    if want_libs:
        if fields.get("Libs"):
            out.append(fields["Libs"])
        if static_mode and fields.get("Libs.private"):
            out.append(fields["Libs.private"])

if want_exists and not (want_cflags or want_libs):
    sys.exit(0)
print(" ".join(out))
PY
  chmod 0755 "$shim"
  export PKG_CONFIG="$shim"
}

ensure_pkg_config
export PKG_CONFIG_PATH="$PREFIX/lib/pkgconfig"

if [[ "$OS_NAME" == "Darwin" ]]; then
  export MACOSX_DEPLOYMENT_TARGET="14.4"
  SDK_PATH="$(xcrun --show-sdk-path)"
  export CC="clang"
  export CXX="clang++"
  export CFLAGS="-arch arm64 -mmacosx-version-min=14.4 -isysroot $SDK_PATH -ffile-prefix-map=$WORK_DIR=/build -O2"
  export CXXFLAGS="$CFLAGS"
  export LDFLAGS="-arch arm64 -mmacosx-version-min=14.4 -isysroot $SDK_PATH"
else
  export CFLAGS="-ffile-prefix-map=$WORK_DIR=/build -O2"
  export CXXFLAGS="$CFLAGS"
fi

# 1. Fetch & verify all sources
fetch_and_verify "x264" "$X264_URL" "$X264_SHA256" "$SRC_CACHE/x264-${X264_COMMIT}.tar.bz2"
fetch_and_verify "libvpx" "$LIBVPX_URL" "$LIBVPX_SHA256" "$SRC_CACHE/libvpx-${LIBVPX_VERSION}.tar.gz"
fetch_and_verify "opus" "$OPUS_URL" "$OPUS_SHA256" "$SRC_CACHE/opus-${OPUS_VERSION}.tar.gz"
fetch_and_verify "lame" "$LAME_URL" "$LAME_SHA256" "$SRC_CACHE/lame-${LAME_VERSION}.tar.gz"
fetch_and_verify "ffmpeg" "$FFMPEG_URL" "$FFMPEG_SHA256" "$SRC_CACHE/ffmpeg-${FFMPEG_VERSION}.tar.xz"

# 2. Build x264 (GPL-2.0-or-later, static)
echo "Building x264..."
tar -xf "$SRC_CACHE/x264-${X264_COMMIT}.tar.bz2" -C "$WORK_DIR"
(
  cd "$WORK_DIR/x264-${X264_COMMIT}"
  X264_FLAGS=(
    --prefix="$PREFIX"
    --enable-static
    --disable-cli
    --disable-opencl
    --disable-avs
    --disable-swscale
    --disable-lavf
    --disable-ffms
    --disable-gpac
    --disable-lsmash
    --enable-pic
  )
  ./configure "${X264_FLAGS[@]}"
  make -j"$NPROC"
  make install
)

# 3. Build libvpx (BSD-3-Clause, static, VP9 only)
echo "Building libvpx..."
tar -xf "$SRC_CACHE/libvpx-${LIBVPX_VERSION}.tar.gz" -C "$WORK_DIR"
(
  cd "$WORK_DIR/libvpx-${LIBVPX_VERSION}"
  VPX_FLAGS=(
    --prefix="$PREFIX"
    --enable-static
    --disable-shared
    --disable-examples
    --disable-tools
    --disable-docs
    --disable-unit-tests
    --disable-vp8
    --enable-vp9
    --enable-pic
  )
  if [[ "$OS_NAME" == "Darwin" ]]; then
    VPX_FLAGS+=(--target=arm64-darwin23-gcc)
  fi
  ./configure "${VPX_FLAGS[@]}"
  make -j"$NPROC"
  make install
)

# 4. Build opus (BSD-3-Clause, static)
echo "Building opus..."
tar -xf "$SRC_CACHE/opus-${OPUS_VERSION}.tar.gz" -C "$WORK_DIR"
(
  cd "$WORK_DIR/opus-${OPUS_VERSION}"
  ./configure \
    --prefix="$PREFIX" \
    --enable-static \
    --disable-shared \
    --disable-doc \
    --disable-extra-programs \
    --with-pic
  make -j"$NPROC"
  make install
)

# 5. Build lame (LGPL-2.0-or-later, static)
echo "Building lame..."
tar -xf "$SRC_CACHE/lame-${LAME_VERSION}.tar.gz" -C "$WORK_DIR"
(
  cd "$WORK_DIR/lame-${LAME_VERSION}"
  ./configure \
    --prefix="$PREFIX" \
    --enable-static \
    --disable-shared \
    --disable-frontend \
    --disable-decoder \
    --disable-gtktest \
    --with-pic
  make -j"$NPROC"
  make install
)

# 6. Build minimal GPL-3.0-or-later FFmpeg (NO --enable-nonfree, NO network, NO ffplay/ffprobe)
echo "Building minimal GPL FFmpeg ${FFMPEG_VERSION}..."
tar -xf "$SRC_CACHE/ffmpeg-${FFMPEG_VERSION}.tar.xz" -C "$WORK_DIR"
(
  cd "$WORK_DIR/ffmpeg-${FFMPEG_VERSION}"
  FFMPEG_FLAGS=(
    --prefix="$PREFIX"
    --pkg-config="$PKG_CONFIG"
    --pkg-config-flags="--static"
    --extra-cflags="-I$PREFIX/include ${CFLAGS:-}"
    --extra-ldflags="-L$PREFIX/lib ${LDFLAGS:-}"
    --enable-gpl
    --enable-version3
    --disable-nonfree
    --disable-shared
    --enable-static
    --disable-doc
    --disable-debug
    --disable-autodetect
    --disable-ffplay
    --disable-ffprobe
    --disable-network
    --disable-everything
    --enable-zlib
    --disable-bzlib
    --disable-iconv
    --enable-libx264
    --enable-libvpx
    --enable-libopus
    --enable-libmp3lame
    --enable-protocol=file,pipe
    --enable-demuxer=mov,matroska,avi,asf,flv,mpegps,mpegts,mpegvideo,mp3,wav,ogg,flac,aiff,aac,image2,gif,rawvideo,pcm_s16le
    --enable-muxer=mp4,mov,webm,matroska,mp3,wav,ipod,adts,gif,image2,s16le
    --enable-parser=h264,hevc,vp8,vp9,av1,mpeg4video,mpegvideo,mpegaudio,aac,opus,vorbis,flac
    --enable-decoder=h264,hevc,vp8,vp9,av1,mpeg1video,mpeg2video,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,wmv1,wmv2,wmv3,vc1,flv,mjpeg,png,gif,aac,mp3,mp3float,opus,vorbis,flac,alac,wmav1,wmav2,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_f32le,pcm_u8
    --enable-encoder=libx264,libvpx_vp9,aac,libopus,libmp3lame,pcm_s16le,mjpeg,png,gif
    --enable-bsf=h264_mp4toannexb,hevc_mp4toannexb,aac_adtstoasc,extract_extradata
    --enable-filter=crop,scale,transpose,hflip,vflip,setsar,setpts,atempo,fps,tile,split,palettegen,paletteuse,aresample,aformat,format,null,anull
  )
  if [[ "$OS_NAME" == "Darwin" ]]; then
    FFMPEG_FLAGS+=(--arch=arm64 --enable-neon --enable-pthreads)
  else
    FFMPEG_FLAGS+=(--enable-pthreads)
  fi
  ./configure "${FFMPEG_FLAGS[@]}"
  make -j"$NPROC"
  make install
)

BIN_NAME="ffmpeg"
BUILT_BIN="$PREFIX/bin/ffmpeg"
if [[ ! -f "$BUILT_BIN" && -f "$PREFIX/bin/ffmpeg.exe" ]]; then
  BIN_NAME="ffmpeg.exe"
  BUILT_BIN="$PREFIX/bin/ffmpeg.exe"
fi

DEST="$OUT_DIR/$BIN_NAME"
cp "$BUILT_BIN" "$DEST"
if [[ "$OS_NAME" == "Darwin" ]]; then
  strip -x "$DEST" || true
  chmod 0755 "$DEST"
  ARCHES="$(lipo -archs "$DEST")"
  if [[ "$ARCHES" != "arm64" ]]; then
    echo "Expected arm64 ffmpeg, got: $ARCHES" >&2
    exit 1
  fi
  if otool -L "$DEST" | grep -E '/opt/homebrew/|/usr/local/'; then
    echo "ffmpeg links a non-system library!" >&2
    exit 1
  fi
fi

LICENSE_OUT="$("$DEST" -L 2>&1)"
echo "$LICENSE_OUT"
if echo "$LICENSE_OUT" | grep -qiE -- '--enable-nonfree|has nonfree parts|not legally redistributable'; then
  echo "ERROR: Built ffmpeg still reports nonfree!" >&2
  exit 1
fi
if ! echo "$LICENSE_OUT" | grep -qi 'GNU General Public License'; then
  echo "ERROR: Built ffmpeg did not report GPL license!" >&2
  exit 1
fi

echo "Built: $DEST ($(du -h "$DEST" | awk '{print $1}'), sha256=$(sha256_file "$DEST"))"
