#!/usr/bin/env bash
# Shared backend-driver staging for the PocketPal testing scripts. SOURCE this file, do not
# run it. It exists because two of the backends cannot start from a shell process unaided:
#
#   GPUOpenCL  The stock vendor ICD is not shell-usable and cannot build llama.cpp's kernels.
#              The app bundles its own Adreno OpenCL stack behind a loader hook
#              (lib/libappmodules.so shim in the opencl-test-backend-ops artifact, LD_PRELOADed;
#              OCL_ICD_FILENAMES=pocketpal-bundled-opencl). The 7 driver libraries are not in
#              the artifact (CI secret); supply OPENCL_BUNDLE=<dir|tarball|zip|apk> or let the
#              helper extract them from the installed com.pocketpalai APK. Vendor sphal
#              libraries the driver requests at run time (libadreno_app_profiles.so etc.) are
#              staged into the bundle dir, pulled from the phone vendor partition if needed.
#              DRIVER=stock keeps the old OCL_ICD_FILENAMES behaviour for comparison.
#   Vulkan0    Stock driver works unaided. DRIVER=turnip TURNIP_DRIVER=<driver.so|package.zip>
#              loads a custom Turnip driver through libadrenotools, exactly as the app does
#              (RNLLAMA_VK_DRIVER_DIR/NAME/HOOK_DIR/TMP_DIR; hook libraries must be in lib/,
#              i.e. use the vulkan-test-backend-ops artifact). PRESET=default|minimal|safe
#              adds the app's Turnip preset env. Shell-context load is not guaranteed; the
#              summary check says plainly if it fell back to stock.
#   HTP0       Hexagon: no staging; GGML_HEXAGON_* variables are passed through.
#   CPU/none   No staging.
#
# Usage in a script (LOCAL Termux mode is the DEFAULT since Dec 26, 2026;
# ADB=1 selects the old adb staging/execution):
#   D=/data/local/tmp/hexv68            # phone dir; lib/ and bin/ already pushed there
#   . "$(dirname "$0")/driver-env.sh"    # or wherever the helper sits (see pp_source_helper)
#   pp_driver_init "$BACKEND" || exit 1  # stages + pushes driver, sets the variables below
#   adb shell "cd $D && $PP_DRIVER_ENVS LD_LIBRARY_PATH=$D/lib ./bin/<prog> ... -dev $BACKEND"
#   pp_driver_summary "<logfile>"        # in the SUMMARY block
#
# Local mode (default; program runs in this shell, e.g. Termux):
# staging happens in ./.pp-driver/ next to the script instead of through adb, and
# PP_DRIVER_ENVS is a string of VAR=value pairs to prefix the command with (or export).
# Vendor-library pulls are impossible locally; supply them inside OPENCL_BUNDLE.
#
# Sets: PP_DRIVER_KIND (hexagon|opencl|vulkan|cpu), PP_DRIVER_LABEL (for summaries),
#       PP_DRIVER_ENVS (env prefix string for the device run).

# Find and source this helper from a script that may sit in testing-scripts/, scripts/, or
# next to the artifact's lib/ and bin/. Scripts call:  pp_find_helper "$0" || exit 1
# (Defined here too so a copy in either folder works; scripts inline a tiny finder instead,
# since they cannot call a function from a file they have not sourced yet.)



# --help/-h when run directly (this file is normally sourced; sourcing never intercepts args).
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then
  case "${1:-}" in
    -h|--help) sed -n '2,40p' "$0" | sed -e 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "driver-env.sh is sourced by the run scripts, not run directly. Try: $0 --help"; exit 1 ;;
  esac
fi

# --- Execution mode: local by default, ADB=1 opt-in -------------------------------------
# Proven Dec 26, 2026 on the S21: all four backends run directly in Termux once
# LD_LIBRARY_PATH includes lib/ plus the vendor dirs (Hexagon needs libcdsprpc.so).
if [ "${ADB:-0}" = 1 ]; then PP_LOCAL=0; elif [ -z "${PP_LOCAL:-}" ]; then PP_LOCAL=1; fi
export PP_LOCAL
pp_local() { [ "${PP_LOCAL:-1}" = 1 ]; }
pp_mode_label() { if pp_local; then echo local; else echo adb; fi; }
# Check adb only in adb mode; check a file is readable in whichever domain will run it.
pp_check_adb() { pp_local || adb get-state >/dev/null 2>&1 || { echo "adb is not connected to the phone (or drop ADB=1 to run locally)"; return 1; }; }
pp_check_readable() { # $1 = path
    if pp_local; then [ -r "$1" ] || { echo "cannot read $1 locally"; return 1; }
    else adb shell "ls -l '$1'" >/dev/null 2>&1 || { echo "the phone cannot read $1 (use the /sdcard/Download/... path)"; return 1; }; fi
}
# Stage artifact dirs (lib bin [data]) and set D: local D=$PWD, adb D stays /data/local/tmp/...
# Usage: pp_stage [--fresh] lib bin [data]
pp_stage() {
    local fresh=0; [ "${1:-}" = --fresh ] && { fresh=1; shift; }
    if pp_local; then
        D="$PWD"; DIR="$PWD"
        chmod +x bin/* 2>/dev/null || true
        return 0
    fi
    D="${D:-${DIR:-/data/local/tmp/hexv68}}"; DIR="$D"
    if [ "$fresh" = 1 ]; then adb shell "rm -rf $D && mkdir -p $D" || return 1
    else adb shell "mkdir -p $D" || return 1; fi
    local d; for d in "$@"; do adb push "$d" "$D/" >/dev/null || return 1; done
    adb shell "chmod +x $D/bin/*"
}
# Run a command string in the artifact dir with the right library path.
# Caller includes env prefix (e.g. "$ENVS timeout 600 ./bin/prog ...").
pp_exec() {
    if pp_local; then
        ( export LD_LIBRARY_PATH="$PWD/lib:/vendor/lib64:/system/vendor/lib64"; eval "$1" )
    else
        adb shell "cd $D && export LD_LIBRARY_PATH=$D/lib && $1"
    fi
}
# Fetch a file produced by the run ($1 = name under D) to ./$2 (default same name).
pp_fetch() {
    if pp_local; then cp -f "$1" "${2:-$1}" 2>/dev/null || true
    else adb shell "cat $D/$1" > "${2:-$1}" 2>/dev/null || true; fi
}

pp__fail() { echo "driver-env: $*" >&2; return 1; }

pp_driver_init() {
    # $1 = backend/device name as passed to -dev / -b (HTP0, GPUOpenCL, Vulkan0, CPU, none)
    PP_BACKEND="${1:-HTP0}"
    D="${D:-${DIR:-/data/local/tmp/hexv68}}"
    PP_DRIVER_ENVS=""
    PP_DRIVER_LABEL=""
    case "$PP_BACKEND" in
        HTP*|Hexagon*|hexagon*) PP_DRIVER_KIND=hexagon ;;
        GPUOpenCL|OpenCL|opencl*) PP_DRIVER_KIND=opencl ;;
        Vulkan*|vulkan*) PP_DRIVER_KIND=vulkan ;;
        CPU|cpu|none|"") PP_DRIVER_KIND=cpu ;;
        *) PP_DRIVER_KIND=unknown ;;
    esac

    # Pass through backend tuning variables the user exported.
    local v
    case "$PP_DRIVER_KIND" in
        hexagon) for v in $(env | grep '^GGML_HEXAGON_' | cut -d= -f1); do PP_DRIVER_ENVS="$PP_DRIVER_ENVS $v='${!v}'"; done ;;
        opencl)  for v in $(env | grep '^GGML_OPENCL_' | cut -d= -f1); do PP_DRIVER_ENVS="$PP_DRIVER_ENVS $v=${!v}"; done ;;
        vulkan)  for v in $(env | grep -E '^(GGML_VK_|RNLLAMA_VK_)' | cut -d= -f1); do
                     case "$v" in RNLLAMA_VK_DRIVER_DIR|RNLLAMA_VK_DRIVER_NAME|RNLLAMA_VK_HOOK_DIR|RNLLAMA_VK_TMP_DIR)
                         [ "${DRIVER:-stock}" = turnip ] && continue ;; esac
                     PP_DRIVER_ENVS="$PP_DRIVER_ENVS $v=${!v}"
                 done ;;
    esac

    case "$PP_DRIVER_KIND" in
        cpu)     PP_DRIVER_LABEL="cpu (no driver staging)"; return 0 ;;
        hexagon) PP_DRIVER_LABEL="hexagon (HTP, no driver staging)"; return 0 ;;
        unknown) PP_DRIVER_LABEL="unknown backend '$PP_BACKEND' (no driver staging; if it needs a custom driver, this run will fail to enumerate it)"; return 0 ;;
        opencl)  pp__opencl_init ;;
        vulkan)  pp__vulkan_init ;;
    esac
}

# --- OpenCL -------------------------------------------------------------------------------

pp__opencl_init() {
    local DRIVER="${DRIVER:-bundled}"
    if [ "$DRIVER" = stock ]; then
        PP_DRIVER_ENVS="OCL_ICD_FILENAMES=${OCL_ICD_FILENAMES:-/vendor/lib64/libOpenCL.so} $PP_DRIVER_ENVS"
        PP_DRIVER_LABEL="opencl:stock (known not to enumerate from shell on the S21)"
        return 0
    fi
    [ "$DRIVER" = bundled ] || { pp__fail "DRIVER=$DRIVER: expected 'bundled' or 'stock' for OpenCL"; return 1; }
    [ -f lib/libappmodules.so ] || {
        pp__fail "lib/libappmodules.so (bundled-driver shim) missing next to this script."
        pp__fail "Run from the opencl-test-backend-ops artifact folder (its lib/ has the shim and"
        pp__fail "the vendored ICD loader); the hexagon/vulkan artifacts cannot start OpenCL."
        return 1
    }
    [ -f lib/libOpenCL.so ] || { pp__fail "lib/libOpenCL.so (vendored ICD loader) missing from artifact"; return 1; }

    local REQUIRED="libOpenCL_adreno.so libCB.so libgsl.so libadreno_utils.so libllvm-qcom.so libadreno_compiler_cl.so libdmabufheap.so"
    local OPTIONAL="libadreno_app_profiles.so libgpudataproducer.so libkcl.so libkernelmanager.so libllvm-qgl.so libllvm-glnext.so libq3dtools_adreno.so libq3dtools_esx.so libC2D2.so libc2d30_bltlib.so eglSubDriverAndroid.so"
    local APP_ID="${APP_ID:-com.pocketpalai}"
    local STAGE SRC f d
    STAGE="$(mktemp -d)" || return 1
    PP__STAGE_DIRS="${PP__STAGE_DIRS:-} $STAGE"
    trap 'rm -rf $PP__STAGE_DIRS' EXIT

    SRC="${OPENCL_BUNDLE:-}"
    case "$SRC" in ""|/*) ;; *) SRC="$PP_CALLER_CWD/$SRC" ;; esac
    if [ -z "$SRC" ]; then
        if [ "${PP_LOCAL:-0}" = 1 ]; then
            pp__fail "local mode: set OPENCL_BUNDLE to a directory/tarball/zip/APK holding the 7 driver libraries (no adb to extract the installed app)"
            return 1
        fi
        local APK_PATH
        APK_PATH="$(adb shell pm path "$APP_ID" 2>/dev/null | head -n1 | tr -d '\r' | sed 's/^package://')"
        [ -n "$APK_PATH" ] || {
            pp__fail "$APP_ID is not installed, so its bundled OpenCL driver cannot be extracted."
            pp__fail "Set OPENCL_BUNDLE to a directory, tarball, zip, or APK holding the 7 driver libraries."
            return 1
        }
        echo "Extracting bundled OpenCL driver from installed $APP_ID ($APK_PATH)"
        adb pull "$APK_PATH" "$STAGE/app.apk" >/dev/null || return 1
        SRC="$STAGE/app.apk"
    fi
    if [ -d "$SRC" ]; then
        find "$SRC" -name '*.so' -exec cp -f {} "$STAGE/" \; 2>/dev/null || true
    elif [ -f "$SRC" ]; then
        case "$SRC" in
            *.apk|*.zip) unzip -o -q -j "$SRC" '*.so' -d "$STAGE" 2>/dev/null || true ;;
            *.tar|*.tar.gz|*.tgz|*.tar.xz|*.txz)
                tar -xf "$SRC" -C "$STAGE" 2>/dev/null || true
                find "$STAGE" -mindepth 2 -name '*.so' -exec mv -f {} "$STAGE/" \; 2>/dev/null || true ;;
            *) pp__fail "OPENCL_BUNDLE=$SRC: not a directory, .tar/.tar.gz/.tgz/.tar.xz, .zip, or .apk"; return 1 ;;
        esac
    else
        pp__fail "OPENCL_BUNDLE=$SRC: no such file or directory"; return 1
    fi
    for f in $REQUIRED; do
        [ -s "$STAGE/$f" ] || {
            pp__fail "bundled OpenCL driver incomplete: $f missing from ${OPENCL_BUNDLE:-installed $APP_ID APK}"
            pp__fail "Needed: $REQUIRED"
            return 1
        }
    done

    if [ "${PP_LOCAL:-0}" != 1 ]; then
        # Vendor sphal libraries the driver requests at run time; stage copies so the
        # bundle-dir-first lookup in opencl_bundle.cpp finds them from a shell process.
        local DISCOVERED STAGED_OPT="" MISSING_OPT=""
        DISCOVERED="$(adb shell 'ls /vendor/lib64/libadreno*.so /vendor/lib64/egl/libadreno*.so /system/vendor/lib64/libadreno*.so 2>/dev/null' 2>/dev/null | tr -d '\r' | sed 's#.*/##' | sort -u)"
        for f in $DISCOVERED; do
            case " $REQUIRED $OPTIONAL " in *" $f "*) ;; *) OPTIONAL="$OPTIONAL $f" ;; esac
        done
        for f in $OPTIONAL; do
            if [ ! -s "$STAGE/$f" ]; then
                for d in /vendor/lib64 /vendor/lib64/egl /system/vendor/lib64; do
                    if adb pull "$d/$f" "$STAGE/$f" >/dev/null 2>&1 && [ -s "$STAGE/$f" ]; then
                        echo "Staged optional vendor library $f from $d"; break
                    fi
                done
            fi
            if [ -s "$STAGE/$f" ]; then STAGED_OPT="$STAGED_OPT $f"; else MISSING_OPT="$MISSING_OPT $f"; rm -f "$STAGE/$f"; fi
        done
        echo "Optional vendor libraries staged:${STAGED_OPT:- none}"
        case " $MISSING_OPT " in *" libadreno_app_profiles.so "*)
            echo "WARNING: libadreno_app_profiles.so not found in bundle or vendor dirs; driver may fail to enumerate a platform from the shell" ;;
        esac
        [ -n "$MISSING_OPT" ] && echo "NOTE: candidate vendor libraries not present on this phone (fine unless requested):$MISSING_OPT"
    fi

    if [ "${PP_LOCAL:-0}" = 1 ]; then
        # The bundle path must contain /opencl/arm64-v8a/ (GOT-patch lookup in the shim).
        local LOCAL_D="$PWD/.pp-driver"
        mkdir -p "$LOCAL_D/opencl/arm64-v8a" "$LOCAL_D/opencl/vendors" || return 1
        cp -f "$STAGE"/*.so "$LOCAL_D/opencl/arm64-v8a/" || return 1
        [ -s "$LOCAL_D/opencl/arm64-v8a/libadreno_app_profiles.so" ] || \
            echo "WARNING: libadreno_app_profiles.so not in OPENCL_BUNDLE; vendor copy is not readable from Termux, driver may fail to enumerate (include it in the bundle/APK)"
        PP_DRIVER_ENVS="OCL_ICD_FILENAMES=pocketpal-bundled-opencl OCL_ICD_VENDORS=$LOCAL_D/opencl/vendors POCKETPAL_OPENCL_DRIVER_DIR=$LOCAL_D/opencl/arm64-v8a LD_PRELOAD=$PWD/lib/libappmodules.so $PP_DRIVER_ENVS"
    else
        adb shell "mkdir -p $D/opencl/arm64-v8a $D/opencl/vendors" || return 1
        for f in "$STAGE"/*.so; do
            adb push "$f" "$D/opencl/arm64-v8a/$(basename "$f")" >/dev/null || return 1
        done
        adb shell "chmod 755 $D/opencl/arm64-v8a/*.so"
        PP_DRIVER_ENVS="OCL_ICD_FILENAMES=pocketpal-bundled-opencl OCL_ICD_VENDORS=$D/opencl/vendors POCKETPAL_OPENCL_DRIVER_DIR=$D/opencl/arm64-v8a LD_PRELOAD=$D/lib/libappmodules.so $PP_DRIVER_ENVS"
    fi
    PP_DRIVER_LABEL="opencl:bundled (app Adreno stack via libappmodules shim)"
    return 0
}

# --- Vulkan -------------------------------------------------------------------------------

pp__vulkan_init() {
    local DRIVER="${DRIVER:-stock}"
    # Presets mirror ENV_PRESETS in src/screens/SettingsScreen/TurnipDriverRow.tsx.
    local PRESET_ENVS=""
    case "${PRESET:-default}" in
        default) ;;
        minimal) PRESET_ENVS="GGML_VK_DISABLE_F16=1 GGML_VK_DISABLE_INTEGER_DOT_PRODUCT=1 GGML_VK_DISABLE_FUSION=1" ;;
        safe)    PRESET_ENVS="GGML_VK_DISABLE_QUANT_GET_ROWS=1 GGML_VK_UNSUPPORTED_TYPES=Q6_K,Q2_K,Q3_K,IQ1_S,IQ1_M,IQ2_XXS,IQ2_XS,IQ2_S,IQ3_XXS,IQ3_S,IQ4_XS GGML_VK_DISABLE_QUANT_SET_ROWS=1 RNLLAMA_VK_NO_WG512=1" ;;
        *) pp__fail "unknown PRESET=${PRESET} (default|minimal|safe)"; return 1 ;;
    esac
    PP_DRIVER_ENVS="$PRESET_ENVS $PP_DRIVER_ENVS"

    if [ "$DRIVER" = stock ]; then
        PP_DRIVER_LABEL="vulkan:stock preset=${PRESET:-default}"
        return 0
    fi
    [ "$DRIVER" = turnip ] || { pp__fail "DRIVER=$DRIVER: expected 'stock' or 'turnip' for Vulkan"; return 1; }
    local hook
    for hook in libhook_impl.so libmain_hook.so libfile_redirect_hook.so libgsl_alloc_hook.so; do
        [ -e "lib/$hook" ] || {
            pp__fail "lib/$hook missing: run from the vulkan-test-backend-ops artifact folder"
            pp__fail "(Turnip harness build); the hexagon/opencl artifacts cannot load Turnip."
            return 1
        }
    done
    [ -n "${TURNIP_DRIVER:-}" ] || { pp__fail "DRIVER=turnip needs TURNIP_DRIVER=/path/to/driver.so (or driver-package.zip)"; return 1; }
    local TD="$TURNIP_DRIVER"
    case "$TD" in /*) ;; *) TD="$PP_CALLER_CWD/$TD" ;; esac
    [ -f "$TD" ] || { pp__fail "TURNIP_DRIVER=$TD not found"; return 1; }

    local DRV_SO="$TD" DRV_NAME="${TURNIP_DRIVER_NAME:-}" TMPDRV=""
    case "$TD" in
        *.zip)
            command -v unzip >/dev/null || { pp__fail "unzip needed to read the driver package"; return 1; }
            TMPDRV="$(mktemp -d)" || return 1
            PP__STAGE_DIRS="${PP__STAGE_DIRS:-} $TMPDRV"
            trap 'rm -rf $PP__STAGE_DIRS' EXIT
            unzip -o -q "$TD" -d "$TMPDRV" || { pp__fail "could not unzip $TD"; return 1; }
            if [ -z "$DRV_NAME" ]; then
                [ -f "$TMPDRV/meta.json" ] || { pp__fail "driver package has no meta.json (set TURNIP_DRIVER_NAME)"; return 1; }
                DRV_NAME="$(sed -n 's/.*"libraryName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$TMPDRV/meta.json" | head -n1)"
                [ -n "$DRV_NAME" ] || { pp__fail "meta.json has no usable libraryName (set TURNIP_DRIVER_NAME)"; return 1; }
            fi
            DRV_SO="$(find "$TMPDRV" -name "$DRV_NAME" | head -n1)"
            [ -n "$DRV_SO" ] || { pp__fail "driver package does not contain $DRV_NAME"; return 1; }
            ;;
        *) [ -n "$DRV_NAME" ] || DRV_NAME="$(basename "$TD")" ;;
    esac

    if [ "${PP_LOCAL:-0}" = 1 ]; then
        local LOCAL_D="$PWD/.pp-driver"
        mkdir -p "$LOCAL_D/driver" "$LOCAL_D/tmp" || return 1
        cp -f "$DRV_SO" "$LOCAL_D/driver/$DRV_NAME" || return 1
        PP_DRIVER_ENVS="RNLLAMA_VK_DRIVER_DIR=$LOCAL_D/driver RNLLAMA_VK_DRIVER_NAME=$DRV_NAME RNLLAMA_VK_HOOK_DIR=$PWD/lib RNLLAMA_VK_TMP_DIR=$LOCAL_D/tmp $PP_DRIVER_ENVS"
    else
        adb shell "mkdir -p $D/driver $D/tmp" || return 1
        adb push "$DRV_SO" "$D/driver/$DRV_NAME" >/dev/null || return 1
        adb shell "chmod 755 $D/driver/$DRV_NAME"
        PP_DRIVER_ENVS="RNLLAMA_VK_DRIVER_DIR=$D/driver RNLLAMA_VK_DRIVER_NAME=$DRV_NAME RNLLAMA_VK_HOOK_DIR=$D/lib RNLLAMA_VK_TMP_DIR=$D/tmp $PP_DRIVER_ENVS"
    fi
    PP_DRIVER_LABEL="vulkan:turnip:$DRV_NAME preset=${PRESET:-default}"
    return 0
}

# --- Summary ------------------------------------------------------------------------------

# Echo the driver line for a SUMMARY block. $1 = log file of the device run (optional;
# used for the loaded/fell-back check where the log can prove it).
pp_driver_summary() {
    echo "driver: ${PP_DRIVER_LABEL:-?} backend=${PP_BACKEND:-?}"
    local log="${1:-}"
    [ -n "$log" ] && [ -f "$log" ] || return 0
    case "${PP_DRIVER_KIND:-}" in
        opencl)
            if grep -q "ggml_opencl: device:" "$log"; then
                echo "driver check: OK -- $(grep -m1 'ggml_opencl: device:' "$log" | sed 's/^ggml_opencl: //')"
            elif grep -qiE "platform IDs not available|no device named" "$log"; then
                echo "driver check: FAILED -- no OpenCL platform/device enumerated (results are empty, not passes)"
            else
                echo "driver check: WARNING -- no OpenCL device line in log; verify the driver actually loaded"
            fi
            ;;
        vulkan)
            case "${DRIVER:-stock}" in
                turnip)
                    if grep -qiE 'opening custom driver' "$log" && grep -qiE 'Mesa|Turnip|Freedreno' "$log"; then
                        echo "driver check: Turnip loaded (custom-driver loader opened, Mesa/Turnip device reported)"
                    else
                        echo "driver check: WARNING -- no Mesa/Turnip device in the log; likely fell back to the STOCK driver. Do not read these results as Turnip results."
                        grep -iE 'custom driver|adrenotools|system driver|Found [0-9]+ Vulkan|Adreno \(TM\)' "$log" | head -5
                    fi
                    ;;
                *) grep -m1 -iE 'Found [0-9]+ Vulkan|ggml_vulkan: 0 =' "$log" | sed 's/^/driver check: /' ;;
            esac
            ;;
    esac
}

# Caller's cwd, captured before scripts cd to their own folder, so relative
# OPENCL_BUNDLE / TURNIP_DRIVER paths resolve where the user typed them.
PP_CALLER_CWD="${PP_CALLER_CWD:-$PWD}"
