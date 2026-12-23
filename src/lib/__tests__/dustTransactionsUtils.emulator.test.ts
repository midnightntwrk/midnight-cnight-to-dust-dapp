// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Emulator, generateSeedPhrase, Lucid, LucidEvolution, UTxO, walletFromSeed } from '@lucid-evolution/lucid';

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const runtime = vi.hoisted(() => ({ network: 'Preview' as 'Preview' | 'Mainnet' }));
vi.mock('@/config/runtime-config', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/config/runtime-config')>();
  return { ...original, getRuntimeConfig: () => ({ ...original.getServerRuntimeConfig(), CARDANO_NET: runtime.network }) };
});

const DUST_A = 'aa'.repeat(32);
const DUST_B = 'bb'.repeat(32);
const DUST_C = 'cc'.repeat(32);

// Runs the validator scripts bundled with the dApp for each network
describe.each(['Preview', 'Mainnet'] as const)('unregistration against the %s validator', (network) => {
  let emulator: Emulator;
  let lucid: LucidEvolution;
  let utils: typeof import('../dustTransactionsUtils').DustTransactionsUtils;
  let contract: { validatorAddress: string; assetName: string };
  let cnightUnit: string;

  beforeEach(async () => {
    runtime.network = network;
    vi.resetModules(); // contractUtils derives addresses from the network at import time
    utils = (await import('../dustTransactionsUtils')).DustTransactionsUtils;
    contract = (await import('../contractUtils')).dustGeneratorDetails;
    const { getServerRuntimeConfig } = await import('@/config/runtime-config');
    const config = getServerRuntimeConfig();
    cnightUnit =
      network === 'Mainnet'
        ? config.MAINNET_CNIGHT_CURRENCY_POLICY_ID + config.MAINNET_CNIGHT_CURRENCY_ENCODEDNAME
        : config.PREVIEW_CNIGHT_CURRENCY_POLICY_ID + config.PREVIEW_CNIGHT_CURRENCY_ENCODEDNAME;

    const seedPhrase = generateSeedPhrase();
    const { address, paymentKey } = walletFromSeed(seedPhrase, { network });
    const account = { seedPhrase, address, privateKey: paymentKey };
    emulator = new Emulator([
      { ...account, assets: { lovelace: 100_000_000n } },
      { ...account, assets: { lovelace: 20_000_000n, [cnightUnit]: 1_000n } },
    ]);
    lucid = await Lucid(emulator, network);
    lucid.selectWallet.fromSeed(seedPhrase);
  });

  const registrations = () => emulator.getUtxosWithUnit(contract.validatorAddress, contract.assetName);

  const register = async (dustPKH: string) => {
    await utils.createRegistrationExecutor(lucid, dustPKH)({});
    emulator.awaitBlock(1);
  };

  const unregister = async (utxos: UTxO[]) => {
    const tx = await utils.buildUnregistrationTransaction(lucid, utxos);
    const signed = await tx.sign.withWallet().complete();
    await signed.submit();
    emulator.awaitBlock(1);
  };

  it('removes every duplicate but the one kept, in one transaction, and rotates cNIGHT', async () => {
    for (const dust of [DUST_A, DUST_B, DUST_C]) await register(dust);
    const all = await registrations();
    expect(all).toHaveLength(3);

    const keep = all.find((u) => u.datum?.includes(DUST_B))!;
    const cnightRefs = async () =>
      (await lucid.wallet().getUtxos()).filter((u) => u.assets[cnightUnit]).map((u) => u.txHash);
    const before = await cnightRefs();

    await unregister(all.filter((u) => u !== keep));

    const left = await registrations();
    expect(left.map((u) => `${u.txHash}#${u.outputIndex}`)).toEqual([`${keep.txHash}#${keep.outputIndex}`]);
    // The other two auth tokens were burned, not returned to the wallet
    expect((await lucid.wallet().getUtxos()).some((u) => u.assets[contract.assetName])).toBe(false);

    const after = await cnightRefs();
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((h) => before.includes(h))).toBe(false);
    const total = (await lucid.wallet().getUtxos()).reduce((sum, u) => sum + (u.assets[cnightUnit] ?? 0n), 0n);
    expect(total).toBe(1_000n);
  });

  it('removes every registration', async () => {
    await register(DUST_A);
    await register(DUST_B);
    await unregister(await registrations());
    expect(await registrations()).toHaveLength(0);
  });

  it('removes a registration when the wallet no longer holds cNIGHT', async () => {
    await register(DUST_A);
    const other = walletFromSeed(generateSeedPhrase(), { network }).address;
    const send = await lucid.newTx().pay.ToAddress(other, { [cnightUnit]: 1_000n }).complete();
    await (await send.sign.withWallet().complete()).submit();
    emulator.awaitBlock(1);

    await unregister(await registrations());
    expect(await registrations()).toHaveLength(0);
  });

  it('refuses an empty list', async () => {
    await expect(utils.buildUnregistrationTransaction(lucid, [])).rejects.toThrow('No registration UTXO');
  });
});
