import type {GGUFMetadata} from './types';

/**
 * Keeps a model that would not fit the Hexagon NPU from failing to load.
 *
 * The DSP can only map a limited amount of memory at once (about 2 GB for weights, KV cache and compute
 * buffers together on a Snapdragon 888). Without flash attention the compute buffer holds the attention
 * scores, n_ctx x n_ubatch x n_head floats, which for a model with many heads and no grouped-query
 * attention (Llama 3.2 1B has 32 heads) reaches 1 GiB at a 16K context and a 512 micro-batch: the buffer
 * cannot be mapped and the model fails to load.
 *
 * The other big compute buffer is the logits: n_vocab x n_ubatch floats are reserved for the worst case
 * (every token of a micro-batch produces logits) whatever the flash attention setting. For a large vocabulary
 * (Qwen3.5: 248,320) that is 485 MiB at a 512 micro-batch, which on top of the weights and KV cache is
 * enough to make the context fail to allocate. Measured on a Snapdragon 888: the compute buffer is about
 * n_vocab x n_ubatch x 4 bytes + 8 MiB with flash attention on (LFM3: 258 MiB, Qwen3.5: 493 MiB).
 *
 * When the Hexagon is selected, flash attention is off and the scores would exceed a budget, shrink the
 * micro-batch (it only changes how the prompt is chunked, not the result) down to a floor, and only if that
 * is not enough switch flash attention on. The micro-batch is then also shrunk until the weights plus the
 * largest compute buffer fit a budget.
 */

/** Largest attention-score buffer we allow on the Hexagon without flash attention. */
export const HEXAGON_ATTN_SCORES_BUDGET_BYTES = 256 * 1024 * 1024;

/**
 * Weights plus the largest compute buffer (attention scores or logits) we allow on the Hexagon. A load with
 * 1599 MiB mapped in total worked and 1914 MiB failed (Snapdragon 888); the KV cache and recurrent state
 * are not part of this estimate, which is why it sits well below the failing size.
 */
export const HEXAGON_WEIGHTS_PLUS_COMPUTE_BUDGET_BYTES = 1500 * 1024 * 1024;

/** Largest logits buffer allowed when the model size is not known. */
export const HEXAGON_LOGITS_BUDGET_BYTES = 256 * 1024 * 1024;

/** Weights on the Hexagon are a little larger than the file (repacked tiles): LFM3 1.09 GB -> 1141 MiB. */
const WEIGHTS_SIZE_FACTOR = 1.1;

/** The micro-batch is not reduced below this. */
export const HEXAGON_MIN_UBATCH = 128;

/** Used when the model's head count is unknown (the conservative, common upper end). */
const ASSUMED_N_HEAD = 32;

/**
 * Vocabulary sizes assumed when the GGUF metadata names none (n_vocab is 0
 * then; see parseGGUFMetadata). Only the architectures whose logits buffer
 * is large enough to matter here are listed; anything else stays unknown
 * and the logits rule below does not apply.
 */
const ARCH_DEFAULT_VOCAB: Record<string, number> = {
  lfm3: 128000,
  qwen35: 248320,
  gemma3: 262208,
};

export type FlashAttnType = 'auto' | 'on' | 'off';

export interface HexagonSafeguardInput {
  devices?: string[];
  n_ctx: number;
  n_ubatch: number;
  flash_attn_type: FlashAttnType;
  /** Size of the model file in bytes, when known. */
  model_size_bytes?: number;
}

export interface HexagonSafeguardResult {
  n_ubatch: number;
  flash_attn_type: FlashAttnType;
  /** Human-readable descriptions of what was changed; empty when nothing was. */
  notes: string[];
}

export function isHexagonSelection(devices?: string[]): boolean {
  return !!devices?.some(name => name.startsWith('HTP'));
}

function positiveNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Bytes of attention scores (f32) the compute graph needs without flash attention. */
export function estimateAttnScoresBytes(
  nCtx: number,
  nUBatch: number,
  metadata?: GGUFMetadata,
): number {
  const nHead = positiveNumber(metadata?.n_head) ?? ASSUMED_N_HEAD;
  // Do not cap by sliding_window: hybrid models (LFM3: window 256 on some
  // layers only) still allocate full-context scores on their non-SWA layers,
  // and the metadata does not say whether every layer is sliding-window.
  return nCtx * nUBatch * nHead * 4;
}

/** Bytes of logits (f32) reserved for a micro-batch, or undefined when the vocabulary size is unknown. */
export function estimateLogitsBytes(
  nUBatch: number,
  metadata?: GGUFMetadata,
): number | undefined {
  const nVocab =
    positiveNumber(metadata?.n_vocab) ??
    (metadata ? ARCH_DEFAULT_VOCAB[metadata.architecture] : undefined);
  return nVocab ? nVocab * nUBatch * 4 : undefined;
}

const mib = (bytes: number) => Math.round(bytes / (1024 * 1024));

const reducedNote = (from: number, to: number, bytes: number) =>
  `Hexagon NPU: micro-batch ${from} -> ${to} (scores: ${mib(bytes)} MiB).`;

const flashNote = (bytes: number) =>
  `Hexagon NPU: flash attention on (scores: ${mib(bytes)} MiB).`;

const logitsNote = (from: number, to: number, bytes: number) =>
  `Hexagon NPU: micro-batch ${from} -> ${to} (logits: ${mib(bytes)} MiB).`;

export function applyHexagonSafeguards(
  input: HexagonSafeguardInput,
  metadata?: GGUFMetadata,
): HexagonSafeguardResult {
  const result: HexagonSafeguardResult = {
    n_ubatch: input.n_ubatch,
    flash_attn_type: input.flash_attn_type,
    notes: [],
  };

  if (!isHexagonSelection(input.devices)) {
    return result;
  }

  // 1. Without flash attention: keep the attention scores within their budget.
  if (input.flash_attn_type === 'off') {
    const scoresFor = (ubatch: number) =>
      estimateAttnScoresBytes(input.n_ctx, ubatch, metadata);
    const original = scoresFor(input.n_ubatch);

    if (original > HEXAGON_ATTN_SCORES_BUDGET_BYTES) {
      let ubatch = input.n_ubatch;
      while (
        scoresFor(ubatch) > HEXAGON_ATTN_SCORES_BUDGET_BYTES &&
        ubatch > HEXAGON_MIN_UBATCH
      ) {
        ubatch = Math.max(HEXAGON_MIN_UBATCH, Math.floor(ubatch / 2));
      }

      if (scoresFor(ubatch) <= HEXAGON_ATTN_SCORES_BUDGET_BYTES) {
        result.n_ubatch = ubatch;
        result.notes.push(reducedNote(input.n_ubatch, ubatch, original));
      } else {
        result.flash_attn_type = 'on';
        result.notes.push(flashNote(original));
      }
    }
  }

  // 2. Any flash attention setting: the logits (and the scores, if flash attention stays off) plus the
  // weights must fit what the DSP can map.
  if (estimateLogitsBytes(1, metadata) !== undefined) {
    const modelSize = positiveNumber(input.model_size_bytes);
    const limit = modelSize
      ? HEXAGON_WEIGHTS_PLUS_COMPUTE_BUDGET_BYTES -
        modelSize * WEIGHTS_SIZE_FACTOR
      : HEXAGON_LOGITS_BUDGET_BYTES;
    const scoresMatter = result.flash_attn_type === 'off';
    const peakFor = (ubatch: number) =>
      Math.max(
        scoresMatter
          ? estimateAttnScoresBytes(input.n_ctx, ubatch, metadata)
          : 0,
        estimateLogitsBytes(ubatch, metadata) ?? 0,
      );

    const before = result.n_ubatch;
    let ubatch = before;
    while (peakFor(ubatch) > limit && ubatch > HEXAGON_MIN_UBATCH) {
      ubatch = Math.max(HEXAGON_MIN_UBATCH, Math.floor(ubatch / 2));
    }
    if (ubatch !== before) {
      result.n_ubatch = ubatch;
      result.notes.push(
        logitsNote(before, ubatch, estimateLogitsBytes(before, metadata) ?? 0),
      );
    }
  }

  return result;
}

/**
 * A hint for the user when a context fails to load on the Hexagon NPU. The DSP can only map about 1.9 GB at a
 * time (weights + KV cache + compute buffers + output buffer), so most load failures are memory failures.
 */
export function hexagonLoadFailureHint(
  settings: {
    devices?: string[];
    n_ctx?: number;
    n_ubatch?: number;
    flash_attn_type?: FlashAttnType;
  },
  errorMessage: string,
): string | undefined {
  if (!isHexagonSelection(settings.devices)) {
    return undefined;
  }
  if (!/fastrpc|HTP|IOVA|mmap|alloc|buffer|context/i.test(errorMessage)) {
    return undefined;
  }
  const used = [
    settings.n_ctx ? `context ${settings.n_ctx}` : undefined,
    settings.n_ubatch ? `micro-batch ${settings.n_ubatch}` : undefined,
    settings.flash_attn_type
      ? `flash attention ${settings.flash_attn_type}`
      : undefined,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    'Hexagon NPU: the model probably does not fit in the memory the NPU can map ' +
    `(${used}). Try flash attention on, a smaller micro-batch (128 or 64), ` +
    'or a smaller context.'
  );
}
