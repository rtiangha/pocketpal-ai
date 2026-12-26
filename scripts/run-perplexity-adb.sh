#!/usr/bin/env bash
# Perplexity of one model on the CPU and on the Hexagon NPU, same text, same settings, both run
# on the phone through adb. The two numbers should agree to within about 1%.
#
#   ./run-perplexity-adb.sh /sdcard/Download/model.gguf
#
# Options (environment variables):
#   CHUNKS=8        number of text chunks (default 8; more = slower, smaller error bars)
#   CTX=512         context size per chunk (default 512; use CTX=1024 CHUNKS=4 for the sliding-window test; keep CTX x vocabulary small: the program holds CTX x vocab floats of logits, e.g. 1024 x 262144 x 4 bytes = 1 GB for Gemma)
#   NGL=99          layers offloaded to the Hexagon (the LAST NGL layers; the output layer counts as one)
#   OT=             tensors kept on the CPU in the Hexagon run, e.g. OT='ffn_down=CPU' (regex=buffer, comma separated)
#   UB=256          batch and micro-batch size (UB=512 with CTX=512: one micro-batch per chunk)
#   FA=off          flash attention: off (default), on or auto
#   KLD=1           also measure KL divergence of the Hexagon logits against the CPU's (more precise than
#                   perplexity). Writes a base file of CPU logits to the phone: with big vocabularies
#                   (Gemma: 262k) use CHUNKS=3 or less.
#   GGML_HEXAGON_*  any such variable you export is passed to the Hexagon run
#   BACKEND=HTP0    device for the second (offloaded) run: HTP0 (default), GPUOpenCL, or
#                   Vulkan0. GPUOpenCL stages the bundled OpenCL driver automatically
#                   (OPENCL_BUNDLE=<dir|tarball|zip|apk>, or extracted from the installed
#                   app); Vulkan0 is stock unless DRIVER=turnip TURNIP_DRIVER=<so|zip>,
#                   PRESET=default|minimal|safe. Run from the matching artifact folder
#                   (opencl-/vulkan-test-backend-ops) so lib/ has that backend + driver shim.
#
# The model path is the path as the phone sees it (/sdcard/Download/...). Run from the folder that
# holds lib/, bin/ and data/ (from the "hexagon-v68-test-backend-ops" artifact). Needs adb connected.
# Logs: ppl-cpu-<model>.log and ppl-hex-<model>.log.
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
MODEL="$(tophone "${1:?usage: $0 /sdcard/Download/model.gguf}")"
CHUNKS="${CHUNKS:-8}"; UB="${UB:-256}"; NGL="${NGL:-99}"; CTX="${CTX:-512}"; FA="${FA:-off}"; KLD="${KLD:-0}"; BACKEND="${BACKEND:-HTP0}"

# Shared driver staging (OpenCL bundle / Turnip / presets): driver-env.sh next to this
# script, in ../scripts, ./scripts, or ./testing-scripts.
PP_CALLER_CWD="$PWD"
for _pp_h in "$(dirname "$0")/driver-env.sh" "$(dirname "$0")/../scripts/driver-env.sh" \
             "$(dirname "$0")/scripts/driver-env.sh" "$(dirname "$0")/testing-scripts/driver-env.sh" \
             "./driver-env.sh" "./scripts/driver-env.sh" "./testing-scripts/driver-env.sh"; do
    [ -f "$_pp_h" ] && { . "$_pp_h"; break; }
done
command -v pp_driver_init >/dev/null || { echo "driver-env.sh not found next to this script (copy it from the testing-scripts bundle)"; exit 1; }
D=/data/local/tmp/hexv68
NAME=$(basename "$MODEL" .gguf)

cd "$(dirname "$0")" || exit 1
[ -d lib ] && [ -d bin ] && [ -f data/wiki.test.raw ] || { echo "lib/, bin/ and data/wiki.test.raw must be next to this script"; exit 1; }
adb get-state >/dev/null 2>&1 || { echo "adb is not connected to the phone"; exit 1; }
adb shell "ls -l '$MODEL'" >/dev/null 2>&1 || { echo "the phone cannot read $MODEL (use the /sdcard/Download/... path)"; exit 1; }

adb shell "mkdir -p $D" || exit 1
adb push lib "$D/" >/dev/null && adb push bin "$D/" >/dev/null && adb push data "$D/" >/dev/null || exit 1
adb shell "chmod +x $D/bin/*"

pp_driver_init "$BACKEND" || exit 1
ENVS="$PP_DRIVER_ENVS"
DEVLOG="hex"; [ "$BACKEND" != "HTP0" ] && DEVLOG="$(echo "$BACKEND" | tr '[:upper:]' '[:lower:]')"
COMMON="-m '$MODEL' -f $D/data/wiki.test.raw -c $CTX -b $UB -ub $UB --chunks $CHUNKS -fa $FA -t 4 --seed 1 -fit off"

run() {  # $1 = device options, $2 = extra options, $3 = environment for the program
    adb shell "cd $D && $3 LD_LIBRARY_PATH=$D/lib timeout 3300 ./bin/llama-perplexity $COMMON $1 $2" 2>&1
}

echo "== CPU: $NAME (chunks=$CHUNKS ctx=$CTX fa=$FA) =="
if [ "$KLD" = "1" ]; then EXTRA_CPU="--kl-divergence-base $D/base.kld"; EXTRA_HEX="--kl-divergence --kl-divergence-base $D/base.kld"; else EXTRA_CPU=""; EXTRA_HEX=""; fi
run "-ngl 0 -dev none" "$EXTRA_CPU" "" > "ppl-cpu-$NAME.log"
echo "== $BACKEND: $NAME =="
run "-ngl $NGL -dev $BACKEND ${OT:+-ot '$OT'}" "$EXTRA_HEX" "$ENVS" > "ppl-$DEVLOG-$NAME.log"

echo
echo "################ SUMMARY (paste this) ################"
echo "model: $(basename "$MODEL") ($MODEL)"
echo "chunks=$CHUNKS ctx=$CTX fa=$FA kld=$KLD"
pp_driver_summary "ppl-$DEVLOG-$NAME.log"
for f in cpu $DEVLOG; do
    echo "--- $f ---"
    grep -E "Final estimate|Mean +KLD|Maximum KLD|99.9% +KLD|Median +KLD|RMS Δp|Same top p|offloaded|graph splits" "ppl-$f-$NAME.log" | sed -E 's/^[a-z_]+: //' | head -14
    PROBLEMS='GGML_ASSERT|ggml_abort|CRASHED|Segmentation|terminate called|failed to (load|allocate|open|create|map)|cannot (load|open)|error: '
    if grep -qiE "$PROBLEMS" "ppl-$f-$NAME.log"; then echo "!! problems logged in ppl-$f-$NAME.log:"; grep -iE "$PROBLEMS" "ppl-$f-$NAME.log" | head -5; fi
    # the CPU run (and any non-KLD run) ends with "Final estimate"; the Hexagon run of a KLD test ends with the
    # KLD statistics instead
    if [ "$KLD" = "1" ] && [ "$f" != "cpu" ]; then DONE="Same top p"; else DONE="Final estimate"; fi
    grep -q "$DONE" "ppl-$f-$NAME.log" || echo "!! $f run did not finish (no '$DONE' line)"
done
