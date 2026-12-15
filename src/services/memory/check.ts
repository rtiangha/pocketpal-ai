import {budgetFor, readLiveFreeMemory, readTotalMemory} from './budget';
import {need} from './need';
import {classify} from './policy';
import type {MemoryCheck, MemoryOperation, MemorySet, TotalRead} from './types';

/** `acceptedNeedBytes`: a tight need the user already accepted fits. */
export interface CheckOptions {
  acceptedNeedBytes?: number | null;
}

export const check = (
  set: MemorySet,
  op: MemoryOperation,
  total: TotalRead,
  {acceptedNeedBytes}: CheckOptions = {},
): MemoryCheck => {
  try {
    const budget = budgetFor(op, total);
    if (budget.kind === 'unavailable') {
      return {kind: 'unavailable', error: budget.error};
    }
    const {rows, needBytes} = need(set);
    return {
      kind: 'checked',
      status: classify(needBytes, budget, acceptedNeedBytes),
      needBytes,
      fitBytes: budget.fitBytes,
      totalBytes: budget.totalBytes,
      rows,
    };
  } catch (error) {
    return {kind: 'unavailable', error};
  }
};

export const checkNow = async (
  set: MemorySet,
  op: MemoryOperation,
  options?: CheckOptions,
): Promise<MemoryCheck> => {
  const result = check(set, op, await readTotalMemory(), options);
  // Fork (#930): cap the fit line by live free RAM on the surfaces that
  // previously read it (load check, model badge). The context sheet's line
  // was never live-capped, so its synchronous check stays as upstream wrote
  // it, and the speech line keeps upstream's thresholds. The cap only ever
  // lowers the line; cold-start and unavailable behaviour is unchanged.
  if (
    result.kind !== 'checked' ||
    (op !== 'load' && op !== 'badge') ||
    result.fitBytes === null ||
    !Number.isFinite(result.fitBytes)
  ) {
    return result;
  }
  const liveFreeBytes = await readLiveFreeMemory();
  if (liveFreeBytes === undefined || liveFreeBytes >= result.fitBytes) {
    return result;
  }
  return {
    ...result,
    fitBytes: liveFreeBytes,
    status: classify(
      result.needBytes,
      {
        fitBytes: liveFreeBytes,
        totalBytes: result.totalBytes,
      },
      options?.acceptedNeedBytes,
    ),
  };
};
