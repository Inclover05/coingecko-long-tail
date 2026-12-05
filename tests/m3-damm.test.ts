import { describe, expect, it } from 'vitest';
import sdk from '@meteora-ag/cp-amm-sdk';
import { dammOutput, historicalScenario, modelCurve, scenarioDisplay } from '../src/lib/math/damm-v2';
import { decodeDammPool, POOL_AUTHORITY, terminalFee, verifyDammSnapshot } from '../src/lib/server/damm-v2';
import { parseRpcJson } from '../src/lib/server/providers';
import { DAMM_V2_PROGRAM } from '../src/lib/solana/stress-eligibility';
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from '../src/lib/solana/validation';
import { pool, target, vaultA, vaultB } from './m1-fixtures';
import { USDC_MINT } from '../src/lib/solana/validation';
import { getBase58Encoder } from '@solana/kit';

const inputMint = target;
const outputMint = USDC_MINT;
const identities = [inputMint, outputMint, vaultA, vaultB];
const slot = '100';
const bytes = Buffer.alloc(1112);
bytes.set([241, 154, 109, 4, 17, 177, 109, 188]);
bytes[484] = 2;
bytes[486] = 1;
bytes[696] = 1;
bytes.writeBigUInt64LE(10_000_000n, 8);
bytes.writeBigUInt64LE(1n, 464);
bytes.writeBigUInt64LE(50n, 472);
bytes.writeBigUInt64LE(1_000_000n, 680);
bytes.writeBigUInt64LE(1_000_000n, 688);
identities.forEach((key, index) => bytes.set(getBase58Encoder().encode(key), 168 + index * 32));

function rawPool(payload = bytes, owner = DAMM_V2_PROGRAM) {
  const data: [string, string] = [payload.toString('base64'), 'base64'];
  return { owner, executable: false, data };
}
const parsed = (type: string, info: object, owner = TOKEN_PROGRAM) =>
  ({ owner, executable: false, data: { parsed: { type, info } } });
const mint = () => parsed('mint', { isInitialized: true, decimals: 6, supply: '9500000' });
const vault = (mint: string, owner = POOL_AUTHORITY) =>
  parsed('account', { mint, owner, state: 'initialized', tokenAmount: { amount: '1000001' } });
function fixture(values = [rawPool(), mint(), mint(), vault(inputMint), vault(outputMint), null] as unknown[]) {
  return { slot, values, retrievedAt: '2026-12-04T12:00:00.000Z' };
}
function synthetic() { return verifyDammSnapshot(pool, inputMint, identities, fixture()); }

function sdkPool(account: { data: [string, string] }) {
  function normalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(normalize);
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).map(([key, field]) => [
      key.replace(/_([a-z0-9])/g, (_, p: string) => p.toUpperCase()), normalize(field),
    ]));
  }
  type State = Parameters<typeof sdk.getSwapResultFromExactInput>[0];
  return normalize(sdk.cpAmmCoder.accounts.decode('Pool', Buffer.from(account.data[0], 'base64'))) as State;
}

function sdkComparison(model: ReturnType<typeof synthetic>, account: { data: [string, string] }, point: bigint) {
  const state = sdkPool(account);
  const bn = (v: bigint) => state.tokenAAmount.clone().imuln(0).add(new (state.tokenAAmount.constructor as typeof import('bn.js'))(String(v)));
  const feeMode = sdk.getFeeMode(sdk.CollectFeeMode.Compounding, sdk.TradeDirection.AtoB, false);
  const sample = BigInt(model.suggestedInput);
  const results: { input: string; bps: number; expected: string; actual: string; difference: string }[] = [];
  for (const input of [1n, 103n, sample, sample * 10n]) {
    let previous = BigInt(model.outputReserve);
    for (const bps of [0, 1000, 2500, 5000]) {
      const scale = BigInt(10_000 - bps);
      const x = BigInt(model.inputReserve) * scale / 10_000n;
      const y = BigInt(model.outputReserve) * scale / 10_000n;
      const physical = BigInt(model.physicalOutput) * scale / 10_000n;
      const local = dammOutput(x, y, physical, input, BigInt(model.fee));
      const transformed = { ...state, tokenAAmount: bn(x), tokenBAmount: bn(y) };
      const ref = sdk.getSwapResultFromExactInput(transformed, bn(input), feeMode, sdk.TradeDirection.AtoB, bn(point));
      const net = BigInt(ref.outputAmount.toString());
      const fees = [ref.claimingFee, ref.compoundingFee, ref.protocolFee, ref.referralFee]
        .reduce((sum, part) => sum + BigInt(part.toString()), 0n);
      expect(local).toEqual({ gross: net + fees, fee: fees, net });
      expect(ref.amountLeft.toString()).toBe('0');
      expect(net <= previous).toBe(true);
      previous = net;
      results.push({ input: String(input), bps, expected: String(net), actual: String(local!.net), difference: String(local!.net - net) });
    }
  }
  return results;
}

describe('M3 verified DAMM v2 state and integer semantics', () => {
  it('matches the official SDK on identical synthetic original and shocked states', () => {
    const vectors = sdkComparison(synthetic(), rawPool(), 100n);
    expect(vectors).toHaveLength(16);
    expect(dammOutput(1000n, 1000n, 1000n, 103n, 10_000_000n)).toEqual({ gross: 93n, fee: 1n, net: 92n });
  });

  it('matches the SDK after a nonzero linear fee schedule reaches its terminal rate', () => {
    const scheduled = Buffer.from(bytes);
    scheduled.writeUInt16LE(2, 22);
    scheduled.writeBigUInt64LE(5n, 24);
    scheduled.writeBigUInt64LE(1_000_000n, 32);
    const account = rawPool(scheduled);
    const snapshot = fixture();
    snapshot.values[0] = account;
    const model = verifyDammSnapshot(pool, inputMint, identities, snapshot);
    expect(model.fee).toBe('8000000');
    expect(sdkComparison(model, account, 100n)).toHaveLength(16);
    for (const feeMode of [1, 2, 3, 4]) {
      expect(() => terminalFee({ ...decodeDammPool(account), feeMode }, 100n)).toThrow('UNSUPPORTED_FEE_SCHEDULER');
    }
  });

  it('rejects the wrong owner, discriminator, length, layout, fee mode and disabled status', () => {
    expect(() => decodeDammPool(rawPool(bytes, TOKEN_PROGRAM))).toThrow('UNSUPPORTED_POOL_LAYOUT');
    expect(() => decodeDammPool(rawPool(bytes.subarray(0, -1)))).toThrow('UNSUPPORTED_POOL_LAYOUT');
    for (const [offset, value] of [[0, 0], [696, 0], [484, 1], [481, 1], [56, 1]]) {
      const changed = Buffer.from(bytes); changed[offset] = value;
      expect(() => decodeDammPool(rawPool(changed))).toThrow();
    }
  });

  it('rejects nonterminal fees, incorrect vault authorities and mismatched final batches', () => {
    const decoded = decodeDammPool(rawPool());
    expect(() => terminalFee(decoded, 49n)).toThrow('POOL_NOT_ACTIVE');
    expect(() => terminalFee({ ...decoded, periods: 2, interval: 5n }, 60n)).toThrow('FEE_SCHEDULER_ACTIVE');
    expect(terminalFee({ ...decoded, periods: 2, interval: 5n, reduction: 100n }, 61n)).toBe(9_999_800n);
    expect(() => verifyDammSnapshot(pool, outputMint, identities, fixture())).toThrow('UNSUPPORTED_DIRECTION');
    expect(() => verifyDammSnapshot(pool, inputMint, [inputMint, outputMint, vaultB, vaultA], fixture())).toThrow('POOL_REFERENCES_CHANGED');
    const snap = fixture();
    snap.values[3] = vault(inputMint, vaultA);
    expect(() => verifyDammSnapshot(pool, inputMint, identities, snap)).toThrow('UNVERIFIED_VAULT');
  });

  it('rejects transfer-altering mints, inconsistent price and reserve bounds', () => {
    const snap = fixture();
    const edited = Buffer.from(bytes); edited[482] = 1;
    snap.values[0] = rawPool(edited);
    snap.values[1] = parsed('mint', { isInitialized: true, decimals: 6, supply: '9500000',
      extensions: [{ extension: 'transferFeeConfig' }] }, TOKEN_2022_PROGRAM);
    expect(() => verifyDammSnapshot(pool, inputMint, identities, snap)).toThrow('UNSUPPORTED_MINT');
    const wrongPrice = Buffer.from(bytes); wrongPrice.writeBigUInt64LE(2n, 464);
    expect(() => verifyDammSnapshot(pool, inputMint, identities, fixture([rawPool(wrongPrice), ...fixture().values.slice(1)])))
      .toThrow('INCONSISTENT_POOL_PRICE');
    expect(dammOutput(1n, 1000n, 1n, 1000n, 0n)).toBeNull();
  });

  it('uses current verified token reserves for an exact historical quantity and refuses clamping', () => {
    const model = synthetic();
    expect(historicalScenario(outputMint, '0.25', model)).toEqual({ basisPoints: 2500, atomic: '250000', currentReserve: '1000000' });
    expect(historicalScenario(outputMint, '0.500001', model)).toBeNull();
    expect(historicalScenario(outputMint, '0.005000001', model)).toBeNull();
    expect(historicalScenario(pool, '0.25', model)).toBeNull();
    const curve = modelCurve(model, 100_000n)!;
    expect(scenarioDisplay(curve, 0, 6)).toMatchObject({ decrease: '0' });
    expect(scenarioDisplay([1_500_000n, 1_000_000n], 1, 6, '0.025')?.indicativeUsd).toEqual(['0.0375', '0.025']);
    expect(scenarioDisplay(curve, 0, 6, '0')?.indicativeUsd).toBeNull();
    expect(curve[5000]).toBeLessThan(curve[0]);
  });
});

if (process.env.EXITDEPTH_LIVE_DAMM === '1') {
  it('matches the pinned SDK against the production decoder on two live coherent batches', async () => {
    process.loadEnvFile('.env.local');
    const pools = ['BYTDqF6kjSMsCCpq2WyQwKQW1fvGyWaddDZqap3LWUy7', 'DCyrA6dumbKmSZk77cWv1wfZfjtBDYQjLjoHwvBxK3U1'];
    let calls = 0;
    async function rpc(keys: string[], encoding: string) {
      calls++;
      const response = await fetch(process.env.SOLANA_RPC_URL!, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: calls, method: 'getMultipleAccounts', params: [keys, { commitment: 'confirmed', encoding }] }),
        redirect: 'error', signal: AbortSignal.timeout(5000) });
      expect(response.status).toBe(200);
      const body = parseRpcJson(await response.text()) as { id: number; error?: unknown; result: { context: { slot: number }; value: unknown[] } };
      expect(body.error).toBeUndefined();
      expect(body.id).toBe(calls);
      return body.result;
    }
    const discovery = await rpc(pools, 'base64');
    for (const [i, key] of pools.entries()) {
      const p = decodeDammPool(discovery.value[i]);
      const final = await rpc([key, ...p.identities, 'SysvarC1ock11111111111111111111111111111111'], 'jsonParsed');
      const model = verifyDammSnapshot(key, p.identities[0], p.identities, {
        values: final.value, slot: String(final.context.slot), retrievedAt: new Date().toISOString(),
      });
      const clockAccount = final.value[5] as { data: [string, string] | { parsed: { info: { unixTimestamp: number } } } };
      const point = p.activationType === 0 ? BigInt(model.slot) : Array.isArray(clockAccount.data)
        ? Buffer.from(clockAccount.data[0], 'base64').readBigInt64LE(32) : BigInt(clockAccount.data.parsed.info.unixTimestamp);
      const vectors = sdkComparison(model, final.value[0] as { data: [string, string] }, point);
      expect(modelCurve(model, BigInt(model.suggestedInput))).toHaveLength(5001);
      const outsideKnownVault = BigInt(model.supply) - BigInt(model.physicalInput);
      const scenarios = [100n, 500n, 1000n].flatMap(share => {
        const input = BigInt(model.inputReserve) * share / 10_000n;
        const curve = input <= outsideKnownVault ? modelCurve(model, input) : null;
        return curve ? [{ input: String(input), trackedShareBps: String(share),
          outputs: [0, 1000, 2500, 5000].map(shock => String(curve[shock])) }] : [];
      });
      console.info(JSON.stringify({ pool: key, slot: model.slot, mint: model.inputMint, output: model.outputMint,
        modelsCompared: vectors.length, fee: model.fee, vector: vectors.find(v => v.input === model.suggestedInput && v.bps === 2500),
        reserves: [model.inputReserve, model.outputReserve], supply: model.supply,
        outsideKnownVault: String(outsideKnownVault), inputDecimals: model.inputDecimals, retrievedAt: model.retrievedAt, scenarios, rpcCalls: calls }));
    }
  }, 16_000);
}
