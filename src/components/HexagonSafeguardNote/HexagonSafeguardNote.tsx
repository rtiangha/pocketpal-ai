import React from 'react';
import {Portal, Snackbar} from 'react-native-paper';
import {observer} from 'mobx-react';

import {modelStore} from '../../store';

/**
 * Brief, non-blocking note shown when the Hexagon load safeguards adjusted
 * the load parameters (micro-batch reduced or flash attention switched on),
 * so the change is visible instead of only in the log. Dismisses itself;
 * the same text stays in the log via console.warn.
 */
export const HexagonSafeguardNote: React.FC = observer(() => {
  const note = modelStore.hexagonSafeguardNote;

  if (!note) {
    return null;
  }

  return (
    <Portal>
      <Snackbar
        testID="hexagon-safeguard-note"
        visible={true}
        onDismiss={() => modelStore.clearHexagonSafeguardNote()}
        duration={8000}
        action={{
          label: 'Dismiss',
          onPress: () => modelStore.clearHexagonSafeguardNote(),
        }}>
        {note}
      </Snackbar>
    </Portal>
  );
});
