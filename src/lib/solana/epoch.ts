import { isU64, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from './validation';

type EpochSchedule = Readonly<{
  slotsPerEpoch: bigint;
  leaderScheduleSlotOffset: bigint;
  firstNormalEpoch: bigint;
  firstNormalSlot: bigint;
  warmup: boolean;
}>;

export function epochAtSlot(slot: bigint, schedule: EpochSchedule): bigint | null {
  const { slotsPerEpoch, leaderScheduleSlotOffset, firstNormalEpoch, firstNormalSlot, warmup } = schedule;
  if (![slot, slotsPerEpoch, leaderScheduleSlotOffset, firstNormalEpoch, firstNormalSlot].every(isU64)
    || typeof warmup !== 'boolean' || slotsPerEpoch < 32n) return null;

  // Each warmup epoch is twice the previous length, starting at 32 slots.
  let warmupEpochs = 0n;
  let length = 32n;
  let start = 0n;
  let containingEpoch: bigint | null = null;
  while (warmup && length < slotsPerEpoch) {
    if (slot >= start && slot < start + length) containingEpoch = warmupEpochs;
    start += length;
    length *= 2n;
    warmupEpochs++;
  }
  if (firstNormalEpoch !== warmupEpochs || firstNormalSlot !== start || !isU64(length)) return null;
  return slot < firstNormalSlot ? containingEpoch : firstNormalEpoch + (slot - firstNormalSlot) / slotsPerEpoch;
}

type EpochInfo = Readonly<{ epoch: bigint; absoluteSlot: bigint; slotIndex: bigint; slotsInEpoch: bigint }>;

export function epochFromConfirmedInterval(slot: bigint, info: EpochInfo): bigint | null {
  const { epoch, absoluteSlot, slotIndex, slotsInEpoch } = info;
  if (![slot, epoch, absoluteSlot, slotIndex, slotsInEpoch].every(isU64) || slotsInEpoch < 32n
    || slotIndex >= slotsInEpoch || slotIndex > absoluteSlot) return null;
  const start = absoluteSlot - slotIndex;
  return slot >= start && slot - start < slotsInEpoch ? epoch : null;
}

export type TransferFeeRate = Readonly<{ epoch: bigint; basisPoints: number; maximumFeeAtomic: bigint }>;
export type TransferFeeConfig = Readonly<{ older: TransferFeeRate; newer: TransferFeeRate }>;
export type TransferFeeObservation =
  | Readonly<{ status: 'absent' | 'unknown' }>
  | Readonly<{ status: 'present'; active: TransferFeeRate | null }>;

export function activeTransferFee(
  program: string,
  extensions: readonly string[] | null,
  config: TransferFeeConfig | null,
  epoch: bigint | null,
): TransferFeeObservation {
  if (program === TOKEN_PROGRAM && !config && (extensions === null || extensions.length === 0)) return { status: 'absent' };
  if (program !== TOKEN_2022_PROGRAM || extensions === null) return { status: 'unknown' };
  if (!extensions.includes('transferFeeConfig')) return { status: config ? 'unknown' : 'absent' };

  if (!config || !isU64(epoch)) return { status: 'present', active: null };
  const valid = [config.older, config.newer].every(rate => isU64(rate.epoch) && isU64(rate.maximumFeeAtomic)
    && Number.isInteger(rate.basisPoints) && rate.basisPoints >= 0 && rate.basisPoints <= 10_000);
  if (!valid || config.older.epoch > config.newer.epoch) {
    return { status: 'present', active: null };
  }
  return { status: 'present', active: epoch < config.newer.epoch ? config.older : config.newer };
}
