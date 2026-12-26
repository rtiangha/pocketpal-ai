#!/usr/bin/env bash
# llama-bench on the phone, locally in Termux by default (ADB=1 for adb), with the PocketPal in-app Benchmark defaults:
# PP 512 / TG 128 / PL 1 / Rep 3, batch+ubatch 512, flash attention on, 4 CPU threads,
# 99 GPU layers. Same measurement shape as the app (which reimplements it natively);
# treat CLI numbers as their own baseline, not interchangeable with app screenshots
# (llama-bench sizes KV from pp+tg; the app ctx 16384 has no CLI equivalent).
#
#   ./run-bench-adb.sh /sdcard/Download/model.gguf
#   BACKEND=Vulkan0 DRIVER=turnip TURNIP_DRIVER=~/turnip.zip PRESET=safe ./run-bench-adb.sh /sdcard/Download/model.gguf
#   BACKEND=GPUOpenCL ./run-bench-adb.sh /sdcard/Download/model.gguf   # OPENCL_BUNDLE= or installed-app extraction
#   BACKEND=CPU ./run-bench-adb.sh /sdcard/Download/model.gguf
#
# Run from the matching artifact folder (hexagon-v68-/vulkan-/opencl-test-backend-ops)
# so lib/ has that backend + driver shim. Local by default; ADB=1 uses adb.
#
# Options (environment variables; defaults are the PocketPal Benchmark defaults):
#   BACKEND=HTP0    device: HTP0 (default), Vulkan0, GPUOpenCL, or CPU
#   PP=512          prompt-processing tokens      TG=128   generation tokens
#   PL=1            parallel sequences (llama-bench is single-sequence; PL!=1 warns and is ignored)
#   REP=3           repetitions (averaged)        NGL=99   offloaded layers (0 for BACKEND=CPU)
#   BATCH=512       batch size                    UBATCH=512  micro-batch size
#   FA=on           flash attention: on (default), off, or auto
#   THREADS=4       CPU threads
#   CTK= / CTV=     KV cache types, e.g. CTK=q8_0 CTV=q8_0 (unset = f16/f16)
#   OT=             tensors kept on CPU, e.g. OT='ffn_down=CPU'
#   EXTRA=          extra llama-bench flags appended verbatim
#   DRIVER/PRESET/TURNIP_DRIVER/OPENCL_BUNDLE: driver staging, as in run-perplexity-adb.sh.
#   GGML_HEXAGON_*/GGML_OPENCL_*/GGML_VK_*/RNLLAMA_VK_* are passed through.
#
# Log: bench-<backend>-<model>.log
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

tophone() {
    # Local mode runs in Termux: keep the path as typed. Only adb needs phone paths.
    if [ "${ADB:-0}" != 1 ] && [ "${PP_LOCAL:-1}" = 1 ]; then echo "$1"; return; fi
    case "$1" in
        */storage/downloads/*) echo "/sdcard/Download/${1##*/storage/downloads/}" ;;
        */storage/shared/*)    echo "/sdcard/${1##*/storage/shared/}" ;;
        *)                     echo "$1" ;;
    esac
}
MODEL="$(tophone "${1:?usage: $0 /sdcard/Download/model.gguf}")"
BACKEND="${BACKEND:-HTP0}"; PP="${PP:-512}"; TG="${TG:-128}"; PL="${PL:-1}"; REP="${REP:-3}"
BATCH="${BATCH:-512}"; UBATCH="${UBATCH:-512}"; FA="${FA:-on}"; THREADS="${THREADS:-4}"
case "$BACKEND" in CPU|cpu|none) NGL="${NGL:-0}" ;; *) NGL="${NGL:-99}" ;; esac
[ "$PL" = "1" ] || echo "!! PL=$PL ignored: llama-bench runs a single sequence (app PL is 1 in normal use)"

PP_CALLER_CWD="$PWD"
for _pp_h in "$(dirname "$0")/driver-env.sh" "$(dirname "$0")/../scripts/driver-env.sh" \
             "$(dirname "$0")/scripts/driver-env.sh" "$(dirname "$0")/testing-scripts/driver-env.sh" \
             "./driver-env.sh" "./scripts/driver-env.sh" "./testing-scripts/driver-env.sh"; do
    [ -f "$_pp_h" ] && { . "$_pp_h"; break; }
done
command -v pp_driver_init >/dev/null || { echo "driver-env.sh not found next to this script (copy it from the testing-scripts bundle)"; exit 1; }
D=/data/local/tmp/hexv68
NAME=$(basename "$MODEL" .gguf)
DEVLOG="$(echo "$BACKEND" | tr '[:upper:]' '[:lower:]')"
LOG="bench-$DEVLOG-$NAME.log"

cd "$(dirname "$0")" || exit 1
[ -d lib ] && [ -d bin ] || { echo "lib/ and bin/ must be next to this script (run from the artifact folder)"; exit 1; }
[ -f bin/llama-bench ] || { echo "bin/llama-bench missing: rebuild the $BACKEND test workflow artifact (llama-bench target added Dec 26, 2026)"; exit 1; }
pp_check_adb || exit 1
pp_check_readable "$MODEL" || exit 1
pp_stage lib bin || exit 1
# Turnip + flash attention device-loses at bench shape (Dec 26, 2026); warn, do not block.
case "$BACKEND:${DRIVER:-}:$FA" in Vulkan0:turnip:on|Vulkan0:turnip:auto) echo "!! WARNING: FA=$FA on Turnip device-lost at bench shape Dec 26, 2026; FA=off completed";; esac

pp_driver_init "$BACKEND" || exit 1
case "$BACKEND" in CPU|cpu|none) DEVOPT="-dev none" ;; *) DEVOPT="-dev $BACKEND" ;; esac
ARGS="-m '$MODEL' -p $PP -n $TG -r $REP -ngl $NGL $DEVOPT -b $BATCH -ub $UBATCH -fa $FA -t $THREADS"
[ -n "${CTK:-}" ] && ARGS="$ARGS -ctk $CTK"
[ -n "${CTV:-}" ] && ARGS="$ARGS -ctv $CTV"
[ -n "${OT:-}" ] && ARGS="$ARGS -ot '$OT'"
[ -n "${EXTRA:-}" ] && ARGS="$ARGS $EXTRA"

echo "== bench: $NAME backend=$BACKEND pp=$PP tg=$TG rep=$REP batch=$BATCH ubatch=$UBATCH fa=$FA threads=$THREADS ngl=$NGL =="
pp_exec "$PP_DRIVER_ENVS timeout 3300 ./bin/llama-bench $ARGS; echo __EXIT__=\$?" 2>&1 | tee "$LOG"
REMOTE_EXIT="$(grep -o '__EXIT__=[0-9]*' "$LOG" | tail -1 | cut -d= -f2)"

echo
echo "################ SUMMARY (paste this) ################"
echo "model: $(basename "$MODEL") ($MODEL) backend=$BACKEND"
echo "pp=$PP tg=$TG pl=$PL rep=$REP batch=$BATCH ubatch=$UBATCH fa=$FA threads=$THREADS ngl=$NGL${CTK:+ ctk=$CTK}${CTV:+ ctv=$CTV}"
pp_driver_summary "$LOG"
echo "exit: mode=$(pp_mode_label) remote=${REMOTE_EXIT:-unknown}"
# llama-bench markdown table rows: | model | size | params | backend | ngl | pp512 | 46.74 ± 0.10 |
grep -E "^\|.*\| *(pp|tg)[0-9]+ *\|" "$LOG" | sed -E 's/^\| *//; s/ *\| */ | /g' || true
grep -E "^\|.*\| *(pp|tg)[0-9]+ *\|" "$LOG" >/dev/null || {
    echo "!! no pp/tg result rows in $LOG; last lines:"
    tail -5 "$LOG"
}
PROBLEMS='GGML_ASSERT|ggml_abort|CRASHED|Segmentation|terminate called|device lost|failed to (load|allocate|open|create|map)|cannot (load|open)'
if grep -qiE "$PROBLEMS" "$LOG"; then echo "!! problems logged in $LOG:"; grep -iE "$PROBLEMS" "$LOG" | head -5; fi
[ "${REMOTE_EXIT:-1}" = "0" ] || exit 1
