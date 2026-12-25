import {format} from 'date-fns';
import {runInAction, toJS} from 'mobx';

import {
  benchmarkStore,
  chatSessionStore,
  modelStore,
  palStore,
  uiStore,
} from '../store';
import {supportedLanguages} from '../locales';
import {shareJsonData} from './exportUtils';
import {pickJsonFile, readJsonFile} from './importUtils';
import {
  buildBenchmarkExport,
  buildSettingsBackup,
  parseSettingsBackup,
  type SettingsBackup,
} from './settingsBackup';
import {
  getTurnipEnv,
  getTurnipState,
  setTurnipEnabled,
  setTurnipEnv,
} from './turnipDriver';
import {migrateContextInitParams} from './contextInitParamsVersions';
import {migrateCompletionSettings} from './completionSettingsVersions';

const timestamp = () => format(new Date(), 'yyyy-MM-dd_HH-mm-ss');

/**
 * Export current settings as a versioned JSON backup via the share
 * sheet. Allowlisted fields only — see settingsBackup.ts. No secrets,
 * API keys, server credentials, model files or chats are included.
 */
export const exportSettingsBackup = async (): Promise<void> => {
  const turnipState = await getTurnipState().catch(() => null);
  const backup = buildSettingsBackup({
    contextInitParams: toJS(modelStore.contextInitParams),
    useAutoRelease: modelStore.useAutoRelease,
    sampling: toJS(chatSessionStore.newChatCompletionSettings),
    ui: {
      colorScheme: uiStore.colorScheme,
      autoNavigatetoChat: uiStore.autoNavigatetoChat,
      displayMemUsage: uiStore.displayMemUsage,
      language: uiStore.language,
    },
    turnipEnabled: turnipState?.enabled,
    turnipEnv: await getTurnipEnv().catch(() => ''),
    palColors: palStore
      .getPals()
      .filter(pal => Array.isArray(pal.color) && pal.color.length === 2)
      .map(pal => ({id: pal.id, color: pal.color})),
  });
  await shareJsonData(
    JSON.stringify(backup, null, 2),
    `pocketpal_settings_${timestamp()}.json`,
  );
};

/** Export benchmark history (model/config/PP/TG/date/memory) as JSON. */
export const exportBenchmarkHistory = async (): Promise<void> => {
  const data = buildBenchmarkExport(toJS(benchmarkStore.results));
  await shareJsonData(
    JSON.stringify(data, null, 2),
    `pocketpal_benchmarks_${timestamp()}.json`,
  );
};

/**
 * Pick and parse a settings backup file. Returns null when the user
 * cancels; throws when the file is not a valid backup. Nothing is
 * applied here — the caller confirms with the user first.
 */
export const pickSettingsBackup = async (): Promise<SettingsBackup | null> => {
  const uri = await pickJsonFile();
  if (!uri) {
    return null;
  }
  const data = await readJsonFile(uri);
  return parseSettingsBackup(data);
};

/**
 * Apply a previously parsed (sanitized) backup. Only allowlisted,
 * range-checked fields are written. Backend/env changes take effect on
 * the next model load / app restart; a loaded model is not disturbed.
 * Returns the number of Pal colours actually applied.
 */
export const applySettingsBackup = async (
  backup: SettingsBackup,
): Promise<{palColorsApplied: number}> => {
  const s = backup.settings;

  if (s.contextInitParams && Object.keys(s.contextInitParams).length > 0) {
    const merged = migrateContextInitParams({
      ...toJS(modelStore.contextInitParams),
      ...s.contextInitParams,
    });
    runInAction(() => {
      modelStore.contextInitParams = merged;
    });
  }
  if (s.useAutoRelease !== undefined) {
    runInAction(() => {
      modelStore.useAutoRelease = s.useAutoRelease as boolean;
    });
  }
  if (s.sampling && Object.keys(s.sampling).length > 0) {
    const merged = migrateCompletionSettings({
      ...toJS(chatSessionStore.newChatCompletionSettings),
      ...s.sampling,
    });
    runInAction(() => {
      chatSessionStore.newChatCompletionSettings = merged;
    });
  }
  if (s.ui) {
    if (s.ui.colorScheme) {
      uiStore.setColorScheme(s.ui.colorScheme);
    }
    if (s.ui.autoNavigatetoChat !== undefined) {
      uiStore.setAutoNavigateToChat(s.ui.autoNavigatetoChat);
    }
    if (s.ui.displayMemUsage !== undefined) {
      uiStore.setDisplayMemUsage(s.ui.displayMemUsage);
    }
    if (
      s.ui.language &&
      (supportedLanguages as string[]).includes(s.ui.language)
    ) {
      uiStore.setLanguage(s.ui.language as typeof uiStore.language);
    }
  }
  if (s.turnip) {
    if (s.turnip.enabled !== undefined) {
      await setTurnipEnabled(s.turnip.enabled).catch(() => undefined);
    }
    if (s.turnip.env !== undefined) {
      await setTurnipEnv(s.turnip.env).catch(() => undefined);
    }
  }

  let palColorsApplied = 0;
  if (s.palColors && s.palColors.length > 0) {
    const known = new Set(palStore.getPals().map(pal => pal.id));
    for (const entry of s.palColors) {
      if (known.has(entry.id)) {
        try {
          await palStore.updatePal(entry.id, {color: entry.color});
          palColorsApplied += 1;
        } catch {
          // A single Pal failing must not abort the rest of the import.
        }
      }
    }
  }
  return {palColorsApplied};
};
