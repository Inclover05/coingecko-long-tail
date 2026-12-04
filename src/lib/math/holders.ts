import { isSolanaAddress, isU64, sameSnapshot } from '../solana/validation';
import type { AccountSnapshot, MintSnapshot } from '../solana/validation';
import { add, compare, formatDecimal, formatNullable, nonnegativeDecimal, percent, ratio, zero } from './exact';

type Holder = Readonly<{
  rank: number;
  entityId: string | null;
  address: string;
  entityKind: 'owner' | 'token_account' | 'unknown';
  supplyPercent: string | null;
}>;
type KnownVault = Readonly<{ mint: string; address: string; verifiedAuthority: string | null }>;

export function summarizeHolders(mint: string, rows: readonly Holder[], knownVaults: readonly KnownVault[]) {
  if (!isSolanaAddress(mint) || rows.length > 20) return { status: 'invalid' } as const;
  const vaults = knownVaults.filter(vault => vault.mint === mint && isSolanaAddress(vault.address));
  const byAccount = new Map(vaults.map(vault => [vault.address, vault]));
  const authorities = new Set(vaults.map(vault => vault.verifiedAuthority).filter(key => key && isSolanaAddress(key)));
  const hundred = ratio(100n);
  const validated = rows.flatMap(row => {
    const share = nonnegativeDecimal(row.supplyPercent);
    if (!Number.isInteger(row.rank) || row.rank < 1 || row.rank > 20
      || !isSolanaAddress(row.address) || !share || compare(share, hundred) > 0) return [];
    return [{ row, share }];
  }).sort((a, b) => a.row.rank - b.row.rank);
  const owners = new Set(validated.filter(({ row }) => row.entityKind === 'owner').map(({ row }) => row.address));
  let share = zero;
  const addresses = new Set<string>();
  const entityIds = new Set<string>();
  const included = validated.flatMap(({ row, share: itemShare }) => {
    const vault = row.entityKind === 'token_account' ? byAccount.get(row.address) : undefined;
    if (addresses.has(row.address) || (row.entityId && entityIds.has(row.entityId))
      || (vault?.verifiedAuthority && owners.has(vault.verifiedAuthority))) return [];
    addresses.add(row.address);
    if (row.entityId) entityIds.add(row.entityId);
    share = add(share, itemShare);
    const classification = vault ? 'verified_vault'
      : row.entityKind === 'owner' && authorities.has(row.address) ? 'verified_authority' : 'unknown';
    return [{ ...row, supplyPercent: formatDecimal(itemShare), classification } as const];
  });
  const consistent = compare(share, hundred) <= 0;
  return {
    status: rows.length === 0 ? 'empty' : included.length === rows.length && consistent ? 'ok' : 'partial',
    denominator: 'provider_supply', received: rows.length, included, validRows: included.length,
    topSharePercent: included.length && consistent ? formatNullable(share) : null,
    classifiedRows: included.filter(row => row.classification !== 'unknown').length,
  } as const;
}

export function rpcSupplyShare(mint: MintSnapshot, holder: AccountSnapshot & { mint: string; account: string; balanceAtomic: bigint }) {
  if (!sameSnapshot(mint, holder) || !isSolanaAddress(mint.mint) || !isSolanaAddress(holder.account) || mint.mint !== holder.mint
    || !isU64(mint.supplyAtomic) || !isU64(holder.balanceAtomic) || holder.balanceAtomic > mint.supplyAtomic) return null;
  return formatNullable(percent(ratio(holder.balanceAtomic), ratio(mint.supplyAtomic)));
}
