#!/usr/bin/env bash
# Runs test-backend-ops on the OpenCL device, comparing every op with the CPU.
# Companion to run-ops-adb.sh (Hexagon); run from the folder that holds lib/ and bin/
# (the "opencl-test-backend-ops" artifact).
#
#   ./run-opencl-ops-adb.sh                  # suspect ops, bundled driver (see below)
#   ./run-opencl-ops-adb.sh MUL_MAT          # one op, or a comma-separated list
#   ./run-opencl-ops-adb.sh ALL              # everything the backend claims (slow)
#   GGML_OPENCL_PROFILE=1 ./run-opencl-ops-adb.sh MUL_MAT
#
# Driver selection (DRIVER=):
#   bundled (default)  The app's bundled Adreno OpenCL stack, brought up exactly as the app
#                      does it: lib/libappmodules.so in the artifact is a shim built from the
#                      app's own opencl_bundle.cpp + linkernsbypass, LD_PRELOADed so the ICD
#                      loader's hook finds pocketpal_open_bundled_icd_driver() already loaded;
#                      OCL_ICD_FILENAMES=pocketpal-bundled-opencl,
#                      POCKETPAL_OPENCL_DRIVER_DIR=<pushed bundle>, OCL_ICD_VENDORS=<empty dir>.
#                      The 7 driver libraries are NOT in the artifact (they reach CI through a
#                      secret, so they are not repackaged here). Supply them one of these ways:
#                        OPENCL_BUNDLE=/path/to/dir          dir holding the 7 .so files
#                        OPENCL_BUNDLE=opencl-libs.tar.gz    tarball (.tar/.tar.gz/.tgz/.tar.xz)
#                        OPENCL_BUNDLE=opencl-libs.zip       zip of them
#                        OPENCL_BUNDLE=/path/to/app.apk      APK with assets/opencl/arm64-v8a/
#                      Archives/dirs: .so files may be top-level OR nested in subfolders
#                      (e.g. opencl/arm64-v8a/*.so); layout is flattened either way.
#                      Relative paths resolve against your current directory, e.g. from
#                      the artifact folder: OPENCL_BUNDLE=opencl-libs.tar.gz ./run-opencl-ops-adb.sh
#                      With OPENCL_BUNDLE unset the script pulls the installed
#                      com.pocketpalai APK from the phone and extracts the assets from it.
#   stock              The phone's own driver via OCL_ICD_FILENAMES (default
#                      /vendor/lib64/libOpenCL.so). Known not to work on the S21: the shell
#                      gets "ggml_opencl: platform IDs not available" (the path is not
#                      shell-readable / not a usable ICD, and the stock driver cannot build
#                      llama.cpp's kernels anyway -- that is why the app bundles its own).
#                      Kept for comparison and other devices.
# Any GGML_OPENCL_* variable in your environment is forwarded. Presence semantics apply, as in
# the app: GGML_OPENCL_PROFILE=0 still enables profiling; unset it to turn it off.
# BACKEND overrides the ggml device name. Default GPUOpenCL: that is how this llama.cpp
# registers the OpenCL backend (Dec 25, 2026 S21 run: driver loaded, platform/device
# enumerated, then "no device named 'OpenCL' (devices: GPUOpenCL, CPU)"). If the default
# name is rejected, the script parses the device list from that error and retries once
# with the listed non-CPU device, so other llama.cpp versions keep working.
set -u
D=/data/local/tmp/ocltest
BACKEND_EXPLICIT="${BACKEND:-}"
BACKEND="${BACKEND:-GPUOpenCL}"
DRIVER="${DRIVER:-bundled}"
DEFAULT_OPS="MUL_MAT,SET_ROWS,GET_ROWS,CPY,CONT,SOFT_MAX,RMS_NORM,ROPE,GEGLU,SWIGLU,SCALE,ADD,MUL,CONCAT,SSM_CONV,FLASH_ATTN_EXT"
OPS="${1:-$DEFAULT_OPS}"
REQUIRED="libOpenCL_adreno.so libCB.so libgsl.so libadreno_utils.so libllvm-qcom.so libadreno_compiler_cl.so libdmabufheap.so"
# Vendor sphal libraries the bundled driver requests at run time (not part of the 7-lib
# bundle). In the app they resolve from the phone's sphal namespace; from a shell process
# they do not (Dec 25, 2026: libadreno_app_profiles.so FAILED -> no platform). sphalLoader
# in opencl_bundle.cpp checks the bundle directory first, so staging a copy there satisfies
# the request. Sourced from the bundle/APK if present, else pulled from the phone vendor.
# Known-needed (Dec 25, 2026) plus the rest of the Adreno vendor stack the driver may
# request next once app_profiles resolves: profiler/data-producer/kernel-manager/compiler
# siblings from the standard Adreno blob set. Extras are inert unless sphalLoader is asked
# for them by name; staging them costs one adb pull each and saves a fail-rerun cycle each.
# Deliberately NOT staged: vendor libOpenCL.so / libvulkan_adreno.so / EGL/GLES drivers
# (wrong driver / graphics-only; must never shadow the bundled stack).
OPTIONAL="libadreno_app_profiles.so libgpudataproducer.so libkcl.so libkernelmanager.so libllvm-qgl.so libllvm-glnext.so libq3dtools_adreno.so libq3dtools_esx.so libC2D2.so libc2d30_bltlib.so eglSubDriverAndroid.so"
VENDOR_DIRS="/vendor/lib64 /vendor/lib64/egl /system/vendor/lib64"
APP_ID="${APP_ID:-com.pocketpalai}"

# Resolve a relative OPENCL_BUNDLE against the caller's cwd before cd-ing to the script dir.
case "${OPENCL_BUNDLE:-}" in ""|/*) ;; *) OPENCL_BUNDLE="$PWD/$OPENCL_BUNDLE" ;; esac
cd "$(dirname "$0")" || exit 1
[ -d lib ] && [ -d bin ] || { echo "lib/ and bin/ not found next to this script"; exit 1; }
[ -f lib/libOpenCL.so ] || { echo "lib/libOpenCL.so (vendored ICD loader) missing from artifact"; exit 1; }
adb get-state >/dev/null 2>&1 || { echo "adb is not connected to the phone"; exit 1; }

BUNDLE_DIR=""
if [ "$DRIVER" = "bundled" ]; then
  [ -f lib/libappmodules.so ] || {
    echo "lib/libappmodules.so (bundled-driver shim) missing from artifact;"
    echo "rerun the OpenCL op tests workflow with the updated opencl-tests.yml"
    exit 1
  }
  STAGE="$(mktemp -d)"
  trap 'rm -rf "$STAGE"' EXIT
  SRC="${OPENCL_BUNDLE:-}"
  if [ -z "$SRC" ]; then
    APK_PATH="$(adb shell pm path "$APP_ID" 2>/dev/null | head -n1 | tr -d '\r' | sed 's/^package://')"
    [ -n "$APK_PATH" ] || {
      echo "DRIVER=bundled: $APP_ID is not installed, so its bundled driver cannot be extracted."
      echo "Set OPENCL_BUNDLE to a directory, tarball, or APK holding the 7 driver libraries."
      exit 1
    }
    echo "Extracting bundled OpenCL driver from installed $APP_ID ($APK_PATH)"
    adb pull "$APK_PATH" "$STAGE/app.apk" >/dev/null || exit 1
    SRC="$STAGE/app.apk"
  fi
  if [ -d "$SRC" ]; then
    # Top-level or nested (opencl/arm64-v8a/...) both fine; flattened into staging.
    find "$SRC" -name '*.so' -exec cp -f {} "$STAGE/" \; 2>/dev/null || true
  elif [ -f "$SRC" ]; then
    case "$SRC" in
      *.apk|*.zip)
        # -j junks paths, so top-level and nested .so both land flat in staging.
        unzip -o -q -j "$SRC" '*.so' -d "$STAGE" 2>/dev/null || true
        ;;
      *.tar|*.tar.gz|*.tgz|*.tar.xz|*.txz)
        tar -xf "$SRC" -C "$STAGE" 2>/dev/null || true
        find "$STAGE" -mindepth 2 -name '*.so' -exec mv -f {} "$STAGE/" \; 2>/dev/null || true
        ;;
      *)
        echo "OPENCL_BUNDLE=$SRC: not a directory, .tar/.tar.gz/.tgz/.tar.xz, .zip, or .apk"; exit 1
        ;;
    esac
  else
    echo "OPENCL_BUNDLE=$SRC: no such file or directory"; exit 1
  fi
  for f in $REQUIRED; do
    [ -s "$STAGE/$f" ] || {
      echo "Bundled driver incomplete: $f missing from ${OPENCL_BUNDLE:-installed $APP_ID APK}"
      echo "Needed: $REQUIRED"
      exit 1
    }
  done
  # Discover any other libadreno*.so the phone ships (future/unknown siblings), excluding
  # names already in the required bundle -- vendor copies must never replace bundled ones.
  DISCOVERED="$(adb shell 'ls /vendor/lib64/libadreno*.so /vendor/lib64/egl/libadreno*.so /system/vendor/lib64/libadreno*.so 2>/dev/null' 2>/dev/null | tr -d '\r' | sed 's#.*/##' | sort -u)"
  for f in $DISCOVERED; do
    case " $REQUIRED $OPTIONAL " in *" $f "*) ;; *) OPTIONAL="$OPTIONAL $f" ;; esac
  done
  STAGED_OPT=""; MISSING_OPT=""
  for f in $OPTIONAL; do
    if [ ! -s "$STAGE/$f" ]; then
      for d in $VENDOR_DIRS; do
        if adb pull "$d/$f" "$STAGE/$f" >/dev/null 2>&1 && [ -s "$STAGE/$f" ]; then
          echo "Staged optional vendor library $f from $d"
          break
        fi
      done
    fi
    if [ -s "$STAGE/$f" ]; then STAGED_OPT="$STAGED_OPT $f"; else MISSING_OPT="$MISSING_OPT $f"; rm -f "$STAGE/$f"; fi
  done
  echo "Optional vendor libraries staged:${STAGED_OPT:- none}"
  # Only app_profiles is known-needed; the rest are pre-emptive, so absence is a note, not
  # a failure -- but say it loudly so a later sphal FAILED line is already explained.
  case " $MISSING_OPT " in *" libadreno_app_profiles.so "*)
    echo "WARNING: libadreno_app_profiles.so not found in bundle or vendor dirs; driver may fail to enumerate a platform from the shell" ;;
  esac
  [ -n "$MISSING_OPT" ] && echo "NOTE: candidate vendor libraries not present on this phone (fine unless requested):$MISSING_OPT"
  BUNDLE_DIR="$STAGE"
elif [ "$DRIVER" != "stock" ]; then
  echo "DRIVER=$DRIVER: expected 'bundled' or 'stock'"; exit 1
fi

adb shell "rm -rf $D && mkdir -p $D" || exit 1
adb push lib "$D/" >/dev/null && adb push bin "$D/" >/dev/null || exit 1
adb shell "chmod +x $D/bin/*"

if [ "$DRIVER" = "bundled" ]; then
  # The bundle path must contain /opencl/arm64-v8a/: opencl_bundle.cpp's GOT-patch lookup
  # only recognises libraries loaded from such a path.
  adb shell "mkdir -p $D/opencl/arm64-v8a $D/opencl/vendors" || exit 1
  for f in "$BUNDLE_DIR"/*.so; do
    adb push "$f" "$D/opencl/arm64-v8a/$(basename "$f")" >/dev/null || exit 1
  done
  adb shell "chmod 755 $D/opencl/arm64-v8a/*.so"
  ENVS="OCL_ICD_FILENAMES=pocketpal-bundled-opencl OCL_ICD_VENDORS=$D/opencl/vendors POCKETPAL_OPENCL_DRIVER_DIR=$D/opencl/arm64-v8a LD_PRELOAD=$D/lib/libappmodules.so"
else
  ENVS="OCL_ICD_FILENAMES=${OCL_ICD_FILENAMES:-/vendor/lib64/libOpenCL.so}"
fi
for v in $(env | grep '^GGML_OPENCL_' | cut -d= -f1); do ENVS="$ENVS $v=${!v}"; done

OPARG=""
[ "$OPS" != "ALL" ] && OPARG="-o $OPS"

run_ops() {
  echo "Running on the phone: backend=$BACKEND driver=$DRIVER ops=$OPS env=[$ENVS ]"
  adb shell "cd $D && ulimit -c 0 && $ENVS LD_LIBRARY_PATH=$D/lib timeout 1800 ./bin/test-backend-ops test -b $BACKEND $OPARG" 2>&1 | tee results-opencl.txt
}
adb logcat -c >/dev/null 2>&1 || true
run_ops
# Autodetect: if the backend name was rejected but the driver enumerated devices,
# retry once with the first listed non-CPU device (e.g. GPUOpenCL vs OpenCL across
# llama.cpp versions). Only when BACKEND was not explicitly set by the user.
if [ -z "$BACKEND_EXPLICIT" ] && grep -q "no device named" results-opencl.txt; then
  DETECTED="$(sed -n "s/.*no device named '[^']*' (devices: \([^)]*\)).*/\1/p" results-opencl.txt | head -n1 | tr ',' '\n' | sed 's/^ *//;s/ *$//' | grep -vx CPU | head -n1)"
  if [ -n "$DETECTED" ] && [ "$DETECTED" != "$BACKEND" ]; then
    echo "Backend '$BACKEND' not registered; retrying with detected device '$DETECTED'"
    BACKEND="$DETECTED"
    run_ops
  fi
fi
cp -f results-opencl.txt "results-opencl-$DRIVER.txt" 2>/dev/null || true

echo
echo "################ SUMMARY (paste this) ################"
echo "model: none (synthetic tensors, op tests) backend=$BACKEND driver=$DRIVER ops=$OPS"
if grep -q "Device description" results-opencl.txt; then
  echo "driver check: OK -- $(grep -m1 'Device description' results-opencl.txt | sed 's/^ *//')"
elif grep -q "no device named" results-opencl.txt && grep -q "ggml_opencl: device:" results-opencl.txt; then
  # Driver/platform/device all loaded; only the ggml backend name was wrong.
  echo "driver check: FAILED -- driver loaded ($(grep -m1 'ggml_opencl: device:' results-opencl.txt | sed 's/^ggml_opencl: //')) but backend name '$BACKEND' not registered: $(grep -m1 'no device named' results-opencl.txt) (results below are empty, not passes; rerun with BACKEND=<listed device>)"
  adb logcat -d -s PocketPalOpenCL OpenClDriverManager 2>/dev/null | tail -15
elif grep -q "platform IDs not available\|no device named" results-opencl.txt; then
  echo "driver check: FAILED -- no OpenCL platform/device (results below are empty, not passes)"
  adb logcat -d -s PocketPalOpenCL OpenClDriverManager 2>/dev/null | tail -15
else
  echo "driver check: WARNING -- no device description in log; verify the driver actually loaded"
  adb logcat -d -s PocketPalOpenCL OpenClDriverManager 2>/dev/null | tail -15
fi
echo "================ failures ================"
grep -E "FAIL|NMSE|ERR|not supported: .*0" results-opencl.txt | grep -v "^ *Backend" | head -80
echo "================ totals ================"
grep -E "tests passed|Backend .* (OK|FAIL)" results-opencl.txt | tail -5
