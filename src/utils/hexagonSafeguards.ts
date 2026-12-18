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
 * When the Hexagon is selected, flash attention is off and the scores would exceed a budget, shrink the
 * micro-batch (it only changes how the prompt is chunked, not the result) down to a floor, and only if that
 * is not enough switch flash attention on.
 */

/** Largest attention-score buffer we allow on the Hexagon without flash attention. */
export const HEXAGON_ATTN_SCORES_BUDGET_BYTES = 256 * 1024 * 1024;

/** The micro-batch is not reduced below this. */
export const HEXAGON_MIN_UBATCH = 128;

/** Used when the model's head count is unknown (the conservative, common upper end). */
const ASSUMED_N_HEAD = 32;

export type FlashAttnType = 'auto' | 'on' | 'off';

export interface HexagonSafeguardInput {
  devices?: string[];
  n_ctx: number;
  n_ubatch: number;
  flash_attn_type: FlashAttnType;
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
  const slidingWindow = positiveNumber(metadata?.sliding_window);
  // A sliding-window model only attends to its window.
  const span = slidingWindow ? Math.min(nCtx, slidingWindow) : nCtx;
  return span * nUBatch * nHead * 4;
}

const mib = (bytes: number) => Math.round(bytes / (1024 * 1024));

const reducedNote = (from: number, to: number, bytes: number) =>
  `Hexagon NPU: micro-batch ${from} -> ${to} (scores: ${mib(bytes)} MiB).`;

const flashNote = (bytes: number) =>
  `Hexagon NPU: flash attention on (scores: ${mib(bytes)} MiB).`;

export function applyHexagonSafeguards(
  input: HexagonSafeguardInput,
  metadata?: GGUFMetadata,
): HexagonSafeguardResult {
  const unchanged: HexagonSafeguardResult = {
    n_ubatch: input.n_ubatch,
    flash_attn_type: input.flash_attn_type,
    notes: [],
  };

  if (!isHexagonSelection(input.devices) || input.flash_attn_type !== 'off') {
    return unchanged;
  }

  const bytesFor = (ubatch: number) =>
    estimateAttnScoresBytes(input.n_ctx, ubatch, metadata);

  const original = bytesFor(input.n_ubatch);
  if (original <= HEXAGON_ATTN_SCORES_BUDGET_BYTES) {
    return unchanged;
  }

  let ubatch = input.n_ubatch;
  while (
    bytesFor(ubatch) > HEXAGON_ATTN_SCORES_BUDGET_BYTES &&
    ubatch > HEXAGON_MIN_UBATCH
  ) {
    ubatch = Math.max(HEXAGON_MIN_UBATCH, Math.floor(ubatch / 2));
  }

  if (bytesFor(ubatch) <= HEXAGON_ATTN_SCORES_BUDGET_BYTES) {
    return {
      n_ubatch: ubatch,
      flash_attn_type: 'off',
      notes: [reducedNote(input.n_ubatch, ubatch, original)],
    };
  }

  return {
    n_ubatch: input.n_ubatch,
    flash_attn_type: 'on',
    notes: [flashNote(original)],
  };
}
