#!/usr/bin/env bash
# Runs llama-eval-callback twice on the same model and prompt, once on the CPU and once on the
# Hexagon NPU, then reports the first graph node where the Hexagon result goes wrong.
# Run it from Termux (or any shell on the phone) in the folder that holds lib/, bin/ and
# compare-eval.py from the "hexagon-v68-test-backend-ops" artifact.
#
#   ./run-eval-compare.sh /path/to/model.gguf                 # default prompt
#   ./run-eval-compare.sh /path/to/model.gguf "Hello"         # a short prompt (decode-sized batch)
#
# The model must be readable from here, e.g. ~/storage/downloads/gemma-3-1b-it-Q8_0.gguf.
# Any GGML_HEXAGON_* variables you export are passed through to the Hexagon run.
# BACKEND=HTP0 (default) | GPUOpenCL | Vulkan0 for the second run. NOTE: this script runs the
# binaries locally (Termux), so driver staging is local too: GPUOpenCL needs OPENCL_BUNDLE=
# <dir|tarball|zip|apk> (vendor sphal libraries must be inside it; no adb pull here) and the
# opencl artifact's lib/; Vulkan0 stock unless DRIVER=turnip TURNIP_DRIVER=<so|zip>. The
# Local Termux execution proven for all backends Dec 26, 2026 (vendor dirs on
# LD_LIBRARY_PATH load libcdsprpc.so); this script is local-only by design.
# Needs python3 only for the comparison step (pkg install python); the two logs
# (cpu.log, hex.log) are written either way and can be compared on a PC with compare-eval.py.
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
MODEL="${1:?usage: $0 model.gguf [prompt]}"
PROMPT="${2:-Summarize The Art of War by Sun Tzu.}"
cd "$(dirname "$0")" || exit 1
export LD_LIBRARY_PATH="$PWD/lib:/vendor/lib64:/system/vendor/lib64"
COMMON=(-m "$MODEL" -p "$PROMPT" -c 512 -b 512 -ub 512 -fa off --seed 1 -t 4)

echo "== CPU reference =="
timeout 900 ./bin/llama-eval-callback "${COMMON[@]}" -ngl 0 -dev none > cpu.log 2>&1
rc=$?; n=$(grep -c 'common_debug_cb_eval' cpu.log)
echo "exit $rc ($n nodes)"
if [ "$n" -eq 0 ]; then echo "--- cpu.log (first lines) ---"; head -15 cpu.log; echo "The CPU run did not produce any nodes; fix that first."; exit 1; fi

echo "== $BACKEND =="
PP_LOCAL=1 pp_driver_init "$BACKEND" || exit 1
# PP_DRIVER_ENVS is VAR=value pairs (values may be single-quoted). Apply them to the device
# run only -- exporting LD_PRELOAD would leak the Android shim into python3/summary tools.
eval "PP_RUN_ENV=($PP_DRIVER_ENVS)"
timeout 900 env ${PP_RUN_ENV[@]+"${PP_RUN_ENV[@]}"} ./bin/llama-eval-callback "${COMMON[@]}" -ngl 99 -dev "$BACKEND" > hex.log 2>&1
rc=$?; n=$(grep -c 'common_debug_cb_eval' hex.log)
echo "exit $rc ($n nodes)"
if [ "$n" -eq 0 ]; then echo "--- hex.log (first lines) ---"; head -25 hex.log; echo "The $BACKEND run did not produce any nodes."; exit 1; fi

echo
echo "################ SUMMARY (paste this) ################"
echo "model: $(basename "$MODEL") ($MODEL)"
echo "prompt: $PROMPT"
pp_driver_summary hex.log
if command -v python3 >/dev/null 2>&1; then
    python3 compare-eval.py cpu.log hex.log
    exit $?
else
    echo "python3 not found: copy cpu.log and hex.log to a PC and run: python3 compare-eval.py cpu.log hex.log"
fi
