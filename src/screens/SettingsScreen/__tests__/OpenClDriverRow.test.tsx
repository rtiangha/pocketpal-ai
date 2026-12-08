import React from 'react';
import {Platform} from 'react-native';

import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';

import {
  getOpenClDriverState,
  setOpenClDriverEnabled,
  setOpenClWarmupEnabled,
} from '../../../utils/openclDriver';

import {OpenClDriverRow} from '../OpenClDriverRow';

jest.mock('../../../utils/openclDriver', () => ({
  getOpenClDriverState: jest.fn(),
  setOpenClDriverEnabled: jest.fn(),
  setOpenClWarmupEnabled: jest.fn(),
}));

const state = (overrides = {}) => ({
  available: true,
  driverEnabled: true,
  warmupEnabled: true,
  ...overrides,
});

describe('OpenClDriverRow', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = 'android';
    (getOpenClDriverState as jest.Mock).mockResolvedValue(state());
    (setOpenClDriverEnabled as jest.Mock).mockResolvedValue(undefined);
    (setOpenClWarmupEnabled as jest.Mock).mockResolvedValue(undefined);
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('renders nothing off Android', async () => {
    Platform.OS = 'ios';
    const {queryByTestId} = await render(<OpenClDriverRow />);
    expect(queryByTestId('opencl-driver-switch')).toBeNull();
  });

  it('renders nothing when the build ships no bundled driver', async () => {
    (getOpenClDriverState as jest.Mock).mockResolvedValue(
      state({available: false}),
    );
    const {queryByTestId} = await render(<OpenClDriverRow />);
    await waitFor(() => expect(getOpenClDriverState).toHaveBeenCalled());
    expect(queryByTestId('opencl-driver-switch')).toBeNull();
    expect(queryByTestId('opencl-warmup-switch')).toBeNull();
  });

  it('shows both switches on by default, without a restart notice', async () => {
    const {findByTestId, queryByTestId, findByText} = await render(
      <OpenClDriverRow />,
    );
    await findByTestId('opencl-driver-switch');
    await findByTestId('opencl-warmup-switch');
    expect(await findByText('OpenCL GPU driver')).toBeTruthy();
    expect(await findByText('Prepare OpenCL kernels at start')).toBeTruthy();
    expect(queryByTestId('opencl-restart-notice')).toBeNull();
  });

  it('turning the driver off saves it, shows the restart notice and disables the warm-up switch', async () => {
    const {findByTestId, getByTestId} = await render(<OpenClDriverRow />);
    const driverSwitch = await findByTestId('opencl-driver-switch');
    await act(async () => {
      fireEvent(driverSwitch, 'valueChange', false);
    });
    expect(setOpenClDriverEnabled).toHaveBeenCalledWith(false);
    expect(await findByTestId('opencl-restart-notice')).toBeTruthy();
    // Paper's Switch forwards `disabled` as accessibilityState.
    expect(
      getByTestId('opencl-warmup-switch').props.accessibilityState?.disabled,
    ).toBe(true);
  });

  it('turning the warm-up off saves only that setting', async () => {
    const {findByTestId} = await render(<OpenClDriverRow />);
    const warmupSwitch = await findByTestId('opencl-warmup-switch');
    await act(async () => {
      fireEvent(warmupSwitch, 'valueChange', false);
    });
    expect(setOpenClWarmupEnabled).toHaveBeenCalledWith(false);
    expect(setOpenClDriverEnabled).not.toHaveBeenCalled();
    expect(await findByTestId('opencl-restart-notice')).toBeTruthy();
  });

  it('reflects saved settings, and keeps the old value if saving fails', async () => {
    (getOpenClDriverState as jest.Mock).mockResolvedValue(
      state({warmupEnabled: false}),
    );
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const {findByTestId, queryByTestId} = await render(<OpenClDriverRow />);
    const driverSwitch = await findByTestId('opencl-driver-switch');
    await findByTestId('opencl-warmup-switch');

    (setOpenClDriverEnabled as jest.Mock).mockRejectedValue(new Error('disk'));
    await act(async () => {
      fireEvent(driverSwitch, 'valueChange', false);
    });
    expect(warn).toHaveBeenCalled();
    // Failed save must not show the restart notice or leave the driver off.
    expect(queryByTestId('opencl-restart-notice')).toBeNull();
    // Warm-up stays interactive because the driver setting did not change.
    const warmupSwitch = await findByTestId('opencl-warmup-switch');
    await act(async () => {
      fireEvent(warmupSwitch, 'valueChange', true);
    });
    expect(setOpenClWarmupEnabled).toHaveBeenCalledWith(true);
    warn.mockRestore();
  });
});
