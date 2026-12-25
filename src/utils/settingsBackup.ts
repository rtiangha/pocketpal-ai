/**
 * Settings backup (export/import) and benchmark-history export.
 *
 * The backup format is an explicit allowlist: only the fields named here
 * are ever written or read, so secrets (API keys, tokens, server
 * credentials), model files/paths, chats and Pals can never leak into a
 * backup file, and a hostile or corrupted file can only ever set the
 * same allowlisted fields to type- and range-checked values. Unknown
 * fields are ignored; invalid values are dropped, not applied.
 */

export const SETTINGS_BACKUP_KIND = 'pocketpal-settings-backup';
export const BENCHMARK_EXPORT_KIND = 'pocketpal-benchmark-history';
export const SETTINGS_BACKUP_VERSION = 1;

export interface SettingsBackup {
  kind: typeof SETTINGS_BACKUP_KIND;
  version: number;
  exportedAt: string;
  settings: {
    contextInitParams?: Record<string, unknown>;
    useAutoRelease?: boolean;
    sampling?: Record<string, unknown>;
    ui?: {
      colorScheme?: 'light' | 'dark';
      autoNavigatetoChat?: boolean;
      displayMemUsage?: boolean;
      language?: string;
    };
    turnip?: {
      enabled?: boolean;
      env?: string;
    };
    palColors?: {id: string; color: [string, string]}[];
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
    ? v
    : undefined;

const bool = (v: unknown): boolean | undefined =>
  typeof v === 'boolean' ? v : undefined;

const oneOf = <T extends string>(
  v: unknown,
  allowed: readonly T[],
): T | undefined =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v)
    ? (v as T)
    : undefined;

/** Numeric context-init fields with sane ranges (backend/context/batch). */
const CONTEXT_NUMERIC: Record<string, [number, number]> = {
  n_ctx: [128, 1048576],
  n_batch: [1, 65536],
  n_ubatch: [1, 65536],
  n_threads: [1, 64],
  n_gpu_layers: [0, 999],
  n_parallel: [1, 16],
  image_max_tokens: [1, 65536],
  spec_draft_n_gpu_layers: [0, 999],
  spec_draft_n_max: [0, 64],
  spec_draft_n_min: [0, 64],
  spec_draft_p_min: [0, 1],
  spec_draft_p_split: [0, 1],
};

const CACHE_TYPES = ['f16', 'f32', 'q8_0', 'q4_0', 'q4_1', 'iq4_nl'] as const;

export function sanitizeContextInitParams(
  input: unknown,
): Record<string, unknown> {
  if (!isRecord(input)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [key, [min, max]] of Object.entries(CONTEXT_NUMERIC)) {
    const v = num(input[key], min, max);
    if (v !== undefined) {
      out[key] = v;
    }
  }
  for (const key of [
    'cache_type_k',
    'cache_type_v',
    'spec_draft_cache_type_k',
    'spec_draft_cache_type_v',
  ]) {
    const v = oneOf(input[key], CACHE_TYPES);
    if (v !== undefined) {
      out[key] = v;
    }
  }
  for (const key of [
    'use_mlock',
    'kv_unified',
    'no_extra_bufts',
    'speculativeEnabled',
  ]) {
    const v = bool(input[key]);
    if (v !== undefined) {
      out[key] = v;
    }
  }
  const useMmap = oneOf(input.use_mmap, ['true', 'false', 'smart'] as const);
  if (useMmap !== undefined) {
    out.use_mmap = useMmap;
  }
  const flashAttn = oneOf(input.flash_attn_type, [
    'auto',
    'on',
    'off',
  ] as const);
  if (flashAttn !== undefined) {
    out.flash_attn_type = flashAttn;
  }
  if (Array.isArray(input.devices)) {
    const devices = input.devices
      .filter(
        (d): d is string =>
          typeof d === 'string' && d.length > 0 && d.length <= 128,
      )
      .slice(0, 16);
    out.devices = devices;
  }
  if (
    typeof input.version === 'string' &&
    /^[0-9]+(\.[0-9]+)*$/.test(input.version)
  ) {
    out.version = input.version;
  }
  return out;
}

/** Sampling fields (CompletionParams) that are safe to round-trip. */
const SAMPLING_NUMERIC: Record<string, [number, number]> = {
  version: [0, 1000],
  n_predict: [-1, 1048576],
  temperature: [0, 10],
  top_k: [0, 10000],
  top_p: [0, 1],
  min_p: [0, 1],
  xtc_threshold: [0, 1],
  xtc_probability: [0, 1],
  typical_p: [0, 1],
  penalty_last_n: [-1, 1048576],
  penalty_repeat: [0, 10],
  penalty_freq: [-10, 10],
  penalty_present: [-10, 10],
  mirostat: [0, 2],
  mirostat_tau: [0, 100],
  mirostat_eta: [0, 10],
  seed: [-1, 2147483647],
  n_probs: [0, 1000],
};

export function sanitizeSampling(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [key, [min, max]] of Object.entries(SAMPLING_NUMERIC)) {
    const v = num(input[key], min, max);
    if (v !== undefined) {
      out[key] = v;
    }
  }
  for (const key of [
    'include_thinking_in_context',
    'jinja',
    'enable_thinking',
  ]) {
    const v = bool(input[key]);
    if (v !== undefined) {
      out[key] = v;
    }
  }
  // prompt/stop/tools/messages are deliberately never exported or imported.
  return out;
}

/**
 * Env-box text: keep only GGML_* / RNLLAMA_* KEY=VALUE lines, matching
 * what the native side accepts. Anything else is dropped on both export
 * and import so a backup cannot smuggle arbitrary environment variables.
 */
export function sanitizeEnvBox(input: unknown): string {
  if (typeof input !== 'string') {
    return '';
  }
  return input
    .split('\n')
    .map(line => line.trim())
    .filter(line => /^(GGML|RNLLAMA)_[A-Z0-9_]+=[^\n]*$/.test(line))
    .slice(0, 200)
    .join('\n');
}

const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;

export function sanitizePalColors(
  input: unknown,
): {id: string; color: [string, string]}[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const out: {id: string; color: [string, string]}[] = [];
  for (const entry of input.slice(0, 500)) {
    if (
      isRecord(entry) &&
      typeof entry.id === 'string' &&
      entry.id.length > 0 &&
      entry.id.length <= 128 &&
      Array.isArray(entry.color) &&
      entry.color.length === 2 &&
      typeof entry.color[0] === 'string' &&
      typeof entry.color[1] === 'string' &&
      HEX_COLOR.test(entry.color[0]) &&
      HEX_COLOR.test(entry.color[1])
    ) {
      out.push({id: entry.id, color: [entry.color[0], entry.color[1]]});
    }
  }
  return out;
}

export interface SettingsBackupInput {
  contextInitParams?: unknown;
  useAutoRelease?: unknown;
  sampling?: unknown;
  ui?: unknown;
  turnipEnabled?: unknown;
  turnipEnv?: unknown;
  palColors?: unknown;
}

export function buildSettingsBackup(
  input: SettingsBackupInput,
  exportedAt: string = new Date().toISOString(),
): SettingsBackup {
  const ui = isRecord(input.ui) ? input.ui : {};
  return {
    kind: SETTINGS_BACKUP_KIND,
    version: SETTINGS_BACKUP_VERSION,
    exportedAt,
    settings: {
      contextInitParams: sanitizeContextInitParams(input.contextInitParams),
      useAutoRelease: bool(input.useAutoRelease),
      sampling: sanitizeSampling(input.sampling),
      ui: {
        colorScheme: oneOf(ui.colorScheme, ['light', 'dark'] as const),
        autoNavigatetoChat: bool(ui.autoNavigatetoChat),
        displayMemUsage: bool(ui.displayMemUsage),
        language:
          typeof ui.language === 'string' &&
          /^[a-z]{2}(-[A-Za-z]{2,})?$/.test(ui.language)
            ? ui.language
            : undefined,
      },
      turnip: {
        enabled: bool(input.turnipEnabled),
        env: sanitizeEnvBox(input.turnipEnv),
      },
      palColors: sanitizePalColors(input.palColors),
    },
  };
}

/**
 * Parse and validate an imported backup. Throws on anything that is not
 * recognisably a settings backup; otherwise returns a fully sanitized
 * backup (unknown fields ignored, invalid values dropped).
 */
export function parseSettingsBackup(data: unknown): SettingsBackup {
  if (!isRecord(data) || data.kind !== SETTINGS_BACKUP_KIND) {
    throw new Error('Not a PocketPal settings backup file');
  }
  if (
    typeof data.version !== 'number' ||
    data.version < 1 ||
    data.version > SETTINGS_BACKUP_VERSION
  ) {
    throw new Error(
      `Unsupported settings backup version: ${String(data.version)}`,
    );
  }
  if (!isRecord(data.settings)) {
    throw new Error('Settings backup has no settings');
  }
  const s = data.settings;
  const ui = isRecord(s.ui) ? s.ui : {};
  const turnip = isRecord(s.turnip) ? s.turnip : {};
  return buildSettingsBackup(
    {
      contextInitParams: s.contextInitParams,
      useAutoRelease: s.useAutoRelease,
      sampling: s.sampling,
      ui,
      turnipEnabled: turnip.enabled,
      turnipEnv: turnip.env,
      palColors: s.palColors,
    },
    typeof data.exportedAt === 'string' ? data.exportedAt : '',
  );
}

/** Human-readable summary lines for the import confirmation dialog. */
export function summarizeSettingsBackup(backup: SettingsBackup): string[] {
  const lines: string[] = [];
  const s = backup.settings;
  const ctx = s.contextInitParams ?? {};
  if (Object.keys(ctx).length > 0) {
    const devices = Array.isArray(ctx.devices)
      ? (ctx.devices as string[]).join(', ')
      : 'auto';
    lines.push(
      `Model context: ${ctx.n_ctx ?? '?'} ctx, batch ${ctx.n_batch ?? '?'}/${ctx.n_ubatch ?? '?'}, backend ${devices || 'auto'}`,
    );
  }
  const sampling = s.sampling ?? {};
  if (Object.keys(sampling).length > 0) {
    lines.push(
      `Sampling: temp ${sampling.temperature ?? '?'}, top_k ${sampling.top_k ?? '?'}, top_p ${sampling.top_p ?? '?'}`,
    );
  }
  if (s.ui && Object.values(s.ui).some(v => v !== undefined)) {
    lines.push(
      `Appearance: ${s.ui.colorScheme ?? 'unchanged'} mode, language ${s.ui.language ?? 'unchanged'}`,
    );
  }
  if (s.turnip && (s.turnip.enabled !== undefined || s.turnip.env)) {
    lines.push(
      `Turnip: ${s.turnip.enabled ? 'on' : 'off'}${s.turnip.env ? ', env box included' : ''}`,
    );
  }
  if (s.palColors && s.palColors.length > 0) {
    lines.push(`Pal colours: ${s.palColors.length} pal(s)`);
  }
  if (backup.exportedAt) {
    lines.push(`Exported: ${backup.exportedAt}`);
  }
  return lines;
}

export interface BenchmarkExport {
  kind: typeof BENCHMARK_EXPORT_KIND;
  version: number;
  exportedAt: string;
  results: Record<string, unknown>[];
}

/**
 * Benchmark history export. Allowlisted fields only (model, config,
 * PP/TG, date, memory); device identifiers and submission state are
 * deliberately left out.
 */
export function buildBenchmarkExport(
  results: unknown,
  exportedAt: string = new Date().toISOString(),
): BenchmarkExport {
  const list = Array.isArray(results) ? results : [];
  const cleaned = list.filter(isRecord).map(r => {
    const config = isRecord(r.config) ? r.config : {};
    const memory = isRecord(r.peakMemoryUsage) ? r.peakMemoryUsage : {};
    const init = sanitizeContextInitParams(r.initSettings);
    return {
      timestamp: typeof r.timestamp === 'string' ? r.timestamp : undefined,
      modelId: typeof r.modelId === 'string' ? r.modelId : undefined,
      modelName: typeof r.modelName === 'string' ? r.modelName : undefined,
      modelDesc: typeof r.modelDesc === 'string' ? r.modelDesc : undefined,
      modelSize: num(r.modelSize, 0, Number.MAX_SAFE_INTEGER),
      modelNParams: num(r.modelNParams, 0, Number.MAX_SAFE_INTEGER),
      filename: typeof r.filename === 'string' ? r.filename : undefined,
      config: {
        pp: num(config.pp, 0, 1048576),
        tg: num(config.tg, 0, 1048576),
        pl: num(config.pl, 0, 1024),
        nr: num(config.nr, 0, 1024),
      },
      ppAvg: num(r.ppAvg, 0, 100000),
      ppStd: num(r.ppStd, 0, 100000),
      tgAvg: num(r.tgAvg, 0, 100000),
      tgStd: num(r.tgStd, 0, 100000),
      wallTimeMs: num(r.wallTimeMs, 0, Number.MAX_SAFE_INTEGER),
      peakMemoryUsage: {
        total: num(memory.total, 0, Number.MAX_SAFE_INTEGER),
        used: num(memory.used, 0, Number.MAX_SAFE_INTEGER),
        percentage: num(memory.percentage, 0, 100),
      },
      initSettings: Object.keys(init).length > 0 ? init : undefined,
    };
  });
  return {
    kind: BENCHMARK_EXPORT_KIND,
    version: SETTINGS_BACKUP_VERSION,
    exportedAt,
    results: cleaned,
  };
}
