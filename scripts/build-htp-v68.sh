#!/bin/bash
# Builds the experimental HVX-only Hexagon v68 skel (libggml-htp-v68.so) from the patched llama.rn
# sources in node_modules, and drops it next to the prebuilt v73+ skels so that llama.rn's Gradle
# task (syncRNLlamaHtpAssets) packages it into assets/ggml-hexagon/.
#
# llama.rn's npm package ships prebuilt skels for v73 and newer but none for v68/v69 (Snapdragon
# 888 / 8 Gen 1), and it does not ship its own scripts/ directory, so this script reproduces the
# part of llama.rn's scripts/build-hexagon-htp.sh that a single DSP version needs.
#
# Needs: HEXAGON_SDK_ROOT and HEXAGON_TOOLS_ROOT (the setup-hexagon-sdk action exports them),
# cmake, ninja or make, and `yarn install` already done (patch-package applies the v68 changes).
set -euo pipefail

ROOT_DIR="$(pwd)"
LLAMA_RN="${LLAMA_RN_DIR:-${ROOT_DIR}/node_modules/llama.rn}"
HTP_SOURCE_DIR="${LLAMA_RN}/vendor/llama.cpp/ggml/src/ggml-hexagon/htp"
HTP_OUTPUT_DIR="${LLAMA_RN}/bin/arm64-v8a"
BUILD_DIR="${RUNNER_TEMP:-/tmp}/htp-v68-build"
STAGE_DIR="${RUNNER_TEMP:-/tmp}/htp-v68-stage"
DSP_VERSION="v68"
# HTP_V68_DEBUG=1 builds the skel with HTP debug output (DSP-side FARF logs, visible under logcat tag
# "adsprpc"). Bigger and slower: for bring-up only.
HTP_V68_DEBUG_FLAG=OFF
if [ "${HTP_V68_DEBUG:-0}" = "1" ]; then HTP_V68_DEBUG_FLAG=ON; echo "HTP debug output: ON"; fi
PREBUILT_DIR="toolv21_v68"

: "${HEXAGON_SDK_ROOT:?HEXAGON_SDK_ROOT is not set}"
: "${HEXAGON_TOOLS_ROOT:?HEXAGON_TOOLS_ROOT is not set}"

if [ ! -f "${HTP_SOURCE_DIR}/cmake-toolchain.cmake" ]; then
    echo "::error::${HTP_SOURCE_DIR} not found (is llama.rn installed?)"
    exit 1
fi
# The patched toolchain file builds v68 without -mhmx. If it does not mention it, the llama.rn patch
# with the v68 changes was not applied and the build would fail in confusing ways.
if ! grep -q "HTP_HAS_HMX" "${HTP_SOURCE_DIR}/CMakeLists.txt"; then
    echo "::error::The llama.rn patch with the Hexagon v68 changes is not applied (HTP_HAS_HMX missing)."
    exit 1
fi
# Never create bin/arm64-v8a here: llama.rn's Gradle sync task replaces all skels in the app's assets
# with what is in this directory, so a directory holding only the v68 skel would drop v73+.
if [ ! -d "${HTP_OUTPUT_DIR}" ] || ! ls "${HTP_OUTPUT_DIR}"/libggml-htp-v73.so >/dev/null 2>&1; then
    echo "::error::${HTP_OUTPUT_DIR} has no prebuilt v73 skel; refusing to add v68 alone."
    exit 1
fi

export DEFAULT_HLOS_ARCH="${DEFAULT_HLOS_ARCH:-64}"
export DEFAULT_TOOLS_VARIANT="toolv21"
export DEFAULT_NO_QURT_INC="${DEFAULT_NO_QURT_INC:-0}"

echo "Hexagon SDK:   ${HEXAGON_SDK_ROOT}"
echo "Hexagon tools: ${HEXAGON_TOOLS_ROOT}"
echo "Prebuilt v68 library dirs in the SDK (diagnostic):"
find "${HEXAGON_SDK_ROOT}" -maxdepth 7 -type d \( -name 'toolv21_v68' -o -name 'toolv21_v6*' -o -name 'toolv19_v68' \) 2>/dev/null | head -10 || true

rm -rf "${BUILD_DIR}" "${STAGE_DIR}"
mkdir -p "${BUILD_DIR}" "${STAGE_DIR}"
cd "${BUILD_DIR}"

GENERATOR=()
if command -v ninja >/dev/null 2>&1; then GENERATOR=(-G Ninja); else GENERATOR=(-G "Unix Makefiles"); fi

echo "Building libggml-htp-${DSP_VERSION}.so ..."
cmake "${HTP_SOURCE_DIR}" \
    "${GENERATOR[@]}" \
    -DCMAKE_TOOLCHAIN_FILE="${HTP_SOURCE_DIR}/cmake-toolchain.cmake" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_LIBDIR="${STAGE_DIR}" \
    -DHEXAGON_SDK_ROOT="${HEXAGON_SDK_ROOT}" \
    -DHEXAGON_TOOLS_ROOT="${HEXAGON_TOOLS_ROOT}" \
    -DDSP_VERSION="${DSP_VERSION}" \
    -DPREBUILT_LIB_DIR="${PREBUILT_DIR}" \
    -DHEXAGON_HTP_DEBUG="${HTP_V68_DEBUG_FLAG}" \
    -DGGML_HEXAGON_FP32_QUANTIZE_GROUP_SIZE=128
cmake --build . --config Release
cmake --install .

SKEL="${STAGE_DIR}/libggml-htp-${DSP_VERSION}.so"
if [ ! -s "${SKEL}" ]; then
    echo "::error::The build finished but ${SKEL} was not produced."
    ls -l "${STAGE_DIR}" || true
    exit 1
fi
# Hexagon ELF: e_machine 164 (EM_QDSP6).
python3 - "${SKEL}" <<'PY'
import struct, sys
head = open(sys.argv[1], "rb").read(20)
if head[:4] != b"\x7fELF" or struct.unpack("<H", head[18:20])[0] != 164:
    sys.exit("::error::%s is not a Hexagon (QDSP6) ELF" % sys.argv[1])
PY

cp "${SKEL}" "${HTP_OUTPUT_DIR}/libggml-htp-${DSP_VERSION}.so"
ls -l "${HTP_OUTPUT_DIR}"/libggml-htp-*.so
echo "OK: libggml-htp-${DSP_VERSION}.so added to ${HTP_OUTPUT_DIR}"
