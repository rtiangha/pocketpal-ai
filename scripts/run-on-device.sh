#!/bin/bash
# Runs test-backend-ops locally in Termux by default (ADB=1 pushes via adb) against the Hexagon device,
# comparing every op with the CPU.
#
#   1. Download the workflow artifact "hexagon-v68-test-backend-ops" and unzip it.
#   2. Put this script next to the unzipped lib/ and bin/ folders.
#   3. ./run-on-device.sh                       # the suspect ops (default list below)
#      ./run-on-device.sh MUL_MAT               # one op, or a comma-separated list
#      ./run-on-device.sh ALL                   # everything the backend claims (slow)
#
# Optional environment (forwarded to the phone): any GGML_HEXAGON_* variable, e.g.
#   GGML_HEXAGON_NHVX=1 ./run-on-device.sh MUL_MAT
#   BACKEND=HTP0:0 ./run-on-device.sh           # if the device name HTP0 is not accepted
#   BACKEND=GPUOpenCL ./run-on-device.sh        # OpenCL: bundled driver staged automatically
#                                               # (OPENCL_BUNDLE=... or installed app; opencl artifact)
#   BACKEND=Vulkan0 DRIVER=turnip TURNIP_DRIVER=<so|zip> PRESET=safe ./run-on-device.sh
#
# Results go to ./results.txt; a summary of the failures is printed at the end.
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

DIR=/data/local/tmp/hexv68
BACKEND="${BACKEND:-HTP0}"
DEFAULT_OPS="MUL_MAT,SET_ROWS,GET_ROWS,CPY,CONT,SOFT_MAX,RMS_NORM,ROPE,GEGLU,SWIGLU,SCALE,ADD,MUL,CONCAT,SSM_CONV,FLASH_ATTN_EXT"
OPS="${1:-$DEFAULT_OPS}"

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
D="$DIR"; pp_stage --fresh lib bin || exit 1; DIR="$D"

pp_driver_init "$BACKEND" || exit 1
ENVS="$PP_DRIVER_ENVS"

OPARG=""
[ "$OPS" != "ALL" ] && OPARG="-o $OPS"

echo "Running on the phone: backend=$BACKEND ops=$OPS env=[$ENVS ]"
# timeout: if the DSP process dies, the host can spin forever (same as the app's endless spinner).
pp_exec "ulimit -c 0 && $ENVS timeout 1800 ./bin/test-backend-ops test -b $BACKEND $OPARG" 2>&1 | tee results.txt

echo
echo "################ SUMMARY (paste this) ################"
echo "model: none (synthetic tensors, op tests) backend=$BACKEND ops=$OPS"
pp_driver_summary results.txt
echo "================ failures ================"
grep -E "FAIL|NMSE|ERR|not supported: .*0" results.txt | grep -v "^ *Backend" | head -80
echo "================ totals ================"
grep -E "tests passed|Backend .* (OK|FAIL)" results.txt | tail -5
