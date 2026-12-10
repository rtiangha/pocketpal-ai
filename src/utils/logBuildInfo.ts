import DeviceInfo from 'react-native-device-info';

import {APP_BRANCH, APP_COMMIT} from '../config/buildInfo';

// Build identity, logged once at app startup (App.tsx) so a logcat capture
// always proves which build produced it — version, build number, commit
// hash and branch. The commit/branch come from src/config/buildInfo.ts,
// which CI overwrites with the real values; the committed file is the
// 'unknown' fallback. The hash is shortened to 7 chars, matching the About
// screen display.
export const getBuildInfoString = (): string =>
  `PocketPal build: v${DeviceInfo.getVersion()} (${DeviceInfo.getBuildNumber()}) commit ${APP_BRANCH} (${APP_COMMIT.substring(0, 7)})`;

export const logBuildInfo = (): void => {
  console.log(getBuildInfoString());
};
