#!/usr/bin/env bash
# v68 F16 HMX tests. Put next to run-ops-adb.sh (the updated one) in the artifact folder.
#
#   ADB=1 ./run-hmx-matrix.sh probe     # raw HMX arithmetic (needs the latest llama.rn patch)
#   ADB=1 ./run-hmx-matrix.sh           # MUL_MAT sweep; each run keeps its own logs
#   CONFIGS="32768:4 128:4" ADB=1 ./run-hmx-matrix.sh    # choose KCHUNK:PRESCALE pairs
#
# KCHUNK=32768 means K is never split for these tests, so there is no scalar epilogue.
set -u
cd "$(dirname "$0")" || exit 1
OUT="hmx-logs/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT" || exit 1

f16() { # fp16 bit pattern (hex) -> decimal
    awk -v h=$((16#$1)) 'BEGIN { s = h >= 32768 ? -1 : 1; h %= 32768; e = int(h / 1024); m = h % 1024
        if (e == 31) { print (m ? "nan" : (s < 0 ? "-inf" : "inf")); exit }
        printf "%.9g", s * (e ? (1 + m / 1024) * 2 ^ (e - 15) : m * 2 ^ -24) }'
}

if [ "${1:-}" = probe ]; then
    ls lib/*.so bin/* | grep -v htp | xargs grep -a -l 'HMXPROBE read failed' >/dev/null 2>&1 ||
        { echo "This artifact was not built from the latest patch (no probe reader in lib/)."; exit 1; }
    LOGDIR="$OUT/probe" GGML_HEXAGON_HMX_V68=1 GGML_HEXAGON_HMX_KCHUNK=1 GGML_HEXAGON_HMX_PRESCALE=0 \
        ./run-ops-adb.sh MUL_MAT > "$OUT/probe.txt" 2>&1
    grep -o 'HMXPROBE.*' "$OUT/probe/MUL_MAT.log" > "$OUT/probe-raw.txt"
    if ! grep -q 'HMXPROBE r=.* s=' "$OUT/probe-raw.txt"; then
        echo "No probe results. Send these lines:"
        grep -E 'HMXPROBE|hmx|HMX|error|FAIL' "$OUT/probe/MUL_MAT.log" | head -n 15
        tail -n 5 "$OUT/probe/MUL_MAT.log"
        exit 1
    fi
    echo "reps scale x y x2 | expected got [raw]"
    sed -n 's/^HMXPROBE r=\([0-9]*\) s=\([0-9a-f]*\) x=\([0-9a-f]*\) y=\([0-9a-f]*\) z=\([0-9a-f]*\) o=\([0-9a-f ]*\).*/\1 \2 \3 \4 \5 \6/p' "$OUT/probe-raw.txt" |
    while read -r r sc x y z a b; do
        sv=$(f16 "$sc"); xv=$(f16 "$x"); yv=$(f16 "$y"); zv=$(f16 "$z")
        ev=$(awk -v r="$r" -v s="$sv" -v x="$xv" -v y="$yv" -v z="$zv" 'BEGIN { printf "%.7g", 32 * r * (x + z) * y * s }')
        echo "$r $sv $xv $yv $zv | $ev $(f16 "$a") [$a $b]"
    done | tee "$OUT/probe-table.txt"
    echo "(saved in $OUT/)"
    exit 0
fi

CONFIGS="${CONFIGS:-32768:0 32768:1 32768:2 32768:3 32768:4 32768:6 32:4 128:4}"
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
