#!/usr/bin/env bash
# Runs test-backend-ops on the Hexagon device ONE OP PER PROCESS, so memory is released between ops
# (running "ALL" in a single process can exhaust the phone's RAM and get everything killed).
# Prints a table at the end and keeps a log per op in ./ops-logs/ (LOGDIR=<dir> to keep runs apart).
#
#   ./run-ops-adb.sh                       # every op/activation except the big/irrelevant ones
#   ./run-ops-adb.sh MUL_MAT_ID SSM_SCAN   # only these ops
#   INCLUDE_FA=1 ./run-ops-adb.sh          # also FLASH_ATTN_EXT (allocates gigabytes at 16K-32K keys)
#   BACKEND=GPUOpenCL ./run-ops-adb.sh     # OpenCL: bundled driver staged automatically
#                                          # (OPENCL_BUNDLE=... or installed app; opencl artifact)
#   BACKEND=Vulkan0 DRIVER=turnip TURNIP_DRIVER=<so|zip> PRESET=safe ./run-ops-adb.sh
#
# Before you start (this matters for memory): force-stop PocketPal AI and close other heavy apps;
# the app keeps a model and DSP buffers resident. Running adb from a PC over USB is sturdier than adb
# from Termux on the same phone: under memory pressure both ends can be killed together.
# Run from the folder that holds lib/ and bin/ (the "hexagon-v68-test-backend-ops" artifact).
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
D=/data/local/tmp/hexv68
BACKEND="${BACKEND:-HTP0}"
PER_OP_TIMEOUT="${PER_OP_TIMEOUT:-600}"
LOGDIR="${LOGDIR:-ops-logs}"

# Shared driver staging (OpenCL bundle / Turnip / presets): driver-env.sh next to this
# script, in ../scripts, ./scripts, or ./testing-scripts.
PP_CALLER_CWD="$PWD"
for _pp_h in "$(dirname "$0")/driver-env.sh" "$(dirname "$0")/../scripts/driver-env.sh" \
             "$(dirname "$0")/scripts/driver-env.sh" "$(dirname "$0")/testing-scripts/driver-env.sh" \
             "./driver-env.sh" "./scripts/driver-env.sh" "./testing-scripts/driver-env.sh"; do
    [ -f "$_pp_h" ] && { . "$_pp_h"; break; }
done
command -v pp_driver_init >/dev/null || { echo "driver-env.sh not found next to this script (copy it from the testing-scripts bundle)"; exit 1; }

ALL_OPS="DUP ADD ADD_ID ACC SUB MUL DIV SQR SQRT LOG SIN COS SUM SUM_ROWS CUMSUM MEAN ARGMAX COUNT_EQUAL REPEAT CONCAT NORM RMS_NORM GROUP_NORM L2_NORM MUL_MAT MUL_MAT_ID OUT_PROD SCALE SET CPY CONT GET_ROWS SET_ROWS DIAG SOFT_MAX ROPE CLAMP CONV_TRANSPOSE_1D IM2COL IM2COL_3D COL2IM_1D CONV_2D CONV_3D CONV_2D_DW CONV_TRANSPOSE_2D POOL_1D POOL_2D UPSCALE PAD PAD_REFLECT_1D ROLL ARANGE TIMESTEP_EMBEDDING ARGSORT TOP_K LEAKY_RELU TRI FILL SSM_CONV SSM_SCAN WIN_PART WIN_UNPART GET_REL_POS ADD_REL_POS RWKV_WKV6 GATED_LINEAR_ATTN RWKV_WKV7 SOLVE_TRI GATED_DELTA_NET TOP_K_MASK ABS SGN NEG STEP TANH ELU RELU SIGMOID GELU GELU_QUICK SILU HARDSWISH HARDSIGMOID EXP EXPM1 SOFTPLUS GELU_ERF XIELU FLOOR CEIL ROUND TRUNC REGLU GEGLU SWIGLU SWIGLU_OAI GEGLU_ERF GEGLU_QUICK SWIGLU_CLAMP"
[ "${INCLUDE_FA:-0}" = "1" ] && ALL_OPS="$ALL_OPS FLASH_ATTN_EXT"
OPS="${*:-$ALL_OPS}"

cd "$(dirname "$0")" || exit 1
[ -d lib ] && [ -d bin ] || { echo "lib/ and bin/ not found next to this script"; exit 1; }
pp_check_adb || exit 1
pp_stage --fresh lib bin || exit 1
mkdir -p "$LOGDIR"

pp_driver_init "$BACKEND" || exit 1
ENVS="$PP_DRIVER_ENVS"

printf '%-22s %6s %6s %6s  %s\n' OP OK FAIL UNSUP STATUS > "$LOGDIR"/summary.txt
for op in $OPS; do
    log="$LOGDIR/$op.log"
    pp_exec "$ENVS timeout $PER_OP_TIMEOUT ./bin/test-backend-ops test -b $BACKEND -o $op" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' > "$log"
    ok=$(grep -cE ': OK[[:space:]]*$' "$log"); fail=$(grep -cE ': FAIL' "$log"); uns=$(grep -c 'not supported' "$log")
    status="ok"
    [ "$fail" -gt 0 ] && status="FAILURES"
    if ! grep -qE 'tests passed|Backend .* OK|[0-9]+/[0-9]+ tests' "$log" && [ $((ok+fail+uns)) -gt 0 ]; then status="INCOMPLETE (crash/timeout?)"; fi
    [ $((ok+fail+uns)) -eq 0 ] && status="no tests ran"
    printf '%-22s %6s %6s %6s  %s\n' "$op" "$ok" "$fail" "$uns" "$status" | tee -a "$LOGDIR"/summary.txt
    sleep 2   # let the phone settle between processes
done
echo
echo "################ SUMMARY (paste this) ################"
echo "model: none (synthetic tensors, op tests) backend=$BACKEND"
pp_driver_summary "$(ls "$LOGDIR"/*.log 2>/dev/null | head -n1)"
cat "$LOGDIR"/summary.txt | awk 'NR==1 || /FAILURES|INCOMPLETE|no tests/ || $2>0'
echo "(full table in $LOGDIR/summary.txt; per-op logs in $LOGDIR/)"
