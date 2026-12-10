import {getBuildInfoString, logBuildInfo} from '../logBuildInfo';

// Mock DeviceInfo — same values as the AboutScreen test.
jest.mock('react-native-device-info', () => ({
  getVersion: jest.fn().mockReturnValue('1.0.0'),
  getBuildNumber: jest.fn().mockReturnValue('100'),
}));

// Mock build info (injected by CI in real builds; the committed file is
// the 'unknown' fallback). The factory returns a literal object — it must
// not reference an outer variable, because jest.mock calls are hoisted
// above the module's imports and the factory runs before any top-level
// const is initialised.
jest.mock('../../config/buildInfo', () => ({
  APP_COMMIT: '53a6829abcdef1234567890abcdef1234567890',
  APP_BRANCH: 'hexagon',
}));

// The mocked build-info module object, shared with logBuildInfo (same
// module registry entry). jest.requireMock returns the actual exports
// object, so mutating it here is visible to the module under test.
// Mutable so tests can cover the fallback.
const mockBuildInfo = jest.requireMock('../../config/buildInfo') as {
  APP_COMMIT: string;
  APP_BRANCH: string;
};

describe('logBuildInfo', () => {
  const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

  beforeEach(() => {
    jest.clearAllMocks();
    mockBuildInfo.APP_COMMIT = '53a6829abcdef1234567890abcdef1234567890';
    mockBuildInfo.APP_BRANCH = 'hexagon';
  });

  afterAll(() => {
    consoleSpy.mockRestore();
  });

  it('logs the build identity with version, build, commit and branch', () => {
    logBuildInfo();
    expect(consoleSpy).toHaveBeenCalledWith(
      'PocketPal build: v1.0.0 (100) commit hexagon (53a6829)',
    );
  });

  it('getBuildInfoString returns the same string', () => {
    expect(getBuildInfoString()).toBe(
      'PocketPal build: v1.0.0 (100) commit hexagon (53a6829)',
    );
  });

  it('falls back to unknown when the build info was not injected', () => {
    mockBuildInfo.APP_COMMIT = 'unknown';
    mockBuildInfo.APP_BRANCH = 'unknown';
    logBuildInfo();
    expect(consoleSpy).toHaveBeenCalledWith(
      'PocketPal build: v1.0.0 (100) commit unknown (unknown)',
    );
  });
});
