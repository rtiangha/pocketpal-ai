import React, {useEffect, useState} from 'react';
import {View} from 'react-native';

import {Switch, Text} from 'react-native-paper';

import {useTheme} from '../../hooks';
import {
  getHexagonHmxEnabled,
  isHexagonHmxSupported,
  setHexagonHmxEnabled,
} from '../../utils/hexagonHmx';
import {createStyles} from './styles';

/** Renders nothing on devices other than Snapdragon 888. */
export const HexagonHmxRow: React.FC = () => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (await isHexagonHmxSupported()) {
        const value = await getHexagonHmxEnabled();
        if (mounted) {
          setEnabled(value);
        }
      }
    })().catch(error => console.warn('Hexagon HMX setting unavailable', error));
    return () => {
      mounted = false;
    };
  }, []);

  if (enabled === null) {
    return null;
  }

  const onToggle = async (value: boolean) => {
    try {
      await setHexagonHmxEnabled(value);
      setEnabled(value);
      setChanged(true);
    } catch (error) {
      console.warn('Could not save the Hexagon HMX setting', error);
    }
  };

  return (
    <View>
      <View style={styles.switchContainer}>
        <View style={styles.textContainer}>
          <Text variant="titleMedium" style={styles.textLabel}>
            Hexagon HMX (experimental)
          </Text>
          <Text variant="labelSmall" style={styles.textDescription}>
            Faster prompt processing on the Snapdragon 888 NPU. Turn it off if a
            model gives wrong or garbled replies.
          </Text>
        </View>
        <Switch
          testID="hexagon-hmx-switch"
          value={enabled}
          onValueChange={onToggle}
        />
      </View>
      {changed && (
        <Text variant="labelSmall" style={styles.textDescription}>
          Fully close and reopen the app to apply.
        </Text>
      )}
    </View>
  );
};
