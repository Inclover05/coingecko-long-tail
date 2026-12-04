import { checkMintSupply, checkQuoteAmount, isSolanaAddress, isU64, sameSnapshot } from '../solana/validation';
import type { AccountSnapshot, MintSnapshot } from '../solana/validation';
import { divide, formatDecimal, formatNullable, multiply, positiveDecimal, ratio, subtract } from './exact';

export type PositionUnit = 'usd' | 'token';
export type PositionInput = Readonly<{ unit: PositionUnit; value: string; roundDown?: boolean }>;
export type VaultBalance = AccountSnapshot & Readonly<{
  address: string;
  mint: string;
  verified: boolean;
  balanceAtomic: bigint;
}>;

export function outsideKnownVaults(mint: MintSnapshot, vaults: readonly VaultBalance[]) {
  if (checkMintSupply(mint) !== 'ok' || mint.supplyAtomic === null) return null;
  const balances = new Map<string, bigint>();
  for (const vault of vaults) {
    if (!vault.verified || vault.mint !== mint.mint) continue;
    if (!sameSnapshot(mint, vault) || !isSolanaAddress(vault.address) || !isU64(vault.balanceAtomic)) return null;
    const existing = balances.get(vault.address);
    if (existing !== undefined && existing !== vault.balanceAtomic) return null;
    balances.set(vault.address, vault.balanceAtomic);
  }
  if (balances.size === 0) return null;
  const total = Array.from(balances.values()).reduce((sum, amount) => sum + amount, 0n);
  return total <= mint.supplyAtomic ? mint.supplyAtomic - total : null;
}

export function plainInput(value: string) {
  return value.length <= 100 && /^\d+(?:\.\d+)?(?![\s\S])/.test(value)
    && value.replace('.', '').replace(/^0+/, '').length <= 60;
}

export function normalizePosition(input: PositionInput, mint: MintSnapshot, referencePrice: string | null, vaults: readonly VaultBalance[] = []) {
  const mintStatus = checkMintSupply(mint);
  if (mintStatus !== 'ok') return { status: 'invalid', reason: mintStatus } as const;
  if (!plainInput(input.value)) return { status: 'invalid', reason: 'invalid_amount' } as const;
  const requested = positiveDecimal(input.value);
  if (!requested) return { status: 'invalid', reason: 'invalid_amount' } as const;
  const decimals = mint.decimals!;
  const fractionDigits = input.value.split('.')[1]?.length ?? 0;
  if (input.unit === 'usd' ? fractionDigits > 8 : fractionDigits > decimals && !input.roundDown) {
    return { status: 'invalid', reason: 'input_precision' } as const;
  }

  const price = positiveDecimal(referencePrice);
  if (input.unit === 'usd' && !price) return { status: 'invalid', reason: 'price_unavailable' } as const;
  const scale = 10n ** BigInt(decimals);
  const requestedTokens = input.unit === 'usd' && price ? divide(requested, price) : requested;
  const atomic = multiply(requestedTokens, ratio(scale));
  const amountAtomic = atomic.numerator / atomic.denominator;
  const check = checkQuoteAmount(mint, amountAtomic);
  if (check !== 'ok') return { status: 'invalid', reason: check } as const;

  const units = ratio(amountAtomic, scale);
  const valuation = price ? multiply(units, price) : null;
  const outside = outsideKnownVaults(mint, vaults);
  return {
    status: 'ok', input, amountAtomic, tokenQuantity: formatDecimal(units),
    referenceUsd: formatNullable(valuation), referencePrice: formatNullable(price),
    roundingLoss: formatDecimal(subtract(requested, input.unit === 'usd' ? valuation! : units)),
    outsideKnownVaultsAtomic: outside, exceedsOutsideKnownVaults: outside === null ? null : amountAtomic > outside,
  } as const;
}

export type NormalizedPosition = Extract<ReturnType<typeof normalizePosition>, { status: 'ok' }>;

export function projectPositionUnit(position: NormalizedPosition, unit: PositionUnit) {
  return { unit, value: unit === 'usd' ? position.referenceUsd : position.tokenQuantity, position };
}

type LadderRequest = Readonly<{ amountAtomic: bigint; kind: 'custom' | 'usd_preset' | 'token_multiple' | 'supply_fraction'; presetUsd?: string }>;

export function planQuoteLadder(custom: PositionInput, mint: MintSnapshot, price: string | null, vaults: readonly VaultBalance[] = []) {
  const position = normalizePosition(custom, mint, price, vaults);
  if (position.status !== 'ok') return { ...position, requests: [], skipped: [] } as const;
  const requests: LadderRequest[] = [{ kind: 'custom', amountAtomic: position.amountAtomic }];
  const skipped: { kind: LadderRequest['kind']; reason: string; presetUsd?: string; amountAtomic?: bigint }[] = [];
  const seen = new Set([position.amountAtomic]);
  function append(request: LadderRequest) {
    const check = checkQuoteAmount(mint, request.amountAtomic);
    if (check !== 'ok' || seen.has(request.amountAtomic)) {
      skipped.push({ ...request, reason: check === 'ok' ? 'duplicate' : check });
      return;
    }
    seen.add(request.amountAtomic);
    requests.push(request);
  }

  if (position.referencePrice === null) {
    for (const amountAtomic of [position.amountAtomic / 4n, position.amountAtomic / 2n, position.amountAtomic * 2n]) {
      append({ kind: 'token_multiple', amountAtomic });
    }
  } else {
    let customDuplicate = false;
    let invalidPreset = false;
    function appendUsd(presetUsd: string) {
      const candidate = normalizePosition({ unit: 'usd', value: presetUsd }, mint, price);
      if (candidate.status !== 'ok') {
        skipped.push({ kind: 'usd_preset', presetUsd, reason: candidate.reason });
        invalidPreset = true;
        return;
      }
      if (candidate.amountAtomic === position.amountAtomic) customDuplicate = true;
      append({ kind: 'usd_preset', presetUsd, amountAtomic: candidate.amountAtomic });
    }
    for (const value of ['250', '1000', '5000']) appendUsd(value);
    if (customDuplicate) appendUsd('25000');
    if (invalidPreset) {
      const outside = position.outsideKnownVaultsAtomic;
      const basis = outside !== null && outside > 0n ? outside : mint.supplyAtomic!;
      for (const percent of [1n, 5n, 10n]) {
        if (requests.length === 4) break;
        append({ kind: 'supply_fraction', amountAtomic: basis * percent / 100n });
      }
    }
  }
  return { status: 'ok', position, requests, skipped } as const;
}
