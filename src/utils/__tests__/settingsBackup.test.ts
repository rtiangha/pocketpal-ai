import {
  buildBenchmarkExport,
  buildSettingsBackup,
  parseSettingsBackup,
  sanitizeEnvBox,
  summarizeSettingsBackup,
} from '../settingsBackup';

const sampleInput = {
  contextInitParams: {
    n_ctx: 16384,
    n_batch: 512,
    n_ubatch: 512,
    n_threads: 4,
    n_gpu_layers: 99,
    cache_type_k: 'q8_0',
    cache_type_v: 'f16',
    use_mmap: 'smart',
    flash_attn_type: 'off',
    devices: ['Vulkan0'],
    version: '2.4',
    model: '/data/models/secret.gguf',
    apiKey: 'sk-should-never-export',
  },
  useAutoRelease: true,
  sampling: {
    temperature: 0.6,
    top_k: 40,
    top_p: 0.95,
    min_p: 0.05,
    penalty_repeat: 1.1,
    prompt: 'private prompt',
    stop: ['</s>'],
    tools: [{type: 'function'}],
  },
  ui: {
    colorScheme: 'dark',
    autoNavigatetoChat: false,
    displayMemUsage: true,
    language: 'en',
  },
  turnipEnabled: true,
  turnipEnv:
    'GGML_VK_DISABLE_F16=1\nRNLLAMA_VK_ENABLE_BDA=1\nLD_PRELOAD=/evil.so\nAPI_KEY=secret',
  palColors: [{id: 'pal-1', color: ['#112233', '#445566']}],
};

describe('settings backup', () => {
  it('round-trips through JSON and parse', () => {
    const backup = buildSettingsBackup(sampleInput, '2026-12-24T00:00:00Z');
    const parsed = parseSettingsBackup(JSON.parse(JSON.stringify(backup)));
    expect(parsed.settings.contextInitParams?.n_ctx).toBe(16384);
    expect(parsed.settings.contextInitParams?.devices).toEqual(['Vulkan0']);
    expect(parsed.settings.sampling?.temperature).toBe(0.6);
    expect(parsed.settings.ui?.colorScheme).toBe('dark');
    expect(parsed.settings.turnip?.enabled).toBe(true);
    expect(parsed.settings.palColors).toEqual([
      {id: 'pal-1', color: ['#112233', '#445566']},
    ]);
  });

  it('never exports secrets, model paths, prompts or arbitrary env vars', () => {
    const json = JSON.stringify(buildSettingsBackup(sampleInput));
    expect(json).not.toContain('sk-should-never-export');
    expect(json).not.toContain('secret.gguf');
    expect(json).not.toContain('private prompt');
    expect(json).not.toContain('LD_PRELOAD');
    expect(json).not.toContain('API_KEY');
    expect(json).toContain('GGML_VK_DISABLE_F16=1');
  });

  it('rejects non-backup files and future versions', () => {
    expect(() => parseSettingsBackup(null)).toThrow();
    expect(() => parseSettingsBackup({kind: 'chat', version: 1})).toThrow();
    expect(() =>
      parseSettingsBackup({
        kind: 'pocketpal-settings-backup',
        version: 99,
        settings: {},
      }),
    ).toThrow(/version/);
    expect(() =>
      parseSettingsBackup({
        kind: 'pocketpal-settings-backup',
        version: 1,
      }),
    ).toThrow();
  });

  it('drops invalid and out-of-range values instead of applying them', () => {
    const parsed = parseSettingsBackup({
      kind: 'pocketpal-settings-backup',
      version: 1,
      settings: {
        contextInitParams: {
          n_ctx: -5,
          n_batch: 'lots',
          cache_type_k: 'bogus',
          devices: ['Vulkan0', 42, ''],
          unknownField: 'x',
        },
        sampling: {temperature: 999, top_p: 0.9},
        ui: {colorScheme: 'purple', language: 'not a language!'},
        palColors: [
          {id: 'ok', color: ['#000000', '#ffffff']},
          {id: 'bad', color: ['red', 'blue']},
          'junk',
        ],
      },
    });
    expect(parsed.settings.contextInitParams?.n_ctx).toBeUndefined();
    expect(parsed.settings.contextInitParams?.n_batch).toBeUndefined();
    expect(parsed.settings.contextInitParams?.cache_type_k).toBeUndefined();
    expect(parsed.settings.contextInitParams?.devices).toEqual(['Vulkan0']);
    expect(parsed.settings.sampling?.temperature).toBeUndefined();
    expect(parsed.settings.sampling?.top_p).toBe(0.9);
    expect(parsed.settings.ui?.colorScheme).toBeUndefined();
    expect(parsed.settings.ui?.language).toBeUndefined();
    expect(parsed.settings.palColors).toEqual([
      {id: 'ok', color: ['#000000', '#ffffff']},
    ]);
  });

  it('sanitizes the env box to GGML_/RNLLAMA_ lines only', () => {
    expect(
      sanitizeEnvBox('GGML_OPENCL_PROFILE=1\nPATH=/x\n# comment\nRNLLAMA_A=2'),
    ).toBe('GGML_OPENCL_PROFILE=1\nRNLLAMA_A=2');
    expect(sanitizeEnvBox(42)).toBe('');
  });

  it('summarizes for the confirmation dialog', () => {
    const lines = summarizeSettingsBackup(buildSettingsBackup(sampleInput));
    expect(lines.join('\n')).toContain('16384');
    expect(lines.join('\n')).toContain('Vulkan0');
    expect(lines.join('\n')).toContain('Pal colours: 1');
  });
});

describe('benchmark export', () => {
  it('exports model/config/PP/TG/date/memory, dropping identifiers', () => {
    const data = buildBenchmarkExport([
      {
        timestamp: '2026-12-20T07:27:16Z',
        modelId: 'lfm3-vl',
        modelName: 'LFM3-VL 2B',
        modelDesc: 'desc',
        modelSize: 1040000000,
        modelNParams: 1730000000,
        filename: 'model.gguf',
        config: {pp: 512, tg: 128, pl: 1, nr: 3, label: 'x'},
        ppAvg: 63.82,
        ppStd: 1.2,
        tgAvg: 7.12,
        tgStd: 0.1,
        wallTimeMs: 80000,
        peakMemoryUsage: {
          total: 8000000000,
          used: 3200000000,
          percentage: 40.6,
        },
        uuid: 'device-uuid',
        submitted: true,
        oid: 'hf-oid',
        initSettings: {n_ctx: 16384, devices: ['Vulkan0'], model: '/x.gguf'},
      },
      'junk',
    ]);
    expect(data.kind).toBe('pocketpal-benchmark-history');
    expect(data.results).toHaveLength(1);
    const r = data.results[0] as any;
    expect(r.ppAvg).toBe(63.82);
    expect(r.tgAvg).toBe(7.12);
    expect(r.config).toEqual({pp: 512, tg: 128, pl: 1, nr: 3});
    expect(r.peakMemoryUsage.percentage).toBe(40.6);
    expect(r.initSettings.n_ctx).toBe(16384);
    const json = JSON.stringify(data);
    expect(json).not.toContain('device-uuid');
    expect(json).not.toContain('hf-oid');
    expect(json).not.toContain('/x.gguf');
  });

  it('handles empty history', () => {
    expect(buildBenchmarkExport([]).results).toEqual([]);
    expect(buildBenchmarkExport(undefined).results).toEqual([]);
  });
});
