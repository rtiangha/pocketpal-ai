#!/usr/bin/env bash
# llama-bench on GPUOpenCL, bundled Adreno stack (bundle must include libadreno_app_profiles.so for local mode) -- PocketPal Benchmark defaults baked in, local Termux mode by default
# (ADB=1 for adb). Run from the matching artifact folder (lib/ + bin/llama-bench).
# Defaults: PP=512 TG=128 PL=1 REP=3 BATCH=512 UBATCH=512 FA=on THREADS=4 NGL=99.
# Override any of PP TG PL REP BATCH UBATCH FA THREADS NGL CTK CTV OT EXTRA via env,
# e.g. PP=1024 TG=256 REP=5 bench-opencl.sh /sdcard/Download/model.gguf ~/opencl-libs.tar.gz
set -u

# --help/-h: print the header documentation above (usage, env vars, defaults, examples).
case "${1:-}" in
  -h|--help)
    sed -n '2,/^set -u/p' "$0" | sed -e 's/^# \{0,1\}//' -e '/^set -u/d'
    echo "Common: local Termux mode is the default; ADB=1 selects adb staging/execution."
    echo "Driver env: DRIVER/PRESET/TURNIP_DRIVER (Vulkan), OPENCL_BUNDLE (OpenCL),"
    echo "GGML_HEXAGON_*/GGML_OPENCL_*/GGML_VK_*/RNLLAMA_VK_* pass through where relevant."
    exit 0 ;;
esac
MODEL="${1:?usage: bench-opencl.sh /sdcard/Download/model.gguf /path/to/opencl-bundle}"
OPENCL_BUNDLE="${2:?usage: bench-opencl.sh model.gguf opencl-bundle.tar.gz|zip|apk|dir}"
export OPENCL_BUNDLE DRIVER="${DRIVER:-bundled}"
export BACKEND=GPUOpenCL
export PP="${PP:-512}" TG="${TG:-128}" PL="${PL:-1}" REP="${REP:-3}"
export BATCH="${BATCH:-512}" UBATCH="${UBATCH:-512}" FA="${FA:-on}" THREADS="${THREADS:-4}" NGL="${NGL:-99}"
HERE="$(cd "$(dirname "$0")" && pwd)"
for _b in "$HERE/run-bench-adb.sh" "$HERE/../scripts/run-bench-adb.sh" "$HERE/scripts/run-bench-adb.sh" "$HERE/testing-scripts/run-bench-adb.sh" ./run-bench-adb.sh; do
  [ -f "$_b" ] && exec bash "$_b" "$MODEL"
done
echo "run-bench-adb.sh not found next to this script (copy the testing-scripts bundle into the artifact folder)"; exit 1
