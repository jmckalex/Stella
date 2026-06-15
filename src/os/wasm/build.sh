#!/usr/bin/env bash
#
# Build the WebAssembly port of Stella.
#
# Reuses the (non-SDL) libretro backend wholesale -- compiled with
# -D__LIB_RETRO__ so that MediaFactory / FSNodeFactory route to the
# pixel-buffer + audio-queue + event-injection classes -- and replaces
# libretro.cxx with the browser glue in wasm_main.cxx.
#
# Output: web/stella.js + web/stella.wasm
#
# Requires the Emscripten SDK to be installed; either have `em++` on PATH or
# set EMSDK to point at an emsdk checkout (this script will source it).

set -euo pipefail

# --- locate things --------------------------------------------------------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"   # repo root (.../stella-7.0)
SRC="$ROOT/src"                              # == CORE_DIR in Makefile.common
OUT="$ROOT/web"
mkdir -p "$OUT"

# --- make em++ available --------------------------------------------------
# If em++ isn't already on PATH, source an emsdk checkout. Honour $EMSDK first,
# then the canonical install location, then a sibling checkout (legacy layout).
if ! command -v em++ >/dev/null 2>&1; then
  for EMSDK_DIR in "${EMSDK:-}" "$HOME/Applications/emsdk" "$ROOT/../emsdk"; do
    if [ -n "$EMSDK_DIR" ] && [ -f "$EMSDK_DIR/emsdk_env.sh" ]; then
      # shellcheck disable=SC1091
      source "$EMSDK_DIR/emsdk_env.sh" >/dev/null 2>&1
      break
    fi
  done
fi
command -v em++ >/dev/null 2>&1 || {
  echo "error: em++ not found. Install the Emscripten SDK or set EMSDK." >&2
  exit 1
}
echo "Using $(em++ --version | head -1)"

# --- derive the source list from the libretro Makefile.common -------------
# This keeps the WASM build in lock-step with the maintained source manifest:
# we take exactly what libretro compiles, drop its frontend (libretro.cxx),
# and add our own (wasm_main.cxx).
MKCOMMON="$SRC/os/libretro/Makefile.common"
SOURCES=$(
  sed -n '/^SOURCES_CXX *:=/,/^SOURCES_C *:=/p' "$MKCOMMON" \
    | grep -oE '\$\(CORE_DIR\)/[^ \\]+\.cxx' \
    | sed "s|\$(CORE_DIR)|$SRC|g" \
    | grep -v '/os/libretro/libretro\.cxx$'
)
SOURCES="$SOURCES $SCRIPT_DIR/wasm_main.cxx"

# --- include paths (mirror Makefile.common INCFLAGS) ----------------------
INCS=(
  -I"$SRC"
  -I"$SRC/os/libretro"
  -I"$SRC/emucore"
  -I"$SRC/emucore/elf"
  -I"$SRC/emucore/tia"
  -I"$SRC/common"
  -I"$SRC/common/audio"
  -I"$SRC/common/tv_filters"
  -I"$SRC/common/repository/sqlite"
  -I"$SRC/lib/json"
  -I"$SRC/lib/httplib"
  -I"$SRC/lib/sqlite"
)

# --- flags ----------------------------------------------------------------
# Match the libretro build's language flags; keep exceptions ON because the
# core uses try/catch internally (e.g. reporting bad ROMs from createConsole).
CXXFLAGS=(
  -std=c++20
  -fno-rtti
  -fexceptions
  -O3
  -D__LIB_RETRO__
  -DSOUND_SUPPORT
  -DGIT_VERSION='""'
  -Wno-deprecated-declarations
)

# Release build by default; set DEBUG=1 for Emscripten runtime sanity checks.
ASSERTIONS=0
[ -n "${DEBUG:-}" ] && ASSERTIONS=1

# Functions callable from JavaScript (see web/stella.js).
EXPORTS='["_stella_load_rom","_stella_run_frame","_stella_reset",'
EXPORTS+='"_stella_video_ready","_stella_frame_buffer","_stella_frame_width","_stella_frame_height",'
EXPORTS+='"_stella_aspect","_stella_fps","_stella_is_ntsc",'
EXPORTS+='"_stella_audio_buffer","_stella_audio_samples","_stella_sample_rate",'
EXPORTS+='"_stella_set_input","_stella_set_paddle",'
EXPORTS+='"_stella_set_console_format","_stella_set_stereo","_stella_set_filter","_stella_set_phosphor","_stella_set_crop",'
EXPORTS+='"_stella_uses_paddles","_stella_rom_md5","_stella_force_controllers","_stella_debug_pin","_stella_debug_paddle","_stella_debug_swchb",'
EXPORTS+='"_malloc","_free"]'

LINKFLAGS=(
  -fexceptions
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sEXPORT_NAME=createStellaModule
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=67108864
  -sEXPORTED_FUNCTIONS="$EXPORTS"
  -sEXPORTED_RUNTIME_METHODS='["ccall","cwrap","HEAPU8","HEAP16","HEAPU32"]'
  -sEXIT_RUNTIME=0
  -sASSERTIONS="$ASSERTIONS"
  --closure=0
)

# --- incremental compile to object files, then link -----------------------
# Each .cxx -> a cached .o under build/wasm; recompiled only when the source
# is newer.  This makes link-flag-only iterations near-instant.
OBJDIR="$ROOT/build/wasm"
mkdir -p "$OBJDIR"

ntotal=$(echo "$SOURCES" | wc -w | tr -d ' ')
echo "Compiling/caching $ntotal translation units (-> $OBJDIR)..."

OBJS=()
ncompiled=0
for src in $SOURCES; do
  # Flatten path into a unique object name.
  obj="$OBJDIR/$(echo "${src#$SRC/}" | tr '/' '_').o"
  OBJS+=("$obj")
  # Recompiled when the source is newer than its object (delete build/wasm to
  # force a clean rebuild after changing CXXFLAGS/INCS).
  if [ ! -f "$obj" ] || [ "$src" -nt "$obj" ]; then
    em++ "${CXXFLAGS[@]}" "${INCS[@]}" -c "$src" -o "$obj"
    ncompiled=$((ncompiled+1))
  fi
done
echo "Compiled $ncompiled (cached $((ntotal-ncompiled))). Linking..."

em++ "${OBJS[@]}" "${LINKFLAGS[@]}" -o "$OUT/stella.js"

echo "Build complete -> $OUT/stella.js + $OUT/stella.wasm"
