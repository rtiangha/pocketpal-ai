import type {GGUFMetadata} from '../types';
import {
  applyHexagonSafeguards,
  estimateAttnScoresBytes,
  estimateLogitsBytes,
  hexagonLoadFailureHint,
  isHexagonSelection,
  HEXAGON_ATTN_SCORES_BUDGET_BYTES,
  HEXAGON_MIN_UBATCH,
} from '../hexagonSafeguards';

const meta = (over: Record<string, number | string> = {}): GGUFMetadata => {
  const m: Record<string, number | string> = {n_head: 32, ...over};
  return m as unknown as GGUFMetadata;
};

const base = {
  devices: ['HTP0'],
  n_ctx: 16384,
  n_ubatch: 512,
  flash_attn_type: 'off' as const,
};

describe('hexagonSafeguards', () => {
  it('recognises a Hexagon selection', () => {
    expect(isHexagonSelection(['HTP0'])).toBe(true);
    expect(isHexagonSelection(['GPUOpenCL'])).toBe(false);
    expect(isHexagonSelection(undefined)).toBe(false);
  });

  it('estimates the scores as ctx x ubatch x heads x 4 bytes', () => {
    // Llama 3.2 1B at 16384 / 512: exactly 1 GiB, the buffer that failed.
    const bytes = estimateAttnScoresBytes(16384, 512, meta());
    expect(bytes).toBe(1024 * 1024 * 1024);
  });

  it('does nothing when the NPU is not selected', () => {
    const gpu = {...base, devices: ['GPUOpenCL']};
    const r = applyHexagonSafeguards(gpu, meta());
    expect(r).toEqual({n_ubatch: 512, flash_attn_type: 'off', notes: []});
  });

  it('does nothing when flash attention is already on or auto', () => {
    for (const fa of ['on', 'auto'] as const) {
      const r = applyHexagonSafeguards({...base, flash_attn_type: fa}, meta());
      expect(r.notes).toEqual([]);
      expect(r.flash_attn_type).toBe(fa);
    }
  });

  it('leaves a model with few heads alone (Gemma 3 1B has 4)', () => {
    const r = applyHexagonSafeguards(base, meta({n_head: 4}));
    expect(r).toEqual({n_ubatch: 512, flash_attn_type: 'off', notes: []});
  });

  it('reduces the micro-batch for a many-head model', () => {
    const r = applyHexagonSafeguards(base, meta());
    expect(r.flash_attn_type).toBe('off');
    expect(r.n_ubatch).toBe(128);
    const bytes = estimateAttnScoresBytes(base.n_ctx, r.n_ubatch, meta());
    expect(bytes).toBeLessThanOrEqual(HEXAGON_ATTN_SCORES_BUDGET_BYTES);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toContain('512 -> 128');
  });

  it('only reduces as far as needed (16 heads needs 256)', () => {
    const r = applyHexagonSafeguards(base, meta({n_head: 16}));
    expect(r.n_ubatch).toBe(256);
    expect(r.flash_attn_type).toBe('off');
  });

  it('turns flash attention on if the floor is still too big', () => {
    const m64 = meta({n_head: 64});
    const huge = {...base, n_ctx: 65536};
    const r = applyHexagonSafeguards(huge, m64);
    expect(r.flash_attn_type).toBe('on');
    expect(r.n_ubatch).toBe(512); // the micro-batch is left alone
    const floor = estimateAttnScoresBytes(65536, HEXAGON_MIN_UBATCH, m64);
    expect(floor).toBeGreaterThan(HEXAGON_ATTN_SCORES_BUDGET_BYTES);
  });

  it('assumes 32 heads when the metadata is missing', () => {
    const r = applyHexagonSafeguards(base, undefined);
    expect(r.n_ubatch).toBe(128);
  });

  it('does not cap by sliding_window (hybrid models have full-attention layers)', () => {
    const r = applyHexagonSafeguards(base, meta({sliding_window: 256}));
    expect(r.n_ubatch).toBe(128);
  });

  it('never goes below the micro-batch floor', () => {
    // 32768 x 128 x 32 x 4 = 512 MiB, over budget and no smaller size allowed
    const big = {...base, n_ubatch: 128, n_ctx: 32768};
    const r = applyHexagonSafeguards(big, meta());
    expect(r.flash_attn_type).toBe('on');
    expect(r.n_ubatch).toBe(128);
  });

  describe('logits and weights budget', () => {
    const fa = {...base, flash_attn_type: 'on' as const};

    it('estimates the logits as vocab x ubatch x 4 bytes', () => {
      // Qwen3.5 (vocab 248320) at 512: the buffer that failed to map.
      expect(estimateLogitsBytes(512, meta({n_vocab: 248320}))).toBe(
        248320 * 512 * 4,
      );
      expect(estimateLogitsBytes(512, meta())).toBeUndefined();
    });

    it('assumes a vocabulary for lfm3/qwen35/gemma3 when none is named', () => {
      // parseGGUFMetadata stores n_vocab 0 when the GGUF names no size.
      expect(
        estimateLogitsBytes(512, meta({architecture: 'lfm3', n_vocab: 0})),
      ).toBe(128000 * 512 * 4);
      expect(
        estimateLogitsBytes(512, meta({architecture: 'qwen35', n_vocab: 0})),
      ).toBe(248320 * 512 * 4);
      expect(
        estimateLogitsBytes(512, meta({architecture: 'gemma3', n_vocab: 0})),
      ).toBe(262208 * 512 * 4);
      // A named size wins over the default, and other architectures
      // stay unknown.
      expect(
        estimateLogitsBytes(512, meta({architecture: 'qwen35', n_vocab: 1000})),
      ).toBe(1000 * 512 * 4);
      expect(
        estimateLogitsBytes(512, meta({architecture: 'llama', n_vocab: 0})),
      ).toBeUndefined();
    });

    it('shrinks the micro-batch for a large vocabulary (Qwen3.5 2B)', () => {
      // 1.25 GB file, 248320-token vocabulary: 485 MiB of logits at 512.
      const r = applyHexagonSafeguards(
        {...fa, model_size_bytes: 1.25e9},
        meta({n_vocab: 248320, n_head: 8}),
      );
      expect(r.flash_attn_type).toBe('on');
      expect(r.n_ubatch).toBe(128);
      expect(r.notes).toHaveLength(1);
      expect(r.notes[0]).toContain('512 -> 128');
      expect(r.notes[0]).toContain('logits');
    });

    it('leaves LFM3 alone with flash attention on', () => {
      // 1.09 GB file, 128000-token vocabulary: 250 MiB of logits, loaded fine.
      const r = applyHexagonSafeguards(
        {...fa, model_size_bytes: 1.09e9},
        meta({n_vocab: 128000, n_head: 16}),
      );
      expect(r).toEqual({n_ubatch: 512, flash_attn_type: 'on', notes: []});
    });

    it('uses an absolute logits cap when the model size is unknown', () => {
      const r = applyHexagonSafeguards(fa, meta({n_vocab: 248320}));
      expect(r.n_ubatch).toBe(256); // 243 MiB <= 256 MiB
    });

    it('applies the score and the logits rules together', () => {
      // 16 heads, flash attention off: scores force 256, logits are fine there.
      const r = applyHexagonSafeguards(
        {...base, model_size_bytes: 1.09e9},
        meta({n_head: 16, n_vocab: 128000}),
      );
      expect(r.n_ubatch).toBe(256);
      expect(r.flash_attn_type).toBe('off');
      expect(r.notes).toHaveLength(1);
    });

    it('ignores the logits rule when the vocabulary is unknown', () => {
      const r = applyHexagonSafeguards(
        {...fa, model_size_bytes: 1.5e9},
        meta(),
      );
      expect(r.notes).toEqual([]);
    });

    it('does not touch other devices', () => {
      const r = applyHexagonSafeguards(
        {...fa, devices: ['GPUOpenCL'], model_size_bytes: 1.25e9},
        meta({n_vocab: 248320}),
      );
      expect(r.n_ubatch).toBe(512);
      expect(r.notes).toEqual([]);
    });

    it('never goes below the micro-batch floor', () => {
      const r = applyHexagonSafeguards(
        {...fa, model_size_bytes: 1.6e9},
        meta({n_vocab: 262208}),
      );
      expect(r.n_ubatch).toBe(HEXAGON_MIN_UBATCH);
    });
  });

  describe('hexagonLoadFailureHint', () => {
    const failed = 'ggml-hex: fastrpc_mmap failed';

    it('explains a memory failure on the Hexagon with the settings used', () => {
      const hint = hexagonLoadFailureHint(
        {
          devices: ['HTP0'],
          n_ctx: 16384,
          n_ubatch: 512,
          flash_attn_type: 'off',
        },
        failed,
      );
      expect(hint).toContain('Hexagon NPU');
      expect(hint).toContain('context 16384');
      expect(hint).toContain('micro-batch 512');
      expect(hint).toContain('flash attention off');
    });

    it('says nothing for other devices', () => {
      expect(
        hexagonLoadFailureHint({devices: ['GPUOpenCL']}, failed),
      ).toBeUndefined();
      expect(
        hexagonLoadFailureHint({devices: ['CPU']}, failed),
      ).toBeUndefined();
    });

    it('says nothing for unrelated errors', () => {
      expect(
        hexagonLoadFailureHint({devices: ['HTP0']}, 'file not found'),
      ).toBeUndefined();
    });
  });

  it('does not cap scores by sliding_window (LFM3 hybrid regression)', () => {
    // LFM3-1.7B: 16 heads, sliding_window 256 on some layers only.
    // ctx 32768 FA-off ubatch 512 allocated a 1.21 GiB compute buffer and
    // failed to map on device because the estimate used the window.
    const r = applyHexagonSafeguards(
      {...base, n_ctx: 32768},
      meta({n_head: 16, sliding_window: 256, architecture: 'lfm3'}),
    );
    expect(r.n_ubatch).toBe(128);
    expect(r.notes.length).toBeGreaterThan(0);
  });
});
