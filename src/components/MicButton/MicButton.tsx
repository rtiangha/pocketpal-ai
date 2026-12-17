import React, {useContext, useState} from 'react';
import {
  Keyboard,
  Pressable,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import {observer} from 'mobx-react';

import {MicSetupSheet} from '../MicSetupSheet';
import {useTheme} from '../../hooks';
import {asrStore} from '../../store';
import {L10nContext} from '../../utils';
import {MicrophoneIcon} from '../../assets/icons';

import {styles} from './styles';

interface MicButtonProps {
  /** Start a voice capture. */
  onStart: () => void;
  style?: StyleProp<ViewStyle>;
  /**
   * Icon colour override for when the button sits on a Pal-coloured
   * composer surface, where the theme icon colour can be near-invisible
   * (e.g. dark-theme onSurfaceVariant on a light Pal pair, ~1.1:1).
   * Defaults to the theme colour.
   */
  iconColor?: string;
}

/**
 * Mic button in the composer right-controls, next to send.
 *
 * Self-gates: renders `null` when the ASR availability gate is closed. When
 * the gate is open but the in-use tier is not installed, a press opens
 * `MicSetupSheet` in place instead of recording. When ready, a tap starts a
 * capture; the composer then shows `VoiceRecordingBar`.
 */
export const MicButton: React.FC<MicButtonProps> = observer(
  ({onStart, style, iconColor}) => {
    const theme = useTheme();
    const l10n = useContext(L10nContext);
    const [setupOpen, setSetupOpen] = useState(false);

    if (!asrStore.asrAvailable) {
      return null;
    }

    const icon = (
      <MicrophoneIcon
        width={18}
        height={18}
        color={iconColor ?? theme.colors.onSurfaceVariant}
      />
    );

    return (
      <>
        {asrStore.isSelectedTierReady ? (
          <Pressable
            style={[styles.button, style]}
            onPress={onStart}
            disabled={asrStore.captureState === 'requesting_perm'}
            accessibilityRole="button"
            accessibilityLabel={l10n.voiceInput.micLabel}
            testID="mic-button">
            {icon}
          </Pressable>
        ) : (
          <Pressable
            style={[styles.button, style]}
            onPress={() => {
              Keyboard.dismiss();
              setSetupOpen(true);
            }}
            accessibilityRole="button"
            accessibilityLabel={l10n.voiceInput.setupLabel}
            testID="mic-button-setup">
            {icon}
          </Pressable>
        )}
        {setupOpen && <MicSetupSheet onClosed={() => setSetupOpen(false)} />}
      </>
    );
  },
);
