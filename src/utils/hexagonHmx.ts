/**
 * Experimental Hexagon v68 HMX matmul (Snapdragon 888 only).
 *
 * JS only manages a marker file; MainApplication.kt reads it when the app starts and chooses the
 * GGML_HEXAGON_* variables, because ggml reads them once at backend registration. A change
 * therefore applies after the app has been restarted.
 */
import {Platform} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';

import NativeHardwareInfo from '../specs/NativeHardwareInfo';

const DIR = `${RNFS.DocumentDirectoryPath}/hexagon`;
const MARKER = `${DIR}/hmx_v68_enabled`;

export async function isHexagonHmxSupported(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return false;
  }
  try {
    const info = await NativeHardwareInfo.getCPUInfo();
    return info?.socModel?.toUpperCase() === 'SM8350';
  } catch {
    return false;
  }
}

export async function getHexagonHmxEnabled(): Promise<boolean> {
  return RNFS.exists(MARKER);
}

export async function setHexagonHmxEnabled(enabled: boolean): Promise<void> {
  if (enabled) {
    await RNFS.mkdir(DIR);
    await RNFS.writeFile(MARKER, '1', 'utf8');
  } else if (await RNFS.exists(MARKER)) {
    await RNFS.unlink(MARKER);
  }
}
