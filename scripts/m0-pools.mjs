// The pinned SDK is a dev-only reference. This file is invoked only by the live probe.
import sdk from '@meteora-ag/cp-amm-sdk';
import { isAddress } from '@solana/kit';

const wrappedSol = 'So11111111111111111111111111111111111111112';
const clockAddress = 'SysvarC1ock11111111111111111111111111111111';
const btvPool = 'BYTDqF6kjSMsCCpq2WyQwKQW1fvGyWaddDZqap3LWUy7';
const requireFact = (condition, reason) => {
  if (!condition) throw new Error(reason);
};
const capabilities = new Set([
  'pool-layout-or-direction', 'snapshot-changed', 'unsupported-mint', 'invalid-vault',
  'unverified-clock', 'active-fee-scheduler', 'unsupported-fee-scheduler', 'invalid-fee',
  'inconsistent-reserves', 'no-supply-valid-input', 'parity-or-bounds', 'baseline-below-resolution',
]);
const big = value => BigInt(value.toString());

function accountBytes(account) {
  return Array.isArray(account?.data) && account.data[1] === 'base64'
    ? Buffer.from(account.data[0], 'base64') : null;
}

function sdkFields(value) {
  if (Array.isArray(value)) return value.map(sdkFields);
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [
    key.replace(/_([a-z0-9])/g, (_, part) => part.toUpperCase()), sdkFields(field),
  ]));
}

function poolState(account) {
  const bytes = accountBytes(account);
  if (!bytes || account.owner !== sdk.CP_AMM_PROGRAM_ID.toBase58()
    || bytes.length !== sdk.cpAmmCoder.accounts.size('Pool')) return null;
  try {
    return sdkFields(sdk.cpAmmCoder.accounts.decode('Pool', bytes));
  } catch {
    return null;
  }
}

function supportsPool(state) {
  return state?.layoutVersion === 1 && state.poolStatus === 0 && state.collectFeeMode === 2
    && state.poolFees.dynamicFee.initialized === 0 && state.tokenBMint.toBase58() === wrappedSol
    && !state.tokenAMint.equals(state.tokenBMint);
}

function vaultAmount(account, mint, authority, mintAccount) {
  const parsed = account?.data?.parsed;
  const info = parsed?.info;
  requireFact(account?.owner === mintAccount.owner && parsed?.type === 'account'
    && info.mint === mint && info.owner === authority && info.state === 'initialized'
    && (info.extensions ?? []).every(ext => ext.extension === 'immutableOwner')
    && typeof info.tokenAmount?.amount === 'string' && /^\d{1,20}$/.test(info.tokenAmount.amount),
  'invalid-vault');
  const atomic = BigInt(info.tokenAmount.amount);
  requireFact(atomic <= (1n << 64n) - 1n, 'invalid-vault');
  return atomic;
}

function currentPoint(state, clock, slot) {
  requireFact(Number.isSafeInteger(slot) && slot > 0, 'unverified-clock');
  if (state.activationType === sdk.ActivationType.Slot) return BigInt(slot);
  requireFact(state.activationType === sdk.ActivationType.Timestamp
    && clock?.owner === 'Sysvar1111111111111111111111111111111111111', 'unverified-clock');
  const bytes = accountBytes(clock);
  if (bytes?.length === 40 && bytes.readBigUInt64LE(0) === BigInt(slot)) return bytes.readBigInt64LE(32);
  const parsed = clock?.data?.parsed;
  requireFact(parsed?.type === 'clock' && parsed.info?.slot === slot
    && Number.isSafeInteger(parsed.info.unixTimestamp), 'unverified-clock');
  return BigInt(parsed.info.unixTimestamp);
}

function terminalFee(state, point) {
  const raw = state.poolFees.baseFee.baseFeeInfo.data;
  const mode = sdk.getBaseFeeModeFromPodAlignedData(raw);
  if (mode === sdk.BaseFeeMode.FeeTimeSchedulerLinear || mode === sdk.BaseFeeMode.FeeTimeSchedulerExponential) {
    const fee = sdk.decodePodAlignedFeeTimeScheduler(Buffer.from(raw));
    requireFact(point > big(state.activationPoint) + BigInt(fee.numberOfPeriod) * big(fee.periodFrequency),
      'active-fee-scheduler');
    return big(sdk.getFeeTimeMinBaseFeeNumerator(fee.cliffFeeNumerator, fee.numberOfPeriod, fee.reductionFactor, mode));
  }
  if (mode === sdk.BaseFeeMode.FeeMarketCapSchedulerLinear || mode === sdk.BaseFeeMode.FeeMarketCapSchedulerExponential) {
    const fee = sdk.decodePodAlignedFeeMarketCapScheduler(Buffer.from(raw));
    requireFact(point > big(state.activationPoint) + big(fee.schedulerExpirationDuration), 'active-fee-scheduler');
    return big(sdk.getFeeMarketCapMinBaseFeeNumerator(fee.cliffFeeNumerator, fee.numberOfPeriod, fee.reductionFactor, mode));
  }
  throw new Error('unsupported-fee-scheduler');
}

function verifySnapshot(snapshot, expected, mintInfo) {
  const [pool, mintA, mintB, vaultA, vaultB, clock] = snapshot?.value ?? [];
  const state = poolState(pool);
  requireFact(supportsPool(state), 'pool-layout-or-direction');
  const identity = [state.tokenAMint, state.tokenBMint, state.tokenAVault, state.tokenBVault].map(key => key.toBase58());
  requireFact(identity.every((key, index) => key === expected[index]) && new Set(identity).size === 4, 'snapshot-changed');
  const mintInfos = [mintA, mintB].map(mintInfo);
  requireFact(mintInfos.every(info => info && (info.extensions ?? []).every(ext =>
    ['metadataPointer', 'tokenMetadata'].includes(ext.extension))), 'unsupported-mint');
  const authority = sdk.derivePoolAuthority().toBase58();
  const physicalA = vaultAmount(vaultA, identity[0], authority, mintA);
  const physicalB = vaultAmount(vaultB, identity[1], authority, mintB);
  const x = big(state.tokenAAmount);
  const y = big(state.tokenBAmount);
  const supply = BigInt(mintInfos[0].supply);
  const sqrt = big(state.sqrtPrice);
  const priceQ128 = y << 128n;
  // Exact interval for program floor(sqrt(floor((y << 128) / x))).
  requireFact(x > 0n && y > 0n && x <= physicalA && y <= physicalB && physicalA <= supply
    && sqrt > 0n && sqrt * sqrt * x <= priceQ128 && priceQ128 < (sqrt + 1n) ** 2n * x,
  'inconsistent-reserves');
  const point = currentPoint(state, clock, snapshot.context.slot);
  const fee = terminalFee(state, point);
  const denominator = BigInt(sdk.FEE_DENOMINATOR);
  requireFact(fee >= 0n && fee < denominator && fee <= big(sdk.getMaxFeeNumerator(state.feeVersion)), 'invalid-fee');
  const outside = supply - physicalA;
  const size = x / 1_000n < outside / 100n ? x / 1_000n : outside / 100n;
  requireFact(size >= 10n && size * 10n <= outside, 'no-supply-valid-input');
  const mode = sdk.getFeeMode(sdk.CollectFeeMode.Compounding, sdk.TradeDirection.AtoB, false);
  requireFact(!mode.feesOnInput && !mode.feesOnTokenA, 'invalid-fee');
  const BN = state.tokenAAmount.constructor;
  let vectors = 0;
  for (const input of [1n, size, size * 10n]) {
    let previous = y;
    for (const w of [0n, 1000n, 2500n, 5000n]) {
      const xs = x * (10_000n - w) / 10_000n;
      const ys = y * (10_000n - w) / 10_000n;
      const gross = ys * input / (xs + input);
      const net = gross - (gross * fee + denominator - 1n) / denominator;
      const sample = { ...state, tokenAAmount: new BN(String(xs)), tokenBAmount: new BN(String(ys)) };
      const reference = sdk.getSwapResultFromExactInput(sample, new BN(String(input)), mode, sdk.TradeDirection.AtoB, new BN(String(point)));
      const sdkGross = [reference.outputAmount, reference.claimingFee, reference.compoundingFee,
        reference.protocolFee, reference.referralFee].reduce((sum, value) => sum + big(value), 0n);
      requireFact(xs > 0n && ys > 0n && big(reference.amountLeft) === 0n
        && gross === sdkGross && net === big(reference.outputAmount)
        && gross <= ys && gross <= physicalB * (10_000n - w) / 10_000n
        && net >= 0n && net <= previous, 'parity-or-bounds');
      if (input === size && w === 0n) requireFact(net > 0n, 'baseline-below-resolution');
      previous = net;
      vectors++;
    }
  }
  return { slot: String(snapshot.context.slot), targetMint: identity[0], amountAtomic: String(size),
    decimals: mintInfos[0].decimals, staticFeeNumerator: String(fee), vectors };
}

export async function verifyPools({ read, rpc, report, gecko, mintInfo }) {
  const url = new URL('https://damm-v2.datapi.meteora.ag/pools');
  url.search = new URLSearchParams({ page: 1, page_size: 100, sort_by: 'tvl:desc', filter_by: 'token_y=' + wrappedSol });
  const response = await read('Meteora', 'candidate-metadata', url);
  const rows = response?.body?.data ?? response?.body?.pools ?? response?.body;
  const shortlist = response?.ok && Array.isArray(rows) ? rows.slice(0, 100)
    .filter(row => row.pool_config?.collect_fee_mode === 2).map(row => row.address).filter(isAddress) : [];
  const addresses = [...new Set([btvPool, ...shortlist])];
  const discovery = await rpc('getMultipleAccounts', [addresses, { commitment: 'confirmed', encoding: 'base64' }]);
  const candidates = addresses.flatMap((address, index) => {
    const state = poolState(discovery?.value?.[index]);
    return supportsPool(state) ? [{ address, state }] : [];
  });
  report('candidate-screen', { poolsRead: discovery?.value?.length ?? 0, passedInitialScreen: candidates.length });
  let verified = 0;
  for (const { address, state } of candidates.slice(0, 4)) {
    const keys = [state.tokenAMint, state.tokenBMint, state.tokenAVault, state.tokenBVault].map(key => key.toBase58());
    const snapshot = await rpc('getMultipleAccounts', [[address, ...keys, clockAddress], {
      commitment: 'confirmed', encoding: 'jsonParsed',
    }]);
    try {
      const evidence = verifySnapshot(snapshot, keys, mintInfo);
      report('candidate-chain-and-sdk-parity', { pool: address, ...evidence });
      verified++;
    } catch (error) {
      report('candidate-rejected', { pool: address, reason: capabilities.has(error.message) ? error.message : 'decode-or-sdk-failure' });
    }
    if (verified === 3) break;
  }
  await gecko('holders', '/onchain/networks/solana/tokens/B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111/top_holders', { holders: 20 });
  report('candidate-coverage', { verified, target: '2–3' });
  if (verified < 2) process.exitCode = 1;
}
