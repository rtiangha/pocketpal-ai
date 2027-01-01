#!/usr/bin/env bash
# v68 F16 HMX tests. Put next to run-ops-adb.sh (the updated one) in the artifact folder.
#
#   ADB=1 ./run-hmx-matrix.sh           # MUL_MAT sweep; each run keeps its own logs
#   CONFIGS="32768:4 128:4" ADB=1 ./run-hmx-matrix.sh    # choose KCHUNK:PRESCALE pairs
#
set -u
cd "$(dirname "$0")" || exit 1
OUT="hmx-logs/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT" || exit 1

CONFIGS="${CONFIGS:-512:8}"
run() { # $1 = label, rest = VAR=value
    local label=$1; shift
    env "$@" LOGDIR="$OUT/$label" ./run-ops-adb.sh MUL_MAT > "$OUT/$label.txt" 2>&1
    printf '%-16s %s\n' "$label" "$(grep -E '^MUL_MAT ' "$OUT/$label/summary.txt" 2>/dev/null || echo 'no result')" | tee -a "$OUT/matrix.txt"
    if grep -q 'DSP session lost' "$OUT/$label/MUL_MAT.log" 2>/dev/null; then
        # the first FAIL after the loss names the test that hung; later errors are fallout
        echo "  DSP HUNG at: $(sed -n '/DSP session lost/,$p' "$OUT/$label/MUL_MAT.log" | grep -m1 -o 'MUL_MAT(.*): FAIL')" | tee -a "$OUT/matrix.txt"
    fi
    grep -E 'ERR =|NMSE|FAIL' "$OUT/$label/MUL_MAT.log" > "$OUT/$label-fails.txt" 2>/dev/null
}
echo "config           op  OK  FAIL  UNSUP  status"
run hvx GGML_HEXAGON_NHMX=0
for c in $CONFIGS; do
    run "k${c%:*}-s${c#*:}" GGML_HEXAGON_HMX_V68=1 GGML_HEXAGON_HMX_KCHUNK="${c%:*}" GGML_HEXAGON_HMX_PRESCALE="${c#*:}"
done
echo
echo "First failures of the first failing HMX run:"
for f in "$OUT"/k*-fails.txt; do
    if grep -q FAIL "$f"; then echo "== $f"; head -n 12 "$f"; break; fi
done
echo "(all logs in $OUT/)"
