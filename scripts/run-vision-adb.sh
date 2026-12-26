#!/usr/bin/env bash
# Runs a vision-language model on one image three ways, locally by default (ADB=1 for adb), with greedy decoding so the
# runs are comparable:
#   1. cpu         everything on the CPU (the reference)
#   2. hex-llm     language model on the Hexagon NPU, image encoder (mmproj) on the CPU
#   3. hex-all     language model and image encoder both offloaded (the image encoder uses whatever
#                  device llama.cpp picks for it; the log line says which)
#
#   ./run-vision-adb.sh /sdcard/Download/model.gguf /sdcard/Download/mmproj.gguf /sdcard/Download/photo.jpg
#   ./run-vision-adb.sh <model> <mmproj> <image> "Read all the text in this image."
#
# Paths are as the phone sees them. Run from the folder holding lib/ and bin/ (the artifact). Local by default; ADB=1 uses adb.
# Options (environment variables):
#   RUNS="cpu hex-llm hex-all"   which runs to do, in order (dev-llm/dev-all = same shapes on
#                                BACKEND). Run them ONE AT A TIME if a stage might
#   BACKEND=HTP0                 device for dev-llm/dev-all (and hex-* if set): GPUOpenCL
#                                stages the bundled OpenCL driver automatically
#                                (OPENCL_BUNDLE=... or installed app); Vulkan0 stock unless
#                                DRIVER=turnip TURNIP_DRIVER=<so|zip> (PRESET=...). Matching
#                                artifact folder required.
#                                crash the phone, e.g. RUNS=cpu first, then RUNS=hex-llm, then RUNS=hex-all.
#   CTX=2048                     context size. The DSP can only map so much memory at once (roughly 2 GB
#                                for weights + KV cache + compute buffers together), and a model with no
#                                grouped-query attention has a big KV cache: SmolVLM2-2.2B needs 768 MiB at 4096.
#   MAXTOK=                      e.g. MAXTOK=256 caps the number of image tokens (less memory, faster)
# Output: vision-<run>.txt (the model's answer) and vision-<run>.err (the log) for each run, and a
# summary at the end to paste. Any GGML_HEXAGON_* variables you export are passed to the Hexagon runs.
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
MODEL="$(tophone "${1:?usage: $0 model.gguf mmproj.gguf image.jpg [prompt]}")"
MMPROJ="$(tophone "${2:?missing mmproj path}")"
IMAGE="$(tophone "${3:?missing image path}")"
PROMPT="${4:-Describe this image in detail, and read any text that appears in it.}"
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
[ -d lib ] && [ -d bin ] && [ -x bin/llama-mtmd-cli -o -f bin/llama-mtmd-cli ] || { echo "lib/ and bin/llama-mtmd-cli not found next to this script (rebuild the artifact with the updated workflow)"; exit 1; }
pp_check_adb || exit 1
for f in "$MODEL" "$MMPROJ" "$IMAGE"; do pp_check_readable "$f" || exit 1; done
pp_stage --fresh lib bin || exit 1

pp_driver_init "$BACKEND" || exit 1
ENVS="$PP_DRIVER_ENVS"
CTX="${CTX:-2048}"; RUNS="${RUNS:-cpu hex-llm hex-all}"
MAXTOKARG=""; [ -n "${MAXTOK:-}" ] && MAXTOKARG="--image-max-tokens $MAXTOK"
COMMON="-m '$MODEL' --mmproj '$MMPROJ' --image '$IMAGE' -p '$PROMPT' -c $CTX -n 160 --temp 0 --seed 1 -t 4 -fa off -fit off $MAXTOKARG"

runone() {  # $1=name  $2=device options  $3=env
    echo "== $1 =="
    pp_exec "$3 timeout 1500 ./bin/llama-mtmd-cli $COMMON $2 > out-$1.txt 2> err-$1.txt; echo exit=\$?" | tr -d '\r'
    pp_fetch "out-$1.txt" "vision-$1.txt"
    pp_fetch "err-$1.txt" "vision-$1.err"
}
for r in $RUNS; do
    case "$r" in
        cpu)     runone cpu     "-ngl 0 -dev none --no-mmproj-offload" "" ;;
        hex-llm|dev-llm) runone "$r" "-ngl 99 -dev $BACKEND --no-mmproj-offload" "$ENVS" ;;
        hex-all|dev-all) runone "$r" "-ngl 99 -dev $BACKEND" "$ENVS" ;;
        *) echo "unknown run '$r' (use cpu, hex-llm, hex-all, dev-llm or dev-all)" ;;
    esac
done

echo
echo "################ SUMMARY (paste this) ################"
echo "model: $(basename "$MODEL") ($MODEL)"
echo "mmproj: $(basename "$MMPROJ") ($MMPROJ)"
echo "image: $(basename "$IMAGE") ($IMAGE)"
pp_driver_summary "vision-$(echo $RUNS | tr ' ' '\n' | grep -v '^cpu$' | head -n1).err"
for r in $RUNS; do
    echo "--- $r ---"
    grep -iE "encoded in|image slice|decoded .* tokens|eval time|projector|clip_ctx|using device|mmproj.*(GPU|CPU)|offload" "vision-$r.err" | sed 's/^[^:]*: //' | head -8
    grep -qiE "GGML_ASSERT|ggml_abort|CRASHED|failed to (load|allocate|map)|error: " "vision-$r.err" && { echo "!! problems:"; grep -iE "GGML_ASSERT|ggml_abort|CRASHED|failed to (load|allocate|map)|error: " "vision-$r.err" | head -4; }
    echo "ANSWER:"; head -c 1500 "vision-$r.txt"; echo
done
