import {Platform} from 'react-native';

import * as RNFS from '@dr.pogodin/react-native-fs';

/**
 * Settings for the OpenCL driver that ships inside the app (OpenClDriverManager.kt).
 *
 * Like the Turnip settings, these are plain files in the app's files directory: the native side
 * reads them when the app process starts, before any JavaScript runs, so a change made here only
 * takes effect after the next app start. Everything is on by default and a setting is off while
 * its marker file exists, so an install that never touched them behaves exactly as before.
 */
export const OPENCL_SETTINGS_DIR = `${RNFS.DocumentDirectoryPath}/opencl-settings`;
const DRIVER_OFF_FILE = `${OPENCL_SETTINGS_DIR}/bundled-driver-off`;
const WARMUP_OFF_FILE = `${OPENCL_SETTINGS_DIR}/warmup-off`;
// Staged by OpenClDriverManager at app start, and only if this build ships the driver.
const BUNDLED_DRIVER_LIB = `${RNFS.DocumentDirectoryPath}/opencl/arm64-v8a/libOpenCL_adreno.so`;

export interface OpenClDriverState {
  /** This build ships the bundled driver and it has been staged on this device. */
  available: boolean;
  /** Use the bundled driver (applies after the next app start). */
  driverEnabled: boolean;
  /** Build the OpenCL kernels in the background at app start (applies after the next app start). */
  warmupEnabled: boolean;
}

export async function getOpenClDriverState(): Promise<OpenClDriverState> {
  if (Platform.OS !== 'android') {
    return {available: false, driverEnabled: true, warmupEnabled: true};
  }
  const [available, driverOff, warmupOff] = await Promise.all([
    RNFS.exists(BUNDLED_DRIVER_LIB),
    RNFS.exists(DRIVER_OFF_FILE),
    RNFS.exists(WARMUP_OFF_FILE),
  ]);
  return {
    available,
    driverEnabled: !driverOff,
    warmupEnabled: !warmupOff,
  };
}

async function setEnabled(offFile: string, enabled: boolean): Promise<void> {
  if (Platform.OS !== 'android') {
    return;
  }
  if (enabled) {
    if (await RNFS.exists(offFile)) {
      await RNFS.unlink(offFile);
    }
    return;
  }
  if (!(await RNFS.exists(OPENCL_SETTINGS_DIR))) {
    await RNFS.mkdir(OPENCL_SETTINGS_DIR);
  }
  await RNFS.writeFile(offFile, '', 'utf8');
}

export function setOpenClDriverEnabled(enabled: boolean): Promise<void> {
  return setEnabled(DRIVER_OFF_FILE, enabled);
}

export function setOpenClWarmupEnabled(enabled: boolean): Promise<void> {
  return setEnabled(WARMUP_OFF_FILE, enabled);
}
