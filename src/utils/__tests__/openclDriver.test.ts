/**
 * Tests for the OpenCL driver settings files (src/utils/openclDriver.ts).
 *
 * The RNFS mock is driven as an in-memory filesystem (a set of existing paths), and each suite
 * loads a fresh copy of the module with react-native mocked to the platform under test.
 */

// A type-only import makes this file a module, so its helpers below are file-scoped. Without
// any import/export, TypeScript treats a test file as a global script, and its top-level
// `loadModule` / `installFs` collide with the same names in other test files (turnipDriver.test.ts).
import type * as OpenClDriver from '../openclDriver';
type OpenClDriverModule = typeof OpenClDriver;

const loadModule = (os: 'android' | 'ios') => {
  jest.resetModules();
  jest.doMock('react-native', () => ({Platform: {OS: os}}));
  const api = require('../openclDriver') as OpenClDriverModule;
  const RNFS = require('@dr.pogodin/react-native-fs');
  return {api, RNFS};
};

function installFs(RNFS: any, initial: string[]) {
  const existing = new Set<string>(initial);
  // The real filesystem reports parent directories as existing too.
  for (const path of initial) {
    let parent = path.slice(0, path.lastIndexOf('/'));
    while (parent) {
      existing.add(parent);
      parent = parent.slice(0, parent.lastIndexOf('/'));
    }
  }
  RNFS.exists.mockImplementation(async (path: string) => existing.has(path));
  RNFS.mkdir.mockImplementation(async (path: string) => {
    existing.add(path);
  });
  RNFS.writeFile.mockImplementation(async (path: string) => {
    existing.add(path);
  });
  RNFS.unlink.mockImplementation(async (path: string) => {
    existing.delete(path);
  });
  return existing;
}

describe('openclDriver (Android)', () => {
  const lib = (RNFS: any) =>
    `${RNFS.DocumentDirectoryPath}/opencl/arm64-v8a/libOpenCL_adreno.so`;

  it('is unavailable and defaults to on when the build ships no driver', async () => {
    const {api, RNFS} = loadModule('android');
    installFs(RNFS, []);
    expect(await api.getOpenClDriverState()).toEqual({
      available: false,
      driverEnabled: true,
      warmupEnabled: true,
    });
  });

  it('is available with everything on when the driver is staged and no setting was changed', async () => {
    const {api, RNFS} = loadModule('android');
    installFs(RNFS, [lib(RNFS)]);
    expect(await api.getOpenClDriverState()).toEqual({
      available: true,
      driverEnabled: true,
      warmupEnabled: true,
    });
  });

  it('turning the driver off creates its marker file, creating the settings directory first', async () => {
    const {api, RNFS} = loadModule('android');
    const fs = installFs(RNFS, [lib(RNFS)]);
    await api.setOpenClDriverEnabled(false);
    expect(RNFS.mkdir).toHaveBeenCalledWith(api.OPENCL_SETTINGS_DIR);
    expect(fs.has(`${api.OPENCL_SETTINGS_DIR}/bundled-driver-off`)).toBe(true);
    expect(await api.getOpenClDriverState()).toEqual({
      available: true,
      driverEnabled: false,
      warmupEnabled: true,
    });
  });

  it('turning the warm-up off only affects the warm-up', async () => {
    const {api, RNFS} = loadModule('android');
    const fs = installFs(RNFS, [lib(RNFS)]);
    await api.setOpenClWarmupEnabled(false);
    expect(fs.has(`${api.OPENCL_SETTINGS_DIR}/warmup-off`)).toBe(true);
    expect(fs.has(`${api.OPENCL_SETTINGS_DIR}/bundled-driver-off`)).toBe(false);
    expect(await api.getOpenClDriverState()).toEqual({
      available: true,
      driverEnabled: true,
      warmupEnabled: false,
    });
  });

  it('turning a setting back on removes its marker and leaves the other one alone', async () => {
    const {api, RNFS} = loadModule('android');
    const dir = `${RNFS.DocumentDirectoryPath}/opencl-settings`;
    const fs = installFs(RNFS, [
      lib(RNFS),
      `${dir}/bundled-driver-off`,
      `${dir}/warmup-off`,
    ]);
    await api.setOpenClDriverEnabled(true);
    expect(fs.has(`${dir}/bundled-driver-off`)).toBe(false);
    expect(fs.has(`${dir}/warmup-off`)).toBe(true);
  });

  it('does not recreate an existing settings directory, and enabling an unset option does nothing', async () => {
    const {api, RNFS} = loadModule('android');
    const dir = `${RNFS.DocumentDirectoryPath}/opencl-settings`;
    installFs(RNFS, [lib(RNFS), `${dir}/warmup-off`]);
    await api.setOpenClDriverEnabled(false);
    expect(RNFS.mkdir).not.toHaveBeenCalled();
    RNFS.unlink.mockClear();
    await api.setOpenClWarmupEnabled(true); // removes warmup-off
    await api.setOpenClWarmupEnabled(true); // already on: nothing to remove
    expect(RNFS.unlink).toHaveBeenCalledTimes(1);
  });

  it('uses the marker names the native side reads', async () => {
    // OpenClDriverManager.kt looks for exactly these files under files/opencl-settings.
    const {api, RNFS} = loadModule('android');
    const fs = installFs(RNFS, []);
    await api.setOpenClDriverEnabled(false);
    await api.setOpenClWarmupEnabled(false);
    expect(api.OPENCL_SETTINGS_DIR).toBe(
      `${RNFS.DocumentDirectoryPath}/opencl-settings`,
    );
    expect(fs.has(`${api.OPENCL_SETTINGS_DIR}/bundled-driver-off`)).toBe(true);
    expect(fs.has(`${api.OPENCL_SETTINGS_DIR}/warmup-off`)).toBe(true);
  });
});

describe('openclDriver (iOS)', () => {
  it('reports unavailable and touches no files', async () => {
    const {api, RNFS} = loadModule('ios');
    installFs(RNFS, []);
    expect(await api.getOpenClDriverState()).toEqual({
      available: false,
      driverEnabled: true,
      warmupEnabled: true,
    });
    await api.setOpenClDriverEnabled(false);
    await api.setOpenClWarmupEnabled(false);
    expect(RNFS.writeFile).not.toHaveBeenCalled();
    expect(RNFS.mkdir).not.toHaveBeenCalled();
  });
});
