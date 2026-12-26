#!/usr/bin/env bash
# Runs llama-eval-callback on the Hexagon NPU through adb and saves the log. Your CPU logs
# (cpu.log, cpu-hello.log) from the direct run are already fine, so only this part is needed.
#
# Why adb: a program started directly from a Termux shell cannot load the vendor DSP library
# (libcdsprpc.so), so the Hexagon backend never starts. Programs started with `adb shell` can
# (this is also how test-backend-ops ran). In Termux, `adb` comes from `pkg install android-tools`
# and must be connected to the phone (wireless debugging) as it was for run-on-device.sh.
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

# Termux paths (~/storage/downloads/x, ~/storage/shared/x) are the same files as /sdcard/Download/x and
# /sdcard/x on the phone; the program runs through adb shell and needs the phone's path.
tophone() {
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
adb get-state >/dev/null 2>&1 || { echo "adb is not connected to the phone"; exit 1; }

adb shell "rm -rf $D && mkdir -p $D" || exit 1
adb push lib "$D/" >/dev/null && adb push bin "$D/" >/dev/null || exit 1
adb shell "chmod +x $D/bin/*"
adb shell "ls -l $MODEL" >/dev/null 2>&1 || { echo "the phone cannot read $MODEL (use the /sdcard/Download/... path)"; exit 1; }

pp_driver_init "$BACKEND" || exit 1
ENVS="$PP_DRIVER_ENVS"

echo "$BACKEND run: model=$MODEL prompt='$PROMPT' env=[$ENVS ] -> $OUT"
adb shell "cd $D && $ENVS LD_LIBRARY_PATH=$D/lib timeout 900 ./bin/llama-eval-callback -m '$MODEL' -p '$PROMPT' -c 512 -b 512 -ub 512 -fa off --seed 1 -t 4 -ngl 99 -dev $BACKEND" > "$OUT" 2>&1
n=$(grep -c 'common_debug_cb_eval' "$OUT")
echo
echo "################ SUMMARY (paste this) ################"
echo "model: $(basename "$MODEL") ($MODEL)"
echo "prompt: $PROMPT"
pp_driver_summary "$OUT"
echo "done: $n nodes in $OUT"
if [ "$n" -eq 0 ]; then echo "--- first lines ---"; head -25 "$OUT"; exit 1; fi
