#!/usr/bin/env bash
# Measures how far a QUANTIZED model's predictions are from a full-precision (F16) REFERENCE of the same
# model, on the CPU and on the Hexagon NPU, with the same text. This tells you whether the Hexagon is
# less accurate than the CPU, equally accurate, or more accurate: the plain CPU-vs-Hexagon comparison
# cannot, because the CPU's own rounding (for example of the activations) is part of that gap.
#
#   ./run-kld-vs-ref-adb.sh /sdcard/Download/granite-4.0-h-350m-F16.gguf /sdcard/Download/granite-4.0-h-350m-Q4_K_M.gguf
#
# Steps (all through adb): (1) CPU run of the F16 reference saves its logits; (2) the quantized model on the CPU
# is compared with them; (3) the quantized model on Hexagon is compared with them.
# Options: CHUNKS=3 CTX=512 FA=off, as for run-perplexity-adb.sh. GGML_HEXAGON_* variables are passed to step 3.
# BACKEND=HTP0 (default) | GPUOpenCL | Vulkan0 selects the step-3 device; GPUOpenCL stages the
# bundled OpenCL driver automatically (OPENCL_BUNDLE=..., or from the installed app), Vulkan0
# is stock unless DRIVER=turnip TURNIP_DRIVER=<so|zip> (PRESET=...). Use the matching artifact.
# Run from the folder holding lib/, bin/ and data/. The two models must share a tokenizer.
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
REF="$(tophone "${1:?usage: $0 ref-F16.gguf quantized.gguf}")"; QUANT="$(tophone "${2:?missing quantized model}")"
CHUNKS="${CHUNKS:-3}"; CTX="${CTX:-512}"; FA="${FA:-off}"; BACKEND="${BACKEND:-HTP0}"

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
NAME=$(basename "$QUANT" .gguf)

cd "$(dirname "$0")" || exit 1
[ -d lib ] && [ -d bin ] && [ -f data/wiki.test.raw ] || { echo "lib/, bin/ and data/wiki.test.raw must be next to this script"; exit 1; }
pp_check_adb || exit 1
for f in "$REF" "$QUANT"; do pp_check_readable "$f" || exit 1; done
pp_stage lib bin data || exit 1

pp_driver_init "$BACKEND" || exit 1
ENVS="$PP_DRIVER_ENVS"
DEVLOG="hex"; [ "$BACKEND" != "HTP0" ] && DEVLOG="$(echo "$BACKEND" | tr '[:upper:]' '[:lower:]')"
OPTS="-f $D/data/wiki.test.raw -c $CTX -b 256 -ub 256 --chunks $CHUNKS -fa $FA -t 4 --seed 1 -fit off"
run() {  # $1 model  $2 device options  $3 extra options  $4 env
    pp_exec "$4 timeout 3300 ./bin/llama-perplexity -m '$1' $OPTS $2 $3" 2>&1
}

echo "== 1/3 reference (F16) on the CPU =="
run "$REF" "-ngl 0 -dev none" "--kl-divergence-base $D/ref.kld" "" > "kld-ref-$NAME.log"
echo "== 2/3 quantized on the CPU, against the reference =="
run "$QUANT" "-ngl 0 -dev none" "--kl-divergence --kl-divergence-base $D/ref.kld" "" > "kld-cpu-$NAME.log"
echo "== 3/3 quantized on $BACKEND, against the reference =="
run "$QUANT" "-ngl 99 -dev $BACKEND" "--kl-divergence --kl-divergence-base $D/ref.kld" "$ENVS" > "kld-$DEVLOG-$NAME.log"

echo
echo "################ SUMMARY (paste this) ################"
echo "model (quantized): $(basename "$QUANT") ($QUANT)"
echo "model (reference): $(basename "$REF") ($REF)"
echo "chunks=$CHUNKS ctx=$CTX fa=$FA"
pp_driver_summary "kld-$DEVLOG-$NAME.log"
for f in cpu $DEVLOG; do
    echo "--- $f (quantized model vs the F16 reference) ---"
    grep -E "Mean +KLD|Maximum KLD|99.9% +KLD|Median +KLD|RMS Δp|Same top p" "kld-$f-$NAME.log" | sed -E 's/^[a-z_]+: //' | head -8
    grep -q "Same top p" "kld-$f-$NAME.log" || { echo "!! $f run did not finish; first problems:"; grep -iE "GGML_ASSERT|ggml_abort|failed|error" "kld-$f-$NAME.log" | head -4; }
done
