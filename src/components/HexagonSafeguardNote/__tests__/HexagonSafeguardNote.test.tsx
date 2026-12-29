import React from 'react';
import {runInAction} from 'mobx';

import {render, fireEvent} from '../../../../jest/test-utils';
import {modelStore} from '../../../store';
import {HexagonSafeguardNote} from '../HexagonSafeguardNote';

describe('HexagonSafeguardNote', () => {
  afterEach(() => {
    runInAction(() => {
      modelStore.hexagonSafeguardNote = null;
    });
  });

  it('renders nothing when no safeguard adjusted the load', async () => {
    const {queryByTestId} = await render(<HexagonSafeguardNote />);
    expect(queryByTestId('hexagon-safeguard-note')).toBeNull();
  });

  it('shows the safeguard note and dismisses it', async () => {
    runInAction(() => {
      modelStore.hexagonSafeguardNote =
        'Hexagon NPU: micro-batch 512 -> 128 (scores: 1024 MiB).';
    });
    const {getByText, queryByText} = await render(<HexagonSafeguardNote />);

    expect(
      getByText('Hexagon NPU: micro-batch 512 -> 128 (scores: 1024 MiB).'),
    ).toBeTruthy();

    await fireEvent.press(getByText('Dismiss'));
    expect(modelStore.hexagonSafeguardNote).toBeNull();
    expect(
      queryByText('Hexagon NPU: micro-batch 512 -> 128 (scores: 1024 MiB).'),
    ).toBeNull();
  });
});
