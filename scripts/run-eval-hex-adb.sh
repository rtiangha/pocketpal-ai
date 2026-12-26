#!/usr/bin/env bash
# Runs llama-eval-callback on the Hexagon NPU and saves the log. Local Termux mode is the
# default (proven Dec 26, 2026: LD_LIBRARY_PATH with lib/ + vendor dirs loads libcdsprpc.so);
# ADB=1 selects the old adb staging/execution.
#
#   ./run-eval-hex-adb.sh /sdcard/Download/gemma-3-1b-it-Q4_K_M.gguf                   -> hex.log
#   ./run-eval-hex-adb.sh /sdcard/Download/gemma-3-1b-it-Q4_K_M.gguf "Hello" hex-hello.log
#
# The model path is the path as the phone sees it: ~/storage/downloads/x.gguf in Termux is
# /sdcard/Download/x.gguf here. Run it from the folder holding lib/ and bin/.
# Any GGML_HEXAGON_* variables you export are passed through to the phone.
# BACKEND=HTP0 (default) | GPUOpenCL | Vulkan0: GPUOpenCL stages the bundled OpenCL driver
# automatically (OPENCL_BUNDLE=... or installed app); Vulkan0 stock unless DRIVER=turnip
# TURNIP_DRIVER=<so|zip> (PRESET=...). Use the matching artifact folder.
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

# Termux paths (~/storage/downloads/x, ~/storage/shared/x) are the same files as /sdcard/Download/x and
# /sdcard/x on the phone; the program runs through adb shell and needs the phone's path.
tophone() {
    # Local mode runs in Termux: keep the path as typed. Only adb needs phone paths.
    if [ "${ADB:-0}" != 1 ] && [ "${PP_LOCAL:-1}" = 1 ]; then echo "$1"; return; fi
    case "$1" in
        */storage/downloads/*) echo "/sdcard/Download/${1##*/storage/downloads/}" ;;
        */storage/shared/*)    echo "/sdcard/${1##*/storage/shared/}" ;;
        *)                     echo "$1" ;;
    esac
}
MODEL="$(tophone "${1:?usage: $0 /sdcard/Download/model.gguf [prompt] [outfile]}")"
PROMPT="${2:-Summarize The Art of War by Sun Tzu.}"
OUT="${3:-hex.log}"
D=/data/local/tmp/hexv68
BACKEND="${BACKEND:-HTP0}"

# Shared driver staging (OpenCL bundle / Turnip / presets): driver-env.sh next to this
# script, in ../scripts, ./scripts, or ./testing-scripts.
PP_CALLER_CWD="$PWD"
for _pp_h in "$(dirname "$0")/driver-env.sh" "$(dirname "$0")/../scripts/driver-env.sh" \
             "$(dirname "$0")/scripts/driver-env.sh" "$(dirname "$0")/testing-scripts/driver-env.sh" \
             "./driver-env.sh" "./scripts/driver-env.sh" "./testing-scripts/driver-env.sh"; do
    [ -f "$_pp_h" ] && { . "$_pp_h"; break; }
done
command -v pp_driver_init >/dev/null || { echo "driver-env.sh not found next to this script (copy it from the testing-scripts bundle)"; exit 1; }

cd "$(dirname "$0")" || exit 1
[ -d lib ] && [ -d bin ] || { echo "lib/ and bin/ not found next to this script"; exit 1; }
pp_check_adb || exit 1
pp_stage --fresh lib bin || exit 1
pp_check_readable "$MODEL" || exit 1

pp_driver_init "$BACKEND" || exit 1
ENVS="$PP_DRIVER_ENVS"

echo "$BACKEND run: model=$MODEL prompt='$PROMPT' env=[$ENVS ] -> $OUT"
pp_exec "$ENVS timeout 900 ./bin/llama-eval-callback -m '$MODEL' -p '$PROMPT' -c 512 -b 512 -ub 512 -fa off --seed 1 -t 4 -ngl 99 -dev $BACKEND" > "$OUT" 2>&1
n=$(grep -c 'common_debug_cb_eval' "$OUT")
echo
echo "################ SUMMARY (paste this) ################"
echo "model: $(basename "$MODEL") ($MODEL)"
echo "prompt: $PROMPT"
pp_driver_summary "$OUT"
echo "done: $n nodes in $OUT"
if [ "$n" -eq 0 ]; then echo "--- first lines ---"; head -25 "$OUT"; exit 1; fi
