import React, {useCallback, useEffect, useState} from 'react';
import {
  Alert,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import {Button, Switch, Text, TextInput} from 'react-native-paper';

import {useTheme} from '../../hooks';
import {
  clearTurnipImportError,
  clearTurnipLastPipeline,
  clearTurnipPipelineCache,
  clearTurnipSelfTest,
  getTurnipEnv,
  getTurnipLastPipeline,
  getTurnipPipelineCacheSize,
  getTurnipSelfTest,
  getTurnipState,
  importTurnipDriver,
  removeTurnipDriver,
  setTurnipEnabled,
  setTurnipEnv,
  type TurnipState,
} from '../../utils/turnipDriver';

import {createStyles} from './styles';

const localStyles = StyleSheet.create({
  buttonRow: {flexDirection: 'row', marginTop: 8},
  envInput: {marginTop: 8},
  errorRow: {flexDirection: 'row', alignItems: 'center', marginTop: 4},
  errorText: {flex: 1},
  report: {marginTop: 8, fontFamily: 'monospace'},
  helpBackdrop: {flex: 1, justifyContent: 'center', padding: 16},
  helpCard: {borderRadius: 16, padding: 16, maxHeight: '90%'},
  helpItem: {marginTop: 10},
});

/** Starting points for the environment box (the Save button still has to be pressed). */
const ENV_PRESETS = {
  // The driver as it ships: no workarounds at all. An empty box, because
  // there are no automatic workarounds any more (see the llama.rn patch:
  // the native code used to apply them automatically; that default
  // is inverted, so the box is the only source).
  default: '',
  // Default plus extra conservative disables: the GPU does the least.
  // There is nothing automatic to switch off any more.
  minimal: [
    'GGML_VK_DISABLE_F16=1',
    'GGML_VK_DISABLE_INTEGER_DOT_PRODUCT=1',
    'GGML_VK_DISABLE_FUSION=1',
  ].join('\n'),
  // The app's known workarounds for this driver's bugs, listed explicitly
  // (they used to be applied automatically for an empty box).
  safe: [
    'GGML_VK_DISABLE_QUANT_GET_ROWS=1',
    'GGML_VK_UNSUPPORTED_TYPES=Q6_K,Q2_K,Q3_K,IQ1_S,IQ1_M,IQ2_XXS,IQ2_XS,IQ2_S,IQ3_XXS,IQ3_S,IQ4_XS',
    'GGML_VK_DISABLE_QUANT_SET_ROWS=1',
    'RNLLAMA_VK_NO_WG512=1',
  ].join('\n'),
};

/**
 * Normalise an environment-variable block for comparison: trim each line,
 * drop blank lines, and drop the transient self-test line (added when a
 * self-test is queued), so a preset still matches after a self-test run.
 */
const normalizeEnvText = (text: string): string =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('RNLLAMA_VK_SELFTEST='))
    .join('\n');

export type TurnipPreset = keyof typeof ENV_PRESETS;

/**
 * Which preset an environment-variable block matches, or null for a
 * hand-edited/custom set. Used to highlight the active preset button.
 */
export function getActiveTurnipPreset(envText: string): TurnipPreset | null {
  return (
    (Object.keys(ENV_PRESETS) as Array<TurnipPreset>).find(
      key => normalizeEnvText(envText) === normalizeEnvText(ENV_PRESETS[key]),
    ) ?? null
  );
}

/**
 * Variables the environment box understands: [name, what it does]. The
 * Vulkan entries affect the Vulkan backend; the GGML_OPENCL_ entries at
 * the end affect the OpenCL backend and apply whether or not the Turnip
 * driver is on.
 */
export const ENV_HELP: Array<[string, string]> = [
  [
    'GGML_VK_UNSUPPORTED_TYPES=Q6_K,Q2_K',
    'Weight types whose matrix multiplications run on the CPU. Unset by default (everything runs on the GPU). The Safe preset sets it to Q6_K, Q2_K, Q3_K, IQ1_S, IQ1_M, IQ2_XXS, IQ2_XS, IQ2_S, IQ3_XXS, IQ3_S, IQ4_XS (wrong results on this driver). Set it empty to run everything on the GPU. On a driver with the 8-bit SSBO fix these types compute correctly on the GPU, so the list can be emptied (use the Default preset).',
  ],
  [
    'GGML_VK_DISABLE_QUANT_GET_ROWS=0',
    'Set to 1, get_rows (token embedding lookups) on quantized weights run on the CPU because the GPU returns wrong rows. Unset by default (they run on the GPU). The Safe preset sets it to 1. On a driver with the 8-bit SSBO fix the GPU returns correct rows, so leaving it unset is safe there.',
  ],
  [
    'GGML_VK_DISABLE_QUANT_SET_ROWS=0',
    'Set to 1, writes into a quantized KV cache run on the CPU because the GPU writes wrong data. Unset by default (they run on the GPU). The Safe preset sets it to 1. On a driver with the 8-bit SSBO fix the GPU writes correct data, so leaving it unset is safe there, and the KV cache type now follows Settings (it used to be forced to F16 on Vulkan).',
  ],
  [
    'GGML_VK_UNSUPPORTED_OPS=SSM_CONV,SOFT_MAX',
    'Operations (by ggml name) that run on the CPU instead of the GPU.',
  ],
  [
    'GGML_VK_ALLOWED_OPS=MUL_MAT,ADD',
    'Only these operations run on the GPU, everything else on the CPU. Useful to find which operation breaks the output.',
  ],
  [
    'RNLLAMA_VK_NO_WG512=0',
    'Set to 1, avoids the 512-wide soft_max shaders, which make the driver kill the app (long contexts without flash attention). Unset by default (they are allowed). The Safe preset sets it to 1.',
  ],
  [
    'RNLLAMA_VK_ENABLE_BDA=1',
    'Enables buffer device address. Off by default because it crashed Adreno 660 drivers.',
  ],
  ['GGML_VK_DISABLE_F16=1', 'No 16-bit float shaders (everything in 32-bit).'],
  [
    'GGML_VK_DISABLE_FUSION=1',
    'Do not fuse consecutive operations into one shader.',
  ],
  [
    'GGML_VK_DISABLE_INTEGER_DOT_PRODUCT=1',
    'Do not use integer dot product matrix multiplications.',
  ],
  ['GGML_VK_DISABLE_MMVQ=1', 'Do not use the quantized matrix-vector shaders.'],
  [
    'GGML_VK_DISABLE_GRAPH_OPTIMIZE=1',
    'Do not reorder operations in the graph.',
  ],
  [
    'GGML_VK_DISABLE_MULTI_ADD=1',
    'Do not combine several additions into one shader.',
  ],
  [
    'GGML_VK_DISABLE_NARROW_MUL_MAT=1',
    'Do not use the narrow-matrix multiplication shaders.',
  ],
  ['GGML_VK_DISABLE_DOT2=1', 'Do not use the dot2 fp16 instructions.'],
  [
    'GGML_VK_DISABLE_ASYNC=1',
    'Do the work in one queue, without asynchronous transfers.',
  ],
  [
    'GGML_VK_DISABLE_DESCRIPTOR_REUSE=1',
    'Do not reuse descriptor sets between operations.',
  ],
  [
    'GGML_VK_MAX_NODES_PER_SUBMIT=100',
    'How many graph operations are sent to the GPU per submission. Smaller values can avoid GPU timeouts.',
  ],
  ['GGML_VK_PREFER_HOST_MEMORY=1', 'Allocate buffers in host memory first.'],
  [
    'GGML_VK_FORCE_MAX_ALLOCATION_SIZE=134217728',
    'Largest single allocation in bytes. Lower it if allocations fail.',
  ],
  [
    'GGML_VK_SUBALLOCATION_BLOCK_SIZE=268435456',
    'Block size in bytes for sub-allocating memory.',
  ],
  [
    'RNLLAMA_VK_SELFTEST=1',
    'Runs the GPU self-test when the next model loads (2 adds large sizes and may kill the driver). Removed after it runs; the report appears above.',
  ],
  [
    'RNLLAMA_VK_SELFTEST_ONLY=soft_max',
    'Self-test: only run cases whose names contain one of these comma separated fragments.',
  ],
  [
    'RNLLAMA_VK_SELFTEST_SKIP=flash_attn',
    'Self-test: skip cases whose names contain one of these fragments (use it to get past a case that kills the app).',
  ],
  [
    'RNLLAMA_VK_LOG_PIPELINES=1',
    'Logs every shader the driver compiles to logcat (tag RNLlamaVk).',
  ],
  [
    'RNLLAMA_VK_PIPELINE_CACHE=<path>',
    'Path of the file the compiled Vulkan pipelines are saved to and reloaded from (the app sets it to the Turnip pipeline cache automatically; without it the cache is off and pipelines compile on every load). Set it empty to turn the cache off.',
  ],
  [
    'GGML_VK_ENABLE_LM_HEAD_SPLIT=1',
    'Vulkan experiment, off by default: runs an oversized tied lm_head (over the driver 128 MiB storage-buffer range, e.g. LFM3 q6_K head at 205 MiB) on the GPU in split chunks instead of silently falling back to CPU. Measured on Galaxy S21/Turnip it was slower (decode 5.05 vs 6.75 t/s), so leave it off unless experimenting. Remove the line or set it to 0 to turn it off. GGML_VK_DISABLE_LM_HEAD_SPLIT=1 forces it off even if this is set; GGML_VK_DISABLE_LM_HEAD_MATVEC=1 uses the slower matrix-matrix chunks instead of mat-vec when enabled.',
  ],
  [
    'GGML_OPENCL_PROFILE=1',
    'OpenCL: times every kernel and logs a summary table to logcat when the model is released. Slower while on; for diagnosing speed, not normal use. Presence is what counts — remove the line to turn it off, setting it to 0 does not. Applies whether or not the Turnip driver is on, and wins over the opencl-profile marker file.',
  ],
  [
    'GGML_OPENCL_NO_WARMUP=1',
    'OpenCL: skips the background kernel warm-up at app start, so the first model load compiles the kernels instead (about 30 seconds the first time, then cached). Presence is what counts — setting it to 0 does not re-enable warm-up. Wins over the "Prepare OpenCL kernels at start" switch above and the opencl-no-warmup marker file; remove the line to follow the switch again.',
  ],
  [
    'GGML_OPENCL_FORCE_Q4_0_DP4A=1',
    'OpenCL experiment: tries the dense Q4_0 dp4a prefill kernel on devices without cl_khr_integer_dot_product (only cl_qcom_dot_product8). No effect where integer dot product is available. Wrong results or a failed kernel build are possible.',
  ],
  [
    'GGML_OPENCL_ADRENO_USE_LARGE_BUFFER=1',
    'OpenCL: requests large buffers on Adreno. The app already sets this on newer Snapdragon 8-series phones; elsewhere it only takes effect if the driver supports cl_qcom_large_buffer and its compiler accepts it, otherwise regular buffers are used (logged, not fatal). Presence is what counts — setting it to 0 still requests it, so it cannot turn the app setting off; remove the line instead.',
  ],
];

/**
 * Fork-only settings row (Android): use a Vulkan driver — an imported Mesa Turnip driver
 * through libadrenotools, or the system (Qualcomm) driver when no driver is imported.
 * The switch and the imported driver are stored as files that the patched
 * llama.rn reads when the app starts, so every change needs an app restart.
 *
 * Kept in its own file so upstream syncs never touch it.
 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export const TurnipDriverRow: React.FC = () => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const [state, setState] = useState<TurnipState | null>(null);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const [envText, setEnvText] = useState('');
  const [envDirty, setEnvDirty] = useState(false);
  const [selfTest, setSelfTest] = useState('');
  const [lastPipeline, setLastPipeline] = useState('');
  const [pipelineCacheSize, setPipelineCacheSize] = useState<number | null>(
    null,
  );
  const [helpVisible, setHelpVisible] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const nextState = await getTurnipState();
      setState(nextState);
      setSelfTest(await getTurnipSelfTest());
      setLastPipeline(await getTurnipLastPipeline());
      setPipelineCacheSize(
        await getTurnipPipelineCacheSize(nextState.systemDriver),
      );
    } catch (error) {
      console.warn('Failed to read the custom driver state:', error);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    getTurnipEnv()
      .then(setEnvText)
      .catch(error => console.warn('Failed to read the driver env:', error));
  }, []);

  if (Platform.OS !== 'android' || !state) {
    return null;
  }

  const hasDriver = state.driverName !== null || state.pendingImport;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
      setChanged(true);
    } catch (error) {
      Alert.alert('Custom Vulkan driver', (error as Error).message);
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  const onToggle = (value: boolean) => run(() => setTurnipEnabled(value));

  const onRunSelfTest = (level: number) =>
    run(async () => {
      const lines = envText
        .split('\n')
        .filter(line => !line.trim().startsWith('RNLLAMA_VK_SELFTEST='));
      const next = [...lines, `RNLLAMA_VK_SELFTEST=${level}`].join('\n').trim();
      await setTurnipEnv(next);
      await clearTurnipSelfTest();
      setEnvText(next);
      setEnvDirty(false);
    });

  const applyPreset = (text: string) => {
    setEnvText(text);
    setEnvDirty(true);
  };

  // Which preset the environment box currently matches (null for a
  // hand-edited/custom set). Matches on the box contents, so the
  // highlight follows a tap immediately, before Save is pressed.
  const activePreset = getActiveTurnipPreset(envText);

  const onSaveEnv = () =>
    run(async () => {
      await setTurnipEnv(envText);
      setEnvDirty(false);
    });

  const onDismissSelfTest = async () => {
    try {
      await clearTurnipSelfTest();
      setSelfTest('');
    } catch (error) {
      console.warn('Failed to dismiss the self-test report:', error);
    }
  };

  const onDismissLastPipeline = async () => {
    try {
      await clearTurnipLastPipeline();
      setLastPipeline('');
    } catch (error) {
      console.warn('Failed to dismiss the last-pipeline notice:', error);
    }
  };

  const onDismissImportError = async () => {
    try {
      await clearTurnipImportError();
      setState(prev => (prev ? {...prev, importError: null} : prev));
    } catch (error) {
      console.warn('Failed to dismiss the driver import error:', error);
    }
  };

  // Clearing the cache needs no restart notice: it only affects the next model
  // load, which recompiles the shaders from scratch.
  const onClearPipelineCache = async () => {
    try {
      await clearTurnipPipelineCache(state?.systemDriver ?? false);
      setPipelineCacheSize(null);
    } catch (error) {
      console.warn('Failed to clear the pipeline cache:', error);
    }
  };

  const onImport = () =>
    run(async () => {
      await importTurnipDriver();
    });

  const onRemove = () =>
    Alert.alert(
      'Remove driver',
      'Delete the imported driver and its environment variables, and turn the custom driver off?',
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => run(removeTurnipDriver),
        },
      ],
    );

  const driverText = state.pendingImport
    ? 'Driver package imported, it is unpacked the next time the app starts.'
    : state.systemDriver
      ? 'System driver (Qualcomm).'
      : state.driverName
        ? `Driver: ${state.driverName}`
        : 'No driver imported yet. Turn the switch on for the system driver.';

  const versionValue =
    state.driverVersion ??
    'unknown (import a package with meta.json for the version)';
  const versionText = state.pendingImport
    ? 'Vulkan Ver: available after the app restarts'
    : state.systemDriver
      ? 'Vulkan Ver: system driver'
      : `Vulkan Ver: ${versionValue}`;

  return (
    <View>
      <View style={styles.switchContainer}>
        <View style={styles.textContainer}>
          <Text variant="titleMedium" style={styles.textLabel}>
            Vulkan driver
          </Text>
          <Text variant="labelSmall" style={styles.textDescription}>
            With a driver imported, loads it through libadrenotools; with none
            imported, uses the system (Qualcomm) driver. Adds a Vulkan GPU
            option to the device selection. Experimental.
          </Text>
        </View>
        <Switch
          testID="turnip-driver-switch"
          value={state.enabled}
          disabled={busy}
          onValueChange={onToggle}
        />
      </View>
      <Text variant="labelSmall" style={styles.textDescription}>
        {driverText}
      </Text>
      {(hasDriver || state.systemDriver) && (
        <Text
          testID="turnip-driver-version"
          variant="labelSmall"
          style={styles.textDescription}>
          {versionText}
        </Text>
      )}
      {state.systemDriver && (
        <Text variant="labelSmall" style={styles.textDescription}>
          System driver mode: the run is a clean control — the Turnip
          workarounds are ignored. OpenCL variables in the box below still
          apply.
        </Text>
      )}
      {state.importError !== null && (
        <View style={localStyles.errorRow}>
          <Text
            testID="turnip-import-error"
            variant="labelSmall"
            style={[
              styles.textDescription,
              {color: theme.colors.error},
              localStyles.errorText,
            ]}>
            {`Driver import failed: ${state.importError}`}
          </Text>
          <Button
            testID="turnip-import-error-dismiss"
            compact
            onPress={onDismissImportError}>
            Dismiss
          </Button>
        </View>
      )}
      <View style={localStyles.buttonRow}>
        <Button
          testID="turnip-import-button"
          mode="outlined"
          disabled={busy}
          onPress={onImport}>
          {hasDriver ? 'Replace driver' : 'Import driver'}
        </Button>
        {hasDriver && (
          <Button
            testID="turnip-remove-button"
            disabled={busy}
            onPress={onRemove}>
            Remove
          </Button>
        )}
      </View>
      <TextInput
        testID="turnip-env-input"
        mode="outlined"
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        label="Environment variables (Vulkan / OpenCL)"
        placeholder="GGML_VK_DISABLE_F16=1"
        value={envText}
        onChangeText={text => {
          setEnvText(text);
          setEnvDirty(true);
        }}
        style={localStyles.envInput}
      />
      <View style={localStyles.buttonRow}>
        <Button
          testID="turnip-preset-default"
          compact
          mode={activePreset === 'default' ? 'contained' : 'text'}
          onPress={() => applyPreset(ENV_PRESETS.default)}>
          Default
        </Button>
        <Button
          testID="turnip-preset-safe"
          compact
          mode={activePreset === 'safe' ? 'contained' : 'text'}
          onPress={() => applyPreset(ENV_PRESETS.safe)}>
          Safe
        </Button>
        <Button
          testID="turnip-preset-minimal"
          compact
          mode={activePreset === 'minimal' ? 'contained' : 'text'}
          onPress={() => applyPreset(ENV_PRESETS.minimal)}>
          Minimal
        </Button>
        <Button
          testID="turnip-env-help-button"
          compact
          onPress={() => setHelpVisible(true)}>
          Help
        </Button>
      </View>
      <Text variant="labelSmall" style={styles.textDescription}>
        Default: The driver as it ships — no workarounds. Also the out-of-box
        setting (an empty box). Safe: The app's known workarounds for this
        driver's bugs, listed explicitly. Minimal: Default plus extra
        conservative disables (no 16-bit float shaders, no integer dot product,
        no fusion) — the GPU does the least. The highlighted button is the mode
        the box currently matches. On a driver with the 8-bit SSBO fix, use
        Default — the workarounds are only needed on a stock driver. The presets
        are Vulkan-only and replace the whole box, so they also remove any
        OpenCL lines (GGML_OPENCL_*) you added by hand; OpenCL variables apply
        whether or not the Turnip driver is on and win over the opencl-env file.
        Restart the app after saving.
      </Text>
      <Button
        testID="turnip-env-save-button"
        disabled={busy || !envDirty}
        onPress={onSaveEnv}>
        Save variables
      </Button>
      <Button
        testID="turnip-selftest-button"
        mode="outlined"
        disabled={busy || !state.enabled}
        onPress={() => onRunSelfTest(1)}>
        Run GPU self-test on next launch
      </Button>
      <Button
        testID="turnip-selftest-extended-button"
        disabled={busy || !state.enabled}
        onPress={() => onRunSelfTest(2)}>
        Extended self-test (large sizes, may crash the app)
      </Button>
      {lastPipeline !== '' && (
        <>
          <Text
            selectable
            variant="labelSmall"
            style={[styles.textDescription, localStyles.report]}>
            {`The last run ended while the GPU driver was compiling:\n${lastPipeline}`}
          </Text>
          <View style={localStyles.buttonRow}>
            <Button
              testID="turnip-last-pipeline-dismiss"
              compact
              onPress={onDismissLastPipeline}>
              Dismiss
            </Button>
          </View>
        </>
      )}
      {selfTest !== '' && (
        <>
          <Text
            selectable
            variant="labelSmall"
            style={[styles.textDescription, localStyles.report]}>
            {selfTest}
          </Text>
          <View style={localStyles.buttonRow}>
            <Button
              testID="turnip-selftest-dismiss"
              compact
              onPress={onDismissSelfTest}>
              Dismiss
            </Button>
          </View>
        </>
      )}
      <View style={localStyles.errorRow}>
        <Text
          testID="turnip-pipeline-cache-size"
          variant="labelSmall"
          style={[styles.textDescription, localStyles.errorText]}>
          {pipelineCacheSize === null
            ? 'Shader cache: none yet'
            : `Shader cache: ${formatBytes(pipelineCacheSize)}`}
        </Text>
        {pipelineCacheSize !== null && (
          <Button
            testID="turnip-pipeline-cache-clear"
            compact
            onPress={onClearPipelineCache}>
            Clear
          </Button>
        )}
      </View>
      <Modal
        visible={helpVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setHelpVisible(false)}>
        <View
          style={[
            localStyles.helpBackdrop,
            {backgroundColor: theme.colors.backdrop},
          ]}>
          <View
            style={[
              localStyles.helpCard,
              {backgroundColor: theme.colors.surface},
            ]}>
            <Text variant="titleMedium">
              Environment variables (Vulkan / OpenCL)
            </Text>
            <ScrollView>
              {ENV_HELP.map(([name, description]) => (
                <View key={name} style={localStyles.helpItem}>
                  <Text variant="labelLarge" selectable>
                    {name}
                  </Text>
                  <Text variant="bodySmall">{description}</Text>
                </View>
              ))}
            </ScrollView>
            <Button onPress={() => setHelpVisible(false)}>Close</Button>
          </View>
        </View>
      </Modal>
      {changed && (
        <Text
          testID="turnip-restart-notice"
          variant="labelSmall"
          style={styles.textDescription}>
          Restart the app for the change to take effect.
        </Text>
      )}
    </View>
  );
};
