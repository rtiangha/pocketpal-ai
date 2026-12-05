import React, {useEffect, useState} from 'react';
import {Platform, View} from 'react-native';

import {Switch, Text} from 'react-native-paper';

import {useTheme} from '../../hooks';
import {
  getOpenClDriverState,
  setOpenClDriverEnabled,
  setOpenClWarmupEnabled,
  type OpenClDriverState,
} from '../../utils/openclDriver';

import {createStyles} from './styles';

/**
 * Switches for the OpenCL driver bundled with the app (Android). Both settings are read when the
 * app starts, so a change only applies after a restart. Hidden when this build has no bundled
 * driver.
 */
export const OpenClDriverRow: React.FC = () => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const [state, setState] = useState<OpenClDriverState | null>(null);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getOpenClDriverState()
      .then(next => {
        if (!cancelled) {
          setState(next);
        }
      })
      .catch(error =>
        console.warn('Failed to read the OpenCL driver settings:', error),
      );
    return () => {
      cancelled = true;
    };
  }, []);

  if (Platform.OS !== 'android' || !state || !state.available) {
    return null;
  }

  const update = async (
    apply: () => Promise<void>,
    patch: Partial<OpenClDriverState>,
  ) => {
    setBusy(true);
    try {
      await apply();
      setState({...state, ...patch});
      setChanged(true);
    } catch (error) {
      console.warn('Failed to change the OpenCL driver setting:', error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <View style={styles.switchContainer}>
        <View style={styles.textContainer}>
          <Text variant="titleMedium" style={styles.textLabel}>
            OpenCL GPU driver
          </Text>
          <Text variant="labelSmall" style={styles.textDescription}>
            Uses the Adreno OpenCL driver bundled with the app, which adds an
            OpenCL GPU option to the device selection. Turn it off to leave
            OpenCL unavailable; models set to the OpenCL GPU then run on the
            CPU.
          </Text>
        </View>
        <Switch
          testID="opencl-driver-switch"
          value={state.driverEnabled}
          disabled={busy}
          onValueChange={value =>
            update(() => setOpenClDriverEnabled(value), {driverEnabled: value})
          }
        />
      </View>
      <View style={styles.switchContainer}>
        <View style={styles.textContainer}>
          <Text variant="titleMedium" style={styles.textLabel}>
            Prepare OpenCL kernels at start
          </Text>
          <Text variant="labelSmall" style={styles.textDescription}>
            Builds the GPU kernels in the background when the app starts (about
            30 seconds the first time, then cached), so the first model load
            does not have to wait for them.
          </Text>
        </View>
        <Switch
          testID="opencl-warmup-switch"
          value={state.warmupEnabled}
          disabled={busy || !state.driverEnabled}
          onValueChange={value =>
            update(() => setOpenClWarmupEnabled(value), {warmupEnabled: value})
          }
        />
      </View>
      {changed && (
        <Text
          testID="opencl-restart-notice"
          variant="labelSmall"
          style={styles.textDescription}>
          Restart the app for the change to take effect.
        </Text>
      )}
    </View>
  );
};
