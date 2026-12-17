import {runInAction} from 'mobx';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {palStore, sortPalsByRecentUse} from '../PalStore';
import type {Pal} from '../../types/pal';

jest.mock('@react-native-async-storage/async-storage', () => {
  const values = new Map<string, string>();
  return {
    getItem: jest.fn(async (key: string) => values.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    clear: jest.fn(async () => values.clear()),
  };
});

jest.mock('../../repositories/PalRepository', () => ({
  palRepository: {
    getAllPals: jest.fn(async () => []),
    checkAndMigrateFromJSON: jest.fn(async () => false),
    deletePal: jest.fn(async () => true),
  },
}));

jest.mock('../../utils/hfResolve', () => ({
  resolveHFModelForDownload: jest.fn().mockRejectedValue(new Error('offline')),
}));

jest.mock('../../utils/imageUtils', () => ({
  downloadPalThumbnail: jest.fn(async () => 'pal-images/thumb.png'),
  deletePalThumbnail: jest.fn(),
}));

jest.mock('../../services', () => ({
  palsHubService: {checkPalOwnership: jest.fn()},
}));

jest.mock('mobx-persist-store', () => ({makePersistable: jest.fn()}));

const pal = (id: string): Pal => ({id, name: id}) as Pal;
const ids = (pals: Pal[]) => pals.map(p => p.id);

describe('sortPalsByRecentUse', () => {
  const pals = [pal('lookie'), pal('pip'), pal('catseye'), pal('scout')];

  it('keeps existing order when nothing has been used', () => {
    expect(ids(sortPalsByRecentUse(pals, {}))).toEqual([
      'lookie',
      'pip',
      'catseye',
      'scout',
    ]);
  });

  it('orders used pals most-recent first', () => {
    expect(
      ids(sortPalsByRecentUse(pals, {pip: 100, catseye: 300, lookie: 200})),
    ).toEqual(['catseye', 'lookie', 'pip', 'scout']);
  });

  it('keeps never-used pals in relative order after used ones', () => {
    expect(ids(sortPalsByRecentUse(pals, {scout: 50}))).toEqual([
      'scout',
      'lookie',
      'pip',
      'catseye',
    ]);
  });

  it('ignores timestamps for pals that no longer exist', () => {
    expect(ids(sortPalsByRecentUse(pals, {deleted: 999, pip: 10}))).toEqual([
      'pip',
      'lookie',
      'catseye',
      'scout',
    ]);
  });
});

describe('palStore MRU tracking', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    runInAction(() => {
      palStore.pals = [pal('lookie'), pal('pip'), pal('catseye')];
      palStore.palLastUsedAt = {};
    });
  });

  it('recordPalUsed timestamps the pal, persists, and reorders', async () => {
    const before = Date.now();
    palStore.recordPalUsed('catseye');

    expect(palStore.palLastUsedAt.catseye).toBeGreaterThanOrEqual(before);
    expect(ids(palStore.palsByRecentUse)).toEqual(['catseye', 'lookie', 'pip']);

    const persisted = await AsyncStorage.getItem('PalStore.palLastUsedAt');
    expect(JSON.parse(persisted ?? '{}')).toEqual(palStore.palLastUsedAt);
  });

  it('loads persisted timestamps on initialize path', async () => {
    await AsyncStorage.setItem(
      'PalStore.palLastUsedAt',
      JSON.stringify({pip: 1234, catseye: 'not-a-number', scout: null}),
    );

    await (palStore as any).loadPalLastUsed();

    expect(palStore.palLastUsedAt).toEqual({pip: 1234});
    expect(ids(palStore.palsByRecentUse)).toEqual(['pip', 'lookie', 'catseye']);
  });

  it('deletePal prunes the last-used entry', async () => {
    palStore.recordPalUsed('pip');
    await palStore.deletePal('pip');

    expect(palStore.palLastUsedAt).toEqual({});
    expect(ids(palStore.pals)).toEqual(['lookie', 'catseye']);
  });
});
