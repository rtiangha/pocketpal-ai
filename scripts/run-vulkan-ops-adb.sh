#!/usr/bin/env bash
# Runs test-backend-ops on the Vulkan device, comparing every op with the CPU.
# Companion to run-ops-adb.sh (Hexagon); run from the folder that holds lib/ and bin/
# (the "vulkan-test-backend-ops" artifact).
#
#   ./run-vulkan-ops-adb.sh                  # suspect ops, stock driver, no workarounds
#   PRESET=safe ./run-vulkan-ops-adb.sh      # same ops with the app's Safe preset env
#   PRESET=minimal ./run-vulkan-ops-adb.sh   # Minimal preset env
#   DRIVER=turnip TURNIP_DRIVER=~/libvulkan_freedreno.so ./run-vulkan-ops-adb.sh
#   DRIVER=turnip TURNIP_DRIVER=~/turnip.zip PRESET=safe ./run-vulkan-ops-adb.sh
#   ./run-vulkan-ops-adb.sh MUL_MAT          # one op, or a comma-separated list
#   ./run-vulkan-ops-adb.sh ALL              # everything the backend claims (slow)
#   RNLLAMA_VK_SELFTEST=1 DRIVER=turnip TURNIP_DRIVER=~/turnip.zip PRESET=safe ./run-vulkan-ops-adb.sh SOFT_MAX
#                                            # + GPU self-test; its report goes to logcat
#                                            # (tag RNLlamaVk) and driver/selftest.txt, NOT
#                                            # stdout -- this script captures both into SUMMARY
#
# Stock vs Turnip: the harness binary is built like the app variant (RNLLAMA_ADRENOTOOLS +
# libadrenotools, hook libraries in lib/), so with DRIVER=turnip it opens the Vulkan loader
# through libadrenotools and loads your custom driver, the same mechanism RNLlama.java arms
# via RNLLAMA_VK_DRIVER_DIR / RNLLAMA_VK_DRIVER_NAME / RNLLAMA_VK_HOOK_DIR / RNLLAMA_VK_TMP_DIR.
# TURNIP_DRIVER is a host path to either the driver .so itself or a driver-package .zip with
# meta.json + libraryName (the format the app imports). The driver is NOT in the APK -- the app
# keeps the user-imported driver in <filesDir>/turnip/ -- so it must be supplied here; only the
# hook libraries come from the build. TURNIP_DRIVER_NAME overrides the .so name inside a zip.
#
# Shell-context uncertainty: libadrenotools was designed for an app process. From adb shell it
# may still fail (linker-namespace creation, SELinux domain, /data/local/tmp exec rules, KGSL
# access). The ggml-vulkan loader code falls back to the stock driver and logs the failure in
# that case, so this script checks the log afterwards and says plainly if Turnip did not load
# -- a "turnip" run that silently tested stock would be worse than no run. Treat the first
# DRIVER=turnip run as proving the harness itself: pass shape is "opening custom driver" plus a
# Mesa/Turnip/Freedreno driver name in the device list, not "Qualcomm Technologies Inc.".
#
#   - stock, no env        = raw driver (expect the known wrong-result ops to FAIL)
#   - stock + PRESET=safe  = validates the Safe workarounds op by op
#   - turnip + PRESET=safe = the app configuration, op by op
#   - turnip, no env       = raw Turnip (expect the soft_max wg512 crash shape; that is data)
# Any GGML_VK_* / RNLLAMA_VK_* variable in your environment is forwarded and wins over PRESET,
# except the four RNLLAMA_VK_DRIVER_*/HOOK_DIR/TMP_DIR variables under DRIVER=turnip, which
# this script sets authoritatively. BACKEND overrides the device name if Vulkan0 is not
# accepted (check the log's device list).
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
# Local Termux mode is the default (Dec 26, 2026); ADB=1 for adb staging/execution.
PP_CALLER_CWD="$PWD"
for _pp_h in "$(dirname "$0")/driver-env.sh" "$(dirname "$0")/../testing-scripts/driver-env.sh" ./driver-env.sh ./scripts/driver-env.sh ./testing-scripts/driver-env.sh; do
  [ -f "$_pp_h" ] && { . "$_pp_h"; break; }
done
command -v pp_local >/dev/null || { echo "driver-env.sh not found next to this script"; exit 1; }
D=/data/local/tmp/vktest
BACKEND="${BACKEND:-Vulkan0}"
DRIVER="${DRIVER:-stock}"
DEFAULT_OPS="MUL_MAT,SET_ROWS,GET_ROWS,CPY,CONT,SOFT_MAX,RMS_NORM,ROPE,GEGLU,SWIGLU,SCALE,ADD,MUL,CONCAT,SSM_CONV,FLASH_ATTN_EXT"
OPS="${1:-$DEFAULT_OPS}"

case "$DRIVER" in
  stock|turnip) ;;
  *) echo "unknown DRIVER=$DRIVER (stock|turnip)"; exit 1 ;;
esac

cd "$(dirname "$0")" || exit 1
[ -d lib ] && [ -d bin ] || { echo "lib/ and bin/ not found next to this script"; exit 1; }
if [ "$DRIVER" = turnip ]; then
  for hook in libhook_impl.so libmain_hook.so libfile_redirect_hook.so libgsl_alloc_hook.so; do
    [ -e "lib/$hook" ] || { echo "lib/$hook missing: this artifact predates the Turnip harness; rerun the Vulkan op tests workflow"; exit 1; }
  done
  [ -n "${TURNIP_DRIVER:-}" ] || { echo "DRIVER=turnip needs TURNIP_DRIVER=/path/to/driver.so (or driver-package.zip)"; exit 1; }
  [ -f "$TURNIP_DRIVER" ] || { echo "TURNIP_DRIVER=$TURNIP_DRIVER not found"; exit 1; }
fi
pp_check_adb || exit 1
pp_stage --fresh lib bin || exit 1

DRIVER_LABEL="stock"
DRIVER_ENVS=""
if [ "$DRIVER" = turnip ]; then
  DRV_SO="$TURNIP_DRIVER"
  DRV_NAME="${TURNIP_DRIVER_NAME:-}"
  case "$TURNIP_DRIVER" in
    *.zip)
      command -v unzip >/dev/null || { echo "unzip needed to read the driver package"; exit 1; }
      TMPDRV="$(mktemp -d)"
      trap 'rm -rf "$TMPDRV"' EXIT
      unzip -o -q "$TURNIP_DRIVER" -d "$TMPDRV" || { echo "could not unzip $TURNIP_DRIVER"; exit 1; }
      if [ -z "$DRV_NAME" ]; then
        [ -f "$TMPDRV/meta.json" ] || { echo "driver package has no meta.json (set TURNIP_DRIVER_NAME)"; exit 1; }
        DRV_NAME="$(sed -n 's/.*"libraryName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$TMPDRV/meta.json" | head -n1)"
        [ -n "$DRV_NAME" ] || { echo "meta.json has no usable libraryName (set TURNIP_DRIVER_NAME)"; exit 1; }
      fi
      DRV_SO="$(find "$TMPDRV" -name "$DRV_NAME" | head -n1)"
      [ -n "$DRV_SO" ] || { echo "driver package does not contain $DRV_NAME"; exit 1; }
      ;;
    *)
      [ -n "$DRV_NAME" ] || DRV_NAME="$(basename "$TURNIP_DRIVER")"
      ;;
  esac
  if pp_local; then
    mkdir -p "$D/.pp-driver/driver" "$D/.pp-driver/tmp" && cp -f "$DRV_SO" "$D/.pp-driver/driver/$DRV_NAME" || exit 1
    DRIVER_ENVS="RNLLAMA_VK_DRIVER_DIR=$D/.pp-driver/driver RNLLAMA_VK_DRIVER_NAME=$DRV_NAME RNLLAMA_VK_HOOK_DIR=$D/lib RNLLAMA_VK_TMP_DIR=$D/.pp-driver/tmp"
  else
    adb shell "mkdir -p $D/driver $D/tmp" || exit 1
    adb push "$DRV_SO" "$D/driver/$DRV_NAME" >/dev/null || exit 1
    adb shell "chmod 755 $D/driver/$DRV_NAME"
    DRIVER_ENVS="RNLLAMA_VK_DRIVER_DIR=$D/driver RNLLAMA_VK_DRIVER_NAME=$DRV_NAME RNLLAMA_VK_HOOK_DIR=$D/lib RNLLAMA_VK_TMP_DIR=$D/tmp"
  fi
  DRIVER_LABEL="turnip:$DRV_NAME"
fi

# Presets mirror ENV_PRESETS in src/screens/SettingsScreen/TurnipDriverRow.tsx. Keep in sync:
# if a preset changes in the app, change it here, or the op results stop describing the app.
ENVS=""
case "${PRESET:-default}" in
  default) ;;
  minimal)
    ENVS="GGML_VK_DISABLE_F16=1 GGML_VK_DISABLE_INTEGER_DOT_PRODUCT=1 GGML_VK_DISABLE_FUSION=1"
    ;;
  safe)
    ENVS="GGML_VK_DISABLE_QUANT_GET_ROWS=1 GGML_VK_UNSUPPORTED_TYPES=Q6_K,Q2_K,Q3_K,IQ1_S,IQ1_M,IQ2_XXS,IQ2_XS,IQ2_S,IQ3_XXS,IQ3_S,IQ4_XS GGML_VK_DISABLE_QUANT_SET_ROWS=1 RNLLAMA_VK_NO_WG512=1"
    ;;
  *) echo "unknown PRESET=${PRESET} (default|minimal|safe)"; exit 1 ;;
esac
SELFTEST_REQUESTED=""
[ -n "${RNLLAMA_VK_SELFTEST:-}" ] && SELFTEST_REQUESTED="$RNLLAMA_VK_SELFTEST"
for v in $(env | grep -E '^(GGML_VK_|RNLLAMA_VK_)' | cut -d= -f1); do
  if [ "$DRIVER" = turnip ]; then
    case "$v" in RNLLAMA_VK_DRIVER_DIR|RNLLAMA_VK_DRIVER_NAME|RNLLAMA_VK_HOOK_DIR|RNLLAMA_VK_TMP_DIR) continue ;; esac
  fi
  # Single-quote the value so commas/spaces survive the adb shell; escape embedded quotes.
  qv=$(printf "%s" "${!v}" | sed "s/'/'\\\\''/g")
  ENVS="$ENVS $v='$qv'"
done
ENVS="$DRIVER_ENVS $ENVS"

OPARG=""
[ "$OPS" != "ALL" ] && OPARG="-o $OPS"

echo "Running on the phone: backend=$BACKEND ops=$OPS preset=${PRESET:-default} driver=$DRIVER_LABEL env=[$ENVS ]"
if [ "$DRIVER" = stock ]; then
  echo "(stock driver; DRIVER=turnip TURNIP_DRIVER=... loads a custom driver via libadrenotools)"
fi
pp_local || adb logcat -c >/dev/null 2>&1 || true
pp_exec "ulimit -c 0 && echo __STAGE__=preflight && ./bin/test-backend-ops --help >/dev/null 2>&1; echo __PREFLIGHT_EXIT__=\$?; echo __STAGE__=run && $ENVS timeout 1800 ./bin/test-backend-ops test -b $BACKEND $OPARG; echo __EXIT__=\$?" 2>&1 | tee results-vulkan.txt
ADB_STATUS=${PIPESTATUS[0]}
cp results-vulkan.txt "results-vulkan-$DRIVER-${PRESET:-default}.txt" 2>/dev/null || true
# Self-test report: logcat (RNLlamaVk) + $D/driver/selftest.txt, never stdout. Capture both.
rm -f selftest.txt results-vulkan-selftest.txt
if pp_local; then cp -f "$D/.pp-driver/driver/selftest.txt" selftest.txt 2>/dev/null || true
else adb pull "$D/driver/selftest.txt" selftest.txt >/dev/null 2>&1 || true; fi
adb logcat -d 2>/dev/null | grep -a 'RNLlamaVk.*selftest:' > results-vulkan-selftest-logcat.txt || true
if [ -s selftest.txt ]; then cp selftest.txt results-vulkan-selftest.txt;
elif [ -s results-vulkan-selftest-logcat.txt ]; then cp results-vulkan-selftest-logcat.txt results-vulkan-selftest.txt; fi
REMOTE_EXIT="$(sed -n 's/.*__EXIT__=\([0-9-]*\).*/\1/p' results-vulkan.txt | tail -n1)"
TOTALS="$(grep -E "tests passed|Backend .* (OK|FAIL)" results-vulkan.txt | tail -5)"

echo
echo "################ SUMMARY (paste this) ################"
echo "model: none (synthetic tensors, op tests) backend=$BACKEND driver=$DRIVER_LABEL preset=${PRESET:-default} ops=$OPS"
if [ "$DRIVER" = turnip ]; then
  if grep -qiE 'opening custom driver' results-vulkan.txt \
     && grep -qiE 'Mesa|Turnip|Freedreno' results-vulkan.txt; then
    echo "driver check: Turnip loaded (custom-driver loader opened, Mesa/Turnip device reported)"
  else
    echo "driver check: WARNING -- no Mesa/Turnip device in the log; the harness likely fell"
    echo "  back to the STOCK driver (adrenotools_open_libvulkan failure is logged above)."
    echo "  Do not read these results as Turnip results."
    grep -iE 'custom driver|adrenotools|system driver|Found [0-9]+ Vulkan|Adreno \(TM\)' results-vulkan.txt | head -5
  fi
fi
echo "exit: mode=$(pp_mode_label) adb=$ADB_STATUS remote=${REMOTE_EXIT:-unknown}"
if grep -qiE 'Device description:|Found [0-9]+ Vulkan devices' results-vulkan.txt; then
  grep -iE 'ggml_vulkan:.*Adreno|Device description:' results-vulkan.txt | head -3 | sed 's/^/driver check: /'
else
  echo "driver check: FAILED -- no Vulkan device enumerated in output (empty results are NOT a pass)"
fi
if [ -n "$SELFTEST_REQUESTED" ] || [ -s results-vulkan-selftest.txt ]; then
  echo "================ selftest (RNLLAMA_VK_SELFTEST=${SELFTEST_REQUESTED:-unset}) ================"
  if [ -s results-vulkan-selftest.txt ]; then
    cat results-vulkan-selftest.txt
  elif grep -ai 'selftest' results-vulkan.txt >/dev/null; then
    grep -ai 'selftest' results-vulkan.txt
  else
    echo "WARNING: self-test requested but no report captured (no driver/selftest.txt,"
    echo "  no RNLlamaVk logcat lines). Env forwarded was: env=[$ENVS ]"
    echo "  Check the artifact predates vk-selftest, or the level value (use =1 or =2)."
  fi
fi
echo "================ failures ================"
grep -E "FAIL|NMSE|ERR|not supported: .*0" results-vulkan.txt | grep -v "^ *Backend" | head -80
echo "================ totals ================"
if [ -n "$TOTALS" ]; then echo "$TOTALS"; else echo "NO TOTALS -- test did not complete; raw output tail follows"; fi
if [ -z "$TOTALS" ] || [ "$ADB_STATUS" -ne 0 ] || { [ -n "$REMOTE_EXIT" ] && [ "$REMOTE_EXIT" -ne 0 ]; }; then
  echo "================ raw tail (last 40 lines) ================"
  tail -n 40 results-vulkan.txt
  echo "================ logcat crash tail ================"
  adb logcat -d 2>/dev/null | grep -aiE 'FATAL|SIGSEGV|SIGABRT|tombstone|DEBUG|test-backend-ops|ggml|vulkan|adrenotools' | tail -40
  echo "RESULT: INCOMPLETE/FAILED (see raw tail above; full log: results-vulkan-$DRIVER-${PRESET:-default}.txt)"
  echo "NOTE: exit 139 with no device output on a pre-v5 artifact is the known"
  echo "linkernsbypass symbol-interposition crash (stock and Safe alike); rerun the"
  echo "Vulkan op tests workflow for a v5 artifact instead of bisecting presets."
  exit 1
fi
