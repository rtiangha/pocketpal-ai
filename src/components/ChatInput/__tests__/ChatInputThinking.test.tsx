/**
 * Tests for ChatInput thinking toggle functionality
 */

import React from 'react';
import {render, fireEvent} from '@testing-library/react-native';
import {ChatInput} from '../ChatInput';
import {UserContext} from '../../../utils';

// Mock the theme hook
jest.mock('../../../hooks', () => ({
  useTheme: () => ({
    colors: {
      primary: '#007AFF',
      onPrimary: '#FFFFFF',
      surface: '#FFFFFF',
      onSurface: '#000000',
      inverseOnSurface: '#FFFFFF',
      inverseSurface: '#000000',
      onSurfaceVariant: '#666666',
      text: '#111111',
    },
    fonts: {
      inputTextStyle: {
        fontSize: 16,
        fontFamily: 'System',
      },
    },
  }),
  useVoiceCapture: () => ({
    start: jest.fn(),
    stop: jest.fn(),
    cancel: jest.fn(),
  }),
}));

// Mock the stores
jest.mock('../../../store', () => ({
  chatSessionStore: {
    activePalId: null,
  },
  modelStore: {
    activeModel: null,
  },
  palStore: {
    pals: [],
  },
  uiStore: {
    colorScheme: 'light',
  },
  asrStore: {
    captureState: 'idle',
  },
  ttsStore: {
    isTTSAvailable: false,
    currentVoice: null,
    autoSpeakEnabled: false,
    playbackState: {mode: 'idle'},
    openSetupSheet: jest.fn(),
    setAutoSpeak: jest.fn(),
  },
}));

// Mock the icons
jest.mock('../../../assets/icons', () => ({
  ChevronUpIcon: 'ChevronUpIcon',
  VideoRecorderIcon: 'VideoRecorderIcon',
  PlusIcon: 'PlusIcon',
  AtomIcon: 'AtomIcon',
}));

// Mock the components
jest.mock('../../SendButton', () => ({
  SendButton: 'SendButton',
}));

jest.mock('../../StopButton', () => ({
  StopButton: 'StopButton',
}));

jest.mock('../../Menu', () => ({
  Menu: {
    Item: 'MenuItem',
  },
}));

const mockUser = {
  id: 'test-user',
  firstName: 'Test',
  lastName: 'User',
};

describe('ChatInput Thinking Toggle', () => {
  const defaultProps = {
    onSendPress: jest.fn(),
    onStopPress: jest.fn(),
    onPalBtnPress: jest.fn(),
    isStopVisible: false,
    sendButtonVisibilityMode: 'editing' as const,
    isPickerVisible: false,
    textInputProps: {},
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should not render thinking toggle when showThinkingToggle is false', async () => {
    const {queryByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={false}
          isThinkingEnabled={false}
          onThinkingToggle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(queryByLabelText(/thinking mode/i)).toBeNull();
  });

  it('should render thinking toggle when showThinkingToggle is true', async () => {
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={false}
          onThinkingToggle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByLabelText('Enable thinking mode')).toBeTruthy();
  });

  it('should show correct accessibility label when thinking is disabled', async () => {
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={false}
          onThinkingToggle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByLabelText('Enable thinking mode')).toBeTruthy();
  });

  it('should show correct accessibility label when thinking is enabled', async () => {
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={true}
          onThinkingToggle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByLabelText('Disable thinking mode')).toBeTruthy();
  });

  it('should call onThinkingToggle with correct value when pressed', async () => {
    const mockOnThinkingToggle = jest.fn();
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={false}
          onThinkingToggle={mockOnThinkingToggle}
        />
      </UserContext.Provider>,
    );

    const toggleButton = getByLabelText('Enable thinking mode');
    await fireEvent.press(toggleButton);

    expect(mockOnThinkingToggle).toHaveBeenCalledWith(true);
  });

  it('should call onThinkingToggle with false when thinking is enabled and pressed', async () => {
    const mockOnThinkingToggle = jest.fn();
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={true}
          onThinkingToggle={mockOnThinkingToggle}
        />
      </UserContext.Provider>,
    );

    const toggleButton = getByLabelText('Disable thinking mode');
    await fireEvent.press(toggleButton);

    expect(mockOnThinkingToggle).toHaveBeenCalledWith(false);
  });

  it('should render thinking toggle even when streaming', async () => {
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          isStreaming={true}
          showThinkingToggle={true}
          isThinkingEnabled={false}
          onThinkingToggle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByLabelText('Enable thinking mode')).toBeTruthy();
  });

  it('should render thinking toggle even when stop is visible', async () => {
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          isStopVisible={true}
          showThinkingToggle={true}
          isThinkingEnabled={false}
          onThinkingToggle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByLabelText('Enable thinking mode')).toBeTruthy();
  });

  it('renders the localized effort tier on the graded pill, not the raw token', async () => {
    const {getByText, queryByText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={true}
          onThinkingToggle={jest.fn()}
          supportsEffort={true}
          effortValues={['low', 'medium', 'high']}
          reasoningEffort="high"
          onEffortCycle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByText('High')).toBeTruthy();
    expect(queryByText('high')).toBeNull();
  });

  it('looks the tier up in the table rather than hardcoding a single value', async () => {
    const {getByText, queryByText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={true}
          onThinkingToggle={jest.fn()}
          supportsEffort={true}
          effortValues={['minimal', 'low', 'medium']}
          reasoningEffort="minimal"
          onEffortCycle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByText('Minimal')).toBeTruthy();
    expect(queryByText('minimal')).toBeNull();
  });

  it('degrades an unlisted tier to the raw string instead of dropping it', async () => {
    const {getByText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={true}
          onThinkingToggle={jest.fn()}
          supportsEffort={true}
          effortValues={['low', 'medium', 'high']}
          reasoningEffort="turbo"
          onEffortCycle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByText('turbo')).toBeTruthy();
  });

  it('announces the active tier and that the control cycles on a graded pill', async () => {
    const {getByLabelText, queryByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={true}
          onThinkingToggle={jest.fn()}
          supportsEffort={true}
          effortValues={['low', 'medium', 'high']}
          reasoningEffort="high"
          onEffortCycle={jest.fn()}
        />
      </UserContext.Provider>,
    );

    expect(getByLabelText(/Reasoning effort: High/i)).toBeTruthy();
    expect(getByLabelText(/cycle/i)).toBeTruthy();
    expect(queryByLabelText('Disable thinking mode')).toBeNull();
  });

  it('cycles effort instead of toggling when the graded pill is pressed', async () => {
    const mockOnEffortCycle = jest.fn();
    const mockOnThinkingToggle = jest.fn();
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={true}
          onThinkingToggle={mockOnThinkingToggle}
          supportsEffort={true}
          effortValues={['low', 'medium', 'high']}
          reasoningEffort="high"
          onEffortCycle={mockOnEffortCycle}
        />
      </UserContext.Provider>,
    );

    await fireEvent.press(getByLabelText(/Reasoning effort: High/i));

    expect(mockOnEffortCycle).toHaveBeenCalledTimes(1);
    expect(mockOnThinkingToggle).not.toHaveBeenCalled();
  });

  describe('toggle colours mirror no-Pal appearance', () => {
    const store = require('../../../store');
    const flat = (style: any) =>
      Object.assign({}, ...(Array.isArray(style) ? style : [style]));
    const renderToggle = async (enabled: boolean) => {
      const utils = await render(
        <UserContext.Provider value={mockUser}>
          <ChatInput
            {...defaultProps}
            showThinkingToggle={true}
            isThinkingEnabled={enabled}
            onThinkingToggle={jest.fn()}
          />
        </UserContext.Provider>,
      );
      return {
        bg: flat(utils.getByTestId('thinking-toggle').props.style)
          .backgroundColor,
      };
    };
    afterEach(() => {
      store.uiStore.colorScheme = 'light';
      store.chatSessionStore.activePalId = null;
      store.palStore.pals = [];
    });
    it('dark mode with a dark Pal pair: white pill ON, input surface OFF', async () => {
      store.uiStore.colorScheme = 'dark';
      store.chatSessionStore.activePalId = 'pal1';
      store.palStore.pals = [
        {id: 'pal1', name: 'Timekeeper', color: ['#1B3A6B', '#2A4470']},
      ];
      expect(await renderToggle(true)).toEqual({
        bg: '#FFFFFF',
      });
      expect(await renderToggle(false)).toEqual({
        bg: '#2A4470',
      });
    });
    it('dark mode with no Pal: white pill ON, surface OFF', async () => {
      store.uiStore.colorScheme = 'dark';
      expect((await renderToggle(true)).bg).toBe('#FFFFFF');
      expect((await renderToggle(false)).bg).toBe('#FFFFFF');
    });
    it('light mode with a Pal pair: near-black pill ON, input surface OFF', async () => {
      store.chatSessionStore.activePalId = 'pal1';
      store.palStore.pals = [
        {id: 'pal1', name: 'Timekeeper', color: ['#1B3A6B', '#2A4470']},
      ];
      expect(await renderToggle(true)).toEqual({
        bg: '#111111',
      });
      expect(await renderToggle(false)).toEqual({
        bg: '#2A4470',
      });
    });
  });

  it('should handle missing onThinkingToggle callback gracefully', async () => {
    const {getByLabelText} = await render(
      <UserContext.Provider value={mockUser}>
        <ChatInput
          {...defaultProps}
          showThinkingToggle={true}
          isThinkingEnabled={false}
          onThinkingToggle={undefined}
        />
      </UserContext.Provider>,
    );

    const toggleButton = getByLabelText('Enable thinking mode');

    // Should not throw when pressed
    await fireEvent.press(toggleButton);
  });
});
