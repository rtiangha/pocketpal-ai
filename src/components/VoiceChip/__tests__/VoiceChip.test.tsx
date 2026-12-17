import React from 'react';
import {runInAction} from 'mobx';

import {fireEvent, render} from '../../../../jest/test-utils';

import {L10nContext} from '../../../utils';
import {l10n} from '../../../locales';
import {ttsStore} from '../../../store';

import {VoiceChip} from '../VoiceChip';

const renderChip = async () =>
  await render(
    <L10nContext.Provider value={l10n.en}>
      <VoiceChip />
    </L10nContext.Provider>,
  );

const systemVoice = {
  id: 'v1',
  name: 'Alexandra',
  engine: 'system' as const,
};

describe('VoiceChip', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    runInAction(() => {
      ttsStore.deviceMeetsMemory = true;
      ttsStore.userTTSOverride = null;
      ttsStore.currentVoice = null;
      ttsStore.autoSpeakEnabled = false;
      ttsStore.playbackState = {mode: 'idle'};
    });
  });

  it('renders nothing when TTS is unavailable', async () => {
    runInAction(() => {
      ttsStore.deviceMeetsMemory = false;
      ttsStore.userTTSOverride = null;
    });
    const {queryByTestId} = await renderChip();
    expect(queryByTestId('voicechip')).toBeNull();
  });

  it('renders both halves (speaker + secondary) regardless of setup state', async () => {
    const {getByTestId} = await renderChip();
    expect(getByTestId('voicechip-speaker')).toBeTruthy();
    expect(getByTestId('voicechip-secondary')).toBeTruthy();
  });

  it('pre-setup: speaker tap opens setup sheet (no voice to toggle)', async () => {
    const {getByTestId} = await renderChip();
    await fireEvent.press(getByTestId('voicechip-speaker'));
    expect(ttsStore.openSetupSheet).toHaveBeenCalledTimes(1);
    expect(ttsStore.setAutoSpeak).not.toHaveBeenCalled();
  });

  it('pre-setup: secondary tap opens setup sheet', async () => {
    const {getByTestId} = await renderChip();
    await fireEvent.press(getByTestId('voicechip-secondary'));
    expect(ttsStore.openSetupSheet).toHaveBeenCalledTimes(1);
  });

  it('voice-chosen: speaker tap toggles autoSpeakEnabled', async () => {
    runInAction(() => {
      ttsStore.currentVoice = systemVoice;
      ttsStore.autoSpeakEnabled = false;
    });
    const {getByTestId} = await renderChip();
    await fireEvent.press(getByTestId('voicechip-speaker'));
    expect(ttsStore.setAutoSpeak).toHaveBeenCalledWith(true);
    expect(ttsStore.openSetupSheet).not.toHaveBeenCalled();
  });

  it('voice-chosen: speaker tap while ON toggles autoSpeakEnabled off', async () => {
    runInAction(() => {
      ttsStore.currentVoice = systemVoice;
      ttsStore.autoSpeakEnabled = true;
    });
    const {getByTestId} = await renderChip();
    await fireEvent.press(getByTestId('voicechip-speaker'));
    expect(ttsStore.setAutoSpeak).toHaveBeenCalledWith(false);
  });

  it('voice-chosen: secondary tap opens setup sheet, does not toggle', async () => {
    runInAction(() => {
      ttsStore.currentVoice = systemVoice;
      ttsStore.autoSpeakEnabled = false;
    });
    const {getByTestId} = await renderChip();
    await fireEvent.press(getByTestId('voicechip-secondary'));
    expect(ttsStore.openSetupSheet).toHaveBeenCalledTimes(1);
    expect(ttsStore.setAutoSpeak).not.toHaveBeenCalled();
  });

  it('speaker accessibilityState reflects autoSpeakEnabled post-setup', async () => {
    runInAction(() => {
      ttsStore.currentVoice = systemVoice;
      ttsStore.autoSpeakEnabled = true;
    });
    const {getByTestId} = await renderChip();
    const speaker = getByTestId('voicechip-speaker');
    expect(speaker.props.accessibilityState).toEqual({selected: true});
  });

  it('collapsed: speaker icon uses collapsedIconColor (Pal surface)', async () => {
    runInAction(() => {
      ttsStore.currentVoice = systemVoice;
      ttsStore.autoSpeakEnabled = false;
    });
    const {getByTestId} = await render(
      <L10nContext.Provider value={l10n.en}>
        <VoiceChip collapsedIconColor="#000000" />
      </L10nContext.Provider>,
    );
    const icon = getByTestId('voicechip-speaker').queryAll(
      node => node.props.stroke !== undefined,
    )[0];
    expect(icon.props.stroke).toBe('#000000');
  });

  it('expanded: speaker icon keeps theme colour, not collapsedIconColor', async () => {
    runInAction(() => {
      ttsStore.currentVoice = systemVoice;
      ttsStore.autoSpeakEnabled = true;
    });
    const {getByTestId} = await render(
      <L10nContext.Provider value={l10n.en}>
        <VoiceChip collapsedIconColor="#000000" />
      </L10nContext.Provider>,
    );
    const icon = getByTestId('voicechip-speaker').queryAll(
      node => node.props.stroke !== undefined,
    )[0];
    expect(icon.props.stroke).not.toBe('#000000');
  });

  it('pre-setup speaker accessibilityState has no selected flag', async () => {
    const {getByTestId} = await renderChip();
    const speaker = getByTestId('voicechip-speaker');
    // Pressable synthesizes an accessibilityState object; the selected key
    // should be undefined pre-setup since the component doesn't pass it.
    expect(speaker.props.accessibilityState?.selected).toBeUndefined();
  });
});
