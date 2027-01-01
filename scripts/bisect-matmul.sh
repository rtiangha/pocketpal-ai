#!/usr/bin/env bash
# Which LFM matmuls need f32 accumulation / dp4a? Turns the model gate OFF (the failing path), then
# moves one group of weights at a time to the CPU. The group that brings perplexity back is a culprit.
#
#   BACKEND=GPUOpenCL OPENCL_BUNDLE=... ./bisect-matmul.sh /sdcard/Download/model.gguf
#   BACKEND=Vulkan0 DRIVER=turnip TURNIP_DRIVER=... ./bisect-matmul.sh /sdcard/Download/model.gguf
#
# Put next to the updated run-perplexity-adb.sh. Takes the same ADB, CHUNKS and CTX variables.
# ONLY="gate-off ffn_down" runs just those rows.
set -u
MODEL="${1:?usage: BACKEND=GPUOpenCL|Vulkan0 $0 /sdcard/Download/model.gguf}"
cd "$(dirname "$0")" || exit 1
case "${BACKEND:-}" in
    GPUOpenCL) VAR=GGML_OPENCL_FORCE_Q4_0_DP4A ;;
    Vulkan0)   VAR=GGML_VK_FORCE_F32ACC ;;
    *) echo "set BACKEND=GPUOpenCL or BACKEND=Vulkan0"; exit 1 ;;
esac
export BACKEND KLD=1 FA=off CHUNKS="${CHUNKS:-4}" CTX="${CTX:-512}" EXTRA_ARGS="--no-op-offload"
export PRESET="${PRESET:-default}"
NAME=$(basename "$MODEL" .gguf)
DEVLOG=$(echo "$BACKEND" | tr '[:upper:]' '[:lower:]')
OUT="bisect-logs/$(date +%Y%m%d-%H%M%S)-$DEVLOG"
mkdir -p "$OUT" || exit 1

run() { # label, gate (0/1), tensors to keep on the CPU
    case " ${ONLY:-$1} " in *" $1 "*) ;; *) return ;; esac
    local log="ppl-$DEVLOG-$NAME.log" ppl kld
    rm -f "$log"
    env "$VAR=$2" OT="$3" ./run-perplexity-adb.sh "$MODEL" > "$OUT/$1.summary" 2>&1
    cp "$log" "$OUT/$1.log" 2>/dev/null
    ppl=$(grep -E '(ETA|^ *[0-9]+) .*±' "$OUT/$1.log" 2>/dev/null | tail -n 1 | sed -E 's/.*ETA +//' | awk '{print $2}')
    kld=$(grep -oE 'Mean +KLD: +[0-9.]+' "$OUT/$1.log" 2>/dev/null | awk '{print $NF}')
    printf '%-12s %-10s %s\n' "$1" "${ppl:-no-result}" "${kld:--}" | tee -a "$OUT/table.txt"
    [ -n "$ppl" ] || { echo "  why (end of $OUT/$1.summary):"; tail -n 6 "$OUT/$1.summary" | sed 's/^/    /'; }
}

echo "run          PPL        mean KLD      (CPU reference is in the first run's summary)"
run gate-on   1 ""
grep -E 'Final estimate' "$OUT/gate-on.summary" 2>/dev/null | sed 's/.*Final/  CPU: Final/'
run gate-off  0 ""
run ffn_gate  0 'ffn_gate=CPU'
run ffn_up    0 'ffn_up=CPU'
run ffn_down  0 'ffn_down=CPU'
run ffn_all   0 'ffn_(gate|up|down)=CPU'
run shortconv 0 'shortconv=CPU'
run in_proj   0 'shortconv\.in_proj=CPU'
run out_proj  0 'shortconv\.out_proj=CPU'
run attn      0 'attn_(q|k|v|qkv|output|gate)=CPU'
run head      0 'token_embd=CPU,output\.weight=CPU'
run all       0 'ffn_=CPU,shortconv=CPU,attn_=CPU,token_embd=CPU,output\.weight=CPU'
echo "(logs in $OUT/)"
