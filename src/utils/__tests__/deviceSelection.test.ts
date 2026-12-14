import {Platform} from 'react-native';
import {getBackendDevicesInfo} from 'llama.rn';

import {
  getAvailableDevices,
  getDeviceOptions,
  isGpuAvailable,
  prewarmDeviceEnumeration,
  resetAvailableDevicesCache,
  resolveDeviceSelection,
} from '../deviceSelection';

const discover = getBackendDevicesInfo as jest.Mock;
const device = (deviceName: string) => ({
  backend: 'HTP',
  type: 'accel',
  deviceName,
  maxMemorySize: 0,
});

describe('Hexagon device selection', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'android';
    discover.mockReset().mockResolvedValue([]);
    resetAvailableDevicesCache();
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it.each([
    [['HTP0', 'HTP1', 'HTP2', 'HTP3', 'HTP4', 'HTP5'], 'HTP0'],
    [['HTP3'], 'HTP3'],
    [['HTP2', 'HTP0'], 'HTP2'],
    [['', 'HTP*', 'HTP?', 'HTP3'], 'HTP3'],
  ])(
    'selects the first exact runtime name from %j',
    async (names, expected) => {
      const devices = (names as string[]).map(device);
      discover.mockResolvedValue(devices);
      const option = (await getDeviceOptions()).find(o => o.id === 'hexagon');
      expect(option).toMatchObject({
        devices: [expected],
        deviceInfo: devices.find(d => d.deviceName === expected),
        n_gpu_layers: 99,
        default_flash_attn_type: 'off',
        valid_flash_attn_types: ['auto', 'on', 'off'],
        experimental: true,
      });
      expect(
        await resolveDeviceSelection({devices: ['HTP*'], n_gpu_layers: 37}),
      ).toEqual({devices: [expected], n_gpu_layers: 37});
    },
  );

  it.each([undefined, [], [device('HTP*')], [{deviceName: undefined}]])(
    'keeps CPU available when discovery returns %j',
    async devices => {
      discover.mockResolvedValue(devices);
      expect((await getDeviceOptions()).map(o => o.id)).toEqual(['cpu']);
      expect(
        await resolveDeviceSelection({devices: ['HTP*'], n_gpu_layers: 99}),
      ).toEqual({devices: ['CPU'], n_gpu_layers: 0});
    },
  );

  it('falls back to CPU after discovery rejects', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    discover.mockRejectedValue(new Error('Discovery failed'));
    expect((await getDeviceOptions()).map(o => o.id)).toEqual(['cpu']);
    expect(
      await resolveDeviceSelection({devices: ['HTP*'], n_gpu_layers: 99}),
    ).toEqual({devices: ['CPU'], n_gpu_layers: 0});
    warning.mockRestore();
  });

  it.each([{devices: undefined}, {devices: []}, {devices: ['CPU']}])(
    'resolves Android CPU selection $devices without inherited GPU offloading',
    async ({devices}) => {
      const selection = {devices, n_gpu_layers: 99};
      expect(await resolveDeviceSelection(selection)).toEqual({
        devices: ['CPU'],
        n_gpu_layers: 0,
      });
      expect(selection).toEqual({devices, n_gpu_layers: 99});
      expect(discover).not.toHaveBeenCalled();
    },
  );

  it('preserves an OpenCL selection without discovery', async () => {
    const selection = {devices: ['Adreno (TM) 840'], n_gpu_layers: 23};
    expect(await resolveDeviceSelection(selection)).toEqual(selection);
    expect(discover).not.toHaveBeenCalled();
  });

  it('preserves iOS options and skips HTP resolution', async () => {
    Platform.OS = 'ios';
    const selection = {devices: ['HTP*'], n_gpu_layers: 23};
    expect(await resolveDeviceSelection(selection)).toEqual(selection);
    expect((await getDeviceOptions()).map(o => o.devices)).toEqual([
      undefined,
      ['Metal'],
      ['CPU'],
    ]);
    expect(discover).not.toHaveBeenCalled();
  });

  it.each([{devices: undefined}, {devices: []}, {devices: ['CPU']}])(
    'preserves iOS selection $devices',
    async ({devices}) => {
      Platform.OS = 'ios';
      const selection = {devices, n_gpu_layers: 99};
      expect(await resolveDeviceSelection(selection)).toEqual(selection);
      expect(discover).not.toHaveBeenCalled();
    },
  );

  it('preserves the discovered OpenCL option', async () => {
    discover.mockResolvedValue([
      {...device('Adreno (TM) 840'), type: 'gpu', backend: 'OpenCL'},
    ]);
    expect((await getDeviceOptions()).find(o => o.id === 'gpu')).toMatchObject({
      devices: ['Adreno (TM) 840'],
      n_gpu_layers: 99,
      valid_flash_attn_types: ['off'],
    });
  });
});

describe('Vulkan (Turnip) device selection', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'android';
    discover.mockReset().mockResolvedValue([]);
    resetAvailableDevicesCache();
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  const vulkanDevice = (deviceName: string, type = 'igpu') => ({
    backend: 'Vulkan',
    type,
    deviceName,
    maxMemorySize: 0,
  });

  it.each([['igpu'], ['gpu']])(
    'offers a GPU (Vulkan) option for a Vulkan %s device',
    async type => {
      const devices = [vulkanDevice('Vulkan0', type)];
      discover.mockResolvedValue(devices);
      expect((await getDeviceOptions()).find(o => o.id === 'vulkan')).toEqual({
        id: 'vulkan',
        label: 'GPU (Vulkan)',
        description:
          'Vulkan GPU acceleration through the custom driver (Experimental)',
        devices: ['Vulkan0'],
        n_gpu_layers: 99,
        default_flash_attn_type: 'off',
        valid_flash_attn_types: ['auto', 'on', 'off'],
        tag: 'Experimental',
        experimental: true,
        platform: 'android',
        deviceInfo: devices[0],
      });
      expect(await isGpuAvailable()).toBe(true);
    },
  );

  it('does not treat a Vulkan-named CPU device as a GPU', async () => {
    discover.mockResolvedValue([vulkanDevice('Vulkan0', 'cpu')]);
    expect((await getDeviceOptions()).map(o => o.id)).toEqual(['cpu']);
    expect(await isGpuAvailable()).toBe(false);
  });

  it('does not treat a non-Vulkan igpu device as a GPU', async () => {
    discover.mockResolvedValue([vulkanDevice('Adreno (TM) 840', 'igpu')]);
    expect((await getDeviceOptions()).map(o => o.id)).toEqual(['cpu']);
    expect(await isGpuAvailable()).toBe(false);
  });
});

describe('Backend options (no restart)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'android';
    discover.mockReset().mockResolvedValue([]);
    resetAvailableDevicesCache();
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  const openclDevice = (deviceName: string) => ({
    backend: 'OpenCL',
    type: 'gpu',
    deviceName,
    maxMemorySize: 0,
  });

  const vulkanDevice = (deviceName: string) => ({
    backend: 'Vulkan',
    type: 'igpu',
    deviceName,
    maxMemorySize: 0,
  });

  it('offers all four backends when the combined library reports them', async () => {
    // Adreno first: the old single-GPU lookup would have hidden the
    // Vulkan device behind a synthesized placeholder.
    discover.mockResolvedValue([
      openclDevice('Adreno (TM) 660'),
      vulkanDevice('Vulkan0'),
      device('HTP3'),
    ]);

    const options = await getDeviceOptions();
    expect(options.map(o => o.id)).toEqual(['cpu', 'gpu', 'vulkan', 'hexagon']);
    expect(options.every(o => !('requiresRestart' in o))).toBe(true);
    const opencl = options.find(o => o.id === 'gpu');
    expect(opencl?.devices).toEqual(['Adreno (TM) 660']);
    const vulkan = options.find(o => o.id === 'vulkan');
    expect(vulkan?.devices).toEqual(['Vulkan0']);
    const hexagon = options.find(o => o.id === 'hexagon');
    expect(hexagon?.devices).toEqual(['HTP3']);
  });

  it('offers only the reported backends when Vulkan is loaded', async () => {
    discover.mockResolvedValue([vulkanDevice('Vulkan0')]);

    const options = await getDeviceOptions();
    expect(options.map(o => o.id)).toEqual(['cpu', 'vulkan']);
    expect(options.every(o => !('requiresRestart' in o))).toBe(true);
    const vulkan = options.find(o => o.id === 'vulkan');
    expect(vulkan?.devices).toEqual(['Vulkan0']);
  });

  it('offers only the reported backends when the standard library is loaded', async () => {
    discover.mockResolvedValue([openclDevice('Adreno (TM) 660')]);

    const options = await getDeviceOptions();
    expect(options.map(o => o.id)).toEqual(['cpu', 'gpu']);
    expect(options.every(o => !('requiresRestart' in o))).toBe(true);
    const opencl = options.find(o => o.id === 'gpu');
    expect(opencl?.devices).toEqual(['Adreno (TM) 660']);
  });

  it('does not offer Hexagon when no HTP device is reported', async () => {
    discover.mockResolvedValue([
      openclDevice('Adreno (TM) 660'),
      vulkanDevice('Vulkan0'),
    ]);

    const options = await getDeviceOptions();
    expect(options.map(o => o.id)).toEqual(['cpu', 'gpu', 'vulkan']);
  });
});

describe('Backend enumeration cache and prewarm', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'android';
    discover.mockReset().mockResolvedValue([]);
    resetAvailableDevicesCache();
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('enumerates natively once across repeated calls', async () => {
    const devices = [device('HTP0')];
    discover.mockResolvedValue(devices);

    expect(await getAvailableDevices()).toEqual(devices);
    expect(await getAvailableDevices()).toEqual(devices);
    await getDeviceOptions();
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('dedupes concurrent callers onto one native enumeration', async () => {
    let resolveDiscovery: (devices: unknown[]) => void = () => {};
    discover.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveDiscovery = resolve;
        }),
    );

    const first = getAvailableDevices();
    const second = getDeviceOptions();
    resolveDiscovery([device('HTP0')]);

    expect(await first).toEqual([device('HTP0')]);
    expect((await second).map(o => o.id)).toEqual(['cpu', 'hexagon']);
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failed enumeration; the next call retries', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    discover
      .mockRejectedValueOnce(new Error('Discovery failed'))
      .mockResolvedValue([device('HTP0')]);

    expect(await getAvailableDevices()).toEqual([]);
    expect(await getAvailableDevices()).toEqual([device('HTP0')]);
    expect(discover).toHaveBeenCalledTimes(2);
    warning.mockRestore();
  });

  it('does not cache an empty enumeration; the next call retries', async () => {
    discover.mockResolvedValueOnce([]).mockResolvedValue([device('HTP0')]);

    expect(await getAvailableDevices()).toEqual([]);
    expect(await getAvailableDevices()).toEqual([device('HTP0')]);
    expect(discover).toHaveBeenCalledTimes(2);
  });

  it('prewarm enumerates once and warms the cache for later callers', async () => {
    discover.mockResolvedValue([device('HTP0')]);

    prewarmDeviceEnumeration();
    prewarmDeviceEnumeration();
    expect(await getAvailableDevices()).toEqual([device('HTP0')]);
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('prewarm swallows enumeration failure and leaves retry possible', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    discover
      .mockRejectedValueOnce(new Error('Discovery failed'))
      .mockResolvedValue([device('HTP0')]);

    expect(() => prewarmDeviceEnumeration()).not.toThrow();
    // Let the failed prewarm settle, then a real caller retries.
    await Promise.resolve();
    await Promise.resolve();
    expect(await getAvailableDevices()).toEqual([device('HTP0')]);
    expect(discover).toHaveBeenCalledTimes(2);
    warning.mockRestore();
  });

  it('prewarm is a no-op on iOS', async () => {
    Platform.OS = 'ios';
    prewarmDeviceEnumeration();
    expect(discover).not.toHaveBeenCalled();
  });
});
