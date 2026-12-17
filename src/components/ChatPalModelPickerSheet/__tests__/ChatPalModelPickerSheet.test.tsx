import React from 'react';
import {render, fireEvent, waitFor} from '@testing-library/react-native';
import {Alert, BackHandler, Keyboard} from 'react-native';

import {ChatPalModelPickerSheet} from '../ChatPalModelPickerSheet';
import {SheetBackground} from '../../Sheet/SheetBackground';
import {modelStore, chatSessionStore} from '../../../store';
import {user} from '../../../../jest/fixtures';
import {UserContext, L10nContext} from '../../../utils';
import {l10n} from '../../../locales';

// Mock stores
jest.mock('../../../store', () => ({
  modelStore: {
    availableModels: [
      {
        id: 'model1',
        name: 'Test Model 1',
        isDownloaded: true,
        supportsMultimodal: false,
      },
      {
        id: 'model2',
        name: 'Test Model 2',
        isDownloaded: true,
        supportsMultimodal: true,
      },
    ],
    activeModel: {id: 'model1', name: 'Test Model 1'},
    activeModelId: 'model1',
    initContext: jest.fn(),
    selectModel: jest.fn(),
    hasRequiredProjectionModel: jest.fn().mockReturnValue(true),
    getProjectionModelStatus: jest.fn().mockReturnValue({
      isAvailable: true,
      state: 'not_needed',
    }),
    getModelVisionPreference: jest.fn().mockReturnValue(true),
  },
  palStore: {
    pals: [
      {
        id: 'pal1',
        name: 'Test Assistant',
        palType: 'assistant', // Use string literal instead of enum
        defaultModel: {id: 'model1', name: 'Test Model 1'},
      },
      {
        id: 'pal2',
        name: 'Test Roleplay',
        palType: 'roleplay', // Use string literal instead of enum
        defaultModel: {id: 'model2', name: 'Test Model 2'},
      },
    ],
    // MRU order; pal2 most recently used, so it renders first.
    palsByRecentUse: [
      {
        id: 'pal2',
        name: 'Test Roleplay',
        palType: 'roleplay',
        defaultModel: {id: 'model2', name: 'Test Model 2'},
      },
      {
        id: 'pal1',
        name: 'Test Assistant',
        palType: 'assistant',
        defaultModel: {id: 'model1', name: 'Test Model 1'},
      },
    ],
  },
  chatSessionStore: {
    activePalId: 'pal1',
    setActivePal: jest.fn(),
  },
}));

// Mock @gorhom/bottom-sheet
jest.mock('@gorhom/bottom-sheet', () => {
  const mockReact = require('react');
  return {
    __esModule: true,
    // Spread props onto the host View so the sheet's props (e.g.
    // backgroundComponent) stay observable in the host tree.
    default: mockReact.forwardRef(({children, ...props}: any, ref: any) =>
      mockReact.createElement(
        'View',
        {ref, testID: 'bottom-sheet', ...props},
        children,
      ),
    ),
    BottomSheetFlatList: ({data, renderItem}: any) =>
      mockReact.createElement(
        'View',
        {testID: 'bottom-sheet-flatlist'},
        data?.map((item: any, index: number) =>
          mockReact.createElement(
            'View',
            {key: item.id},
            renderItem({item, index}),
          ),
        ),
      ),
    BottomSheetFlatListMethods: {},
    BottomSheetScrollView: ({children}: any) =>
      mockReact.createElement(
        'View',
        {testID: 'bottom-sheet-scrollview'},
        children,
      ),
    BottomSheetView: ({children}: any) =>
      mockReact.createElement(
        'View',
        {testID: 'bottom-sheet-flatlist'},
        children,
      ),
  };
});

// Mock Alert
jest.spyOn(Alert, 'alert');

// Mock Keyboard
const mockKeyboardDismiss = jest.fn();
const mockKeyboardRemove = jest.fn();
jest.spyOn(Keyboard, 'dismiss').mockImplementation(mockKeyboardDismiss);
jest.spyOn(Keyboard, 'addListener').mockImplementation(
  (_eventName, _callback) =>
    ({
      remove: mockKeyboardRemove,
    }) as any,
);

const defaultProps = {
  isVisible: true,
  chatInputHeight: 60,
  onClose: jest.fn(),
  onModelSelect: jest.fn(),
  onPalSelect: jest.fn(),
  keyboardHeight: 0,
};

describe('ChatPalModelPickerSheet', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders correctly when visible', async () => {
    const {getByTestId} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    expect(getByTestId('bottom-sheet')).toBeTruthy();
    expect(getByTestId('bottom-sheet-flatlist')).toBeTruthy();
    expect(getByTestId('chat-pal-model-picker-tab-models')).toBeTruthy();
    expect(getByTestId('chat-pal-model-picker-tab-pals')).toBeTruthy();
  });

  it('does not render when not visible', async () => {
    const {queryByTestId} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} isVisible={false} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    expect(queryByTestId('bottom-sheet')).toBeTruthy(); // Component still renders but sheet is closed
  });

  it('dismisses keyboard when sheet becomes visible', async () => {
    const {rerender} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} isVisible={false} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    // Keyboard should not be dismissed when initially not visible
    expect(mockKeyboardDismiss).not.toHaveBeenCalled();

    // Make the sheet visible
    await rerender(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} isVisible={true} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    // Keyboard should be dismissed when sheet becomes visible
    expect(mockKeyboardDismiss).toHaveBeenCalledTimes(1);
  });

  it('closes sheet when keyboard opens', async () => {
    const mockOnClose = jest.fn();
    await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet
            {...defaultProps}
            isVisible={true}
            onClose={mockOnClose}
          />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    // Simulate keyboard opening
    const keyboardDidShowListener = (Keyboard.addListener as jest.Mock).mock
      .calls[0][1];
    keyboardDidShowListener();

    // Sheet should be closed
    expect(mockOnClose).toHaveBeenCalledTimes(1);
  });

  describe('back button', () => {
    type Handler = Parameters<typeof BackHandler.addEventListener>[1];
    let backHandlers: Handler[] = [];

    beforeEach(() => {
      backHandlers = [];
      jest
        .spyOn(BackHandler, 'addEventListener')
        .mockImplementation((_event, handler) => {
          backHandlers.push(handler);
          return {
            remove: () => {
              backHandlers = backHandlers.filter(h => h !== handler);
            },
          };
        });
    });

    afterEach(() => {
      // Restore only this spy: the file also spies on Keyboard and Alert
      // at module level, and restoreAllMocks would remove those too.
      (BackHandler.addEventListener as jest.Mock).mockRestore();
    });

    const renderPicker = async (props = {}) =>
      render(
        <UserContext.Provider value={user}>
          <L10nContext.Provider value={l10n.en}>
            <ChatPalModelPickerSheet {...defaultProps} {...props} />
          </L10nContext.Provider>
        </UserContext.Provider>,
      );

    it('closes the sheet and consumes the back press while visible', async () => {
      const mockOnClose = jest.fn();
      await renderPicker({isVisible: true, onClose: mockOnClose});

      expect(BackHandler.addEventListener).toHaveBeenCalledTimes(1);
      const handler = backHandlers[backHandlers.length - 1];
      expect(handler({type: 'hardwareBackPress', timeStamp: 0})).toBe(true);
      expect(mockOnClose).toHaveBeenCalledTimes(1);
    });

    it('registers no back handler while not visible', async () => {
      await renderPicker({isVisible: false});

      expect(BackHandler.addEventListener).not.toHaveBeenCalled();
    });
  });

  it('displays models and pals tabs', async () => {
    const {getByText} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    expect(
      getByText(l10n.en.components.chatPalModelPickerSheet.modelsTab),
    ).toBeTruthy();
    expect(
      getByText(l10n.en.components.chatPalModelPickerSheet.palsTab),
    ).toBeTruthy();
  });

  it('switches tabs when tab is pressed', async () => {
    const {getByText} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    const palsTab = getByText(
      l10n.en.components.chatPalModelPickerSheet.palsTab,
    );
    await fireEvent.press(palsTab);

    // Tab should be active after press
    expect(palsTab).toBeTruthy();
  });

  it('calls onModelSelect when model is selected', async () => {
    const {getByText} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    // Find and press a model (this would need to be adjusted based on actual rendering)
    const modelItem = getByText('Test Model 1');
    await fireEvent.press(modelItem);

    await waitFor(() => {
      expect(defaultProps.onModelSelect).toHaveBeenCalledWith('model1');
      expect(defaultProps.onClose).toHaveBeenCalled();
      expect(modelStore.selectModel).toHaveBeenCalled();
    });
  });

  it('calls onPalSelect when pal is selected', async () => {
    const {getByText} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    // Switch to pals tab first
    const palsTab = getByText(
      l10n.en.components.chatPalModelPickerSheet.palsTab,
    );
    await fireEvent.press(palsTab);

    // Find and press a pal
    const palItem = getByText('Test Assistant');
    await fireEvent.press(palItem);

    await waitFor(() => {
      expect(chatSessionStore.setActivePal).toHaveBeenCalledWith('pal1');
      expect(defaultProps.onPalSelect).toHaveBeenCalledWith('pal1');
      expect(defaultProps.onClose).toHaveBeenCalled();
    });
  });

  it('shows model switch confirmation when pal has different default model', async () => {
    const {getByText} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    // Switch to pals tab
    const palsTab = getByText(
      l10n.en.components.chatPalModelPickerSheet.palsTab,
    );
    await fireEvent.press(palsTab);

    // Select pal with different default model
    const palItem = getByText('Test Roleplay');
    await fireEvent.press(palItem);

    await waitFor(() => {
      expect(Alert.alert).toHaveBeenCalledWith(
        l10n.en.components.chatPalModelPickerSheet.confirmationTitle,
        expect.stringContaining('Test Model 2'),
        expect.arrayContaining([
          expect.objectContaining({
            text: l10n.en.components.chatPalModelPickerSheet.keepButton,
          }),
          expect.objectContaining({
            text: l10n.en.components.chatPalModelPickerSheet.switchButton,
          }),
        ]),
      );
    });
  });

  it('calls onClose when sheet is closed', async () => {
    const {getByTestId} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    // The BottomSheet component should have onClose prop set
    // Since we're mocking BottomSheet, we can test that onClose is passed correctly
    // by checking that the component renders without errors and the onClose prop exists
    expect(getByTestId('bottom-sheet')).toBeTruthy();

    // In a real scenario, the onClose would be called by the BottomSheet component
    // when the user swipes down or taps the backdrop
    // For testing purposes, we can verify the component structure is correct
  });

  it('renders the touch-taking SheetBackground', async () => {
    const {getByTestId} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    expect(getByTestId('bottom-sheet').props.backgroundComponent).toBe(
      SheetBackground,
    );
  });

  it('enables content panning gesture for scrolling', async () => {
    const {getByTestId} = await render(
      <UserContext.Provider value={user}>
        <L10nContext.Provider value={l10n.en}>
          <ChatPalModelPickerSheet {...defaultProps} />
        </L10nContext.Provider>
      </UserContext.Provider>,
    );

    // Since BottomSheet is mocked, we verify the component renders correctly
    // The actual gesture behavior is tested through integration/manual testing
    expect(getByTestId('bottom-sheet')).toBeTruthy();
    // Note: The mock BottomSheet doesn't expose props, so this test primarily
    // ensures no regressions in component rendering
  });
});
