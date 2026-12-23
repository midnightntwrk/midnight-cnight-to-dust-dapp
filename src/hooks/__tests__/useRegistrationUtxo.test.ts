import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/contractUtils', () => ({
  dustGeneratorDetails: { validatorAddress: 'addr_validator', assetName: 'authtoken' },
  parseDustMappingDatum: (datum: string) => {
    const [stakeKeyHash, dustPKH] = datum.split('|');
    return { stakeKeyHash, dustPKH };
  },
}));
vi.mock('@lucid-evolution/lucid', () => ({
  getAddressDetails: () => ({ stakeCredential: { hash: 'stake1' } }),
}));

import { useRegistrationUtxo } from '../useRegistrationUtxo';

const cached = (txHash: string, dustPKH: string) => ({
  txHash,
  outputIndex: 0,
  validatorAddress: 'addr_validator',
  stakeKeyHash: 'stake1',
  dustPKH,
  inlineDatum: `stake1|${dustPKH}`,
  amount: [
    { unit: 'lovelace', quantity: '1586080' },
    { unit: 'authtoken', quantity: '1' },
  ],
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const hashes = (list: { utxo: { txHash: string } }[]) => list.map((r) => r.utxo.txHash);

describe('useRegistrationUtxo', () => {
  let registrations: () => Response;
  let txUtxos: () => Response;

  beforeEach(() => {
    txUtxos = () => json({}, 404);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url.includes('/txs/') ? txUtxos() : registrations()))
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('finds a registration that points to a different DUST address', async () => {
    registrations = () => json({ data: [cached('tx1', 'dustA')] });
    const { result } = renderHook(() => useRegistrationUtxo('addr1', 'dustB'));

    await waitFor(() => expect(result.current.registrationUtxo?.txHash).toBe('tx1'));
    expect(result.current.registrationDustPKH).toBe('dustA');
  });

  it('returns all registrations and prefers the connected address as primary', async () => {
    registrations = () => json({ data: [cached('tx1', 'dustA'), cached('tx2', 'dustB')] });
    const { result } = renderHook(() => useRegistrationUtxo('addr1', 'dustB'));

    await waitFor(() => expect(hashes(result.current.registrations)).toEqual(['tx1', 'tx2']));
    expect(result.current.registrationUtxo?.txHash).toBe('tx2');
  });

  it('keeps the known registration when a later lookup fails', async () => {
    registrations = () => json({ data: [cached('tx1', 'dustA')] });
    const { result } = renderHook(() => useRegistrationUtxo('addr1', 'dustA'));
    await waitFor(() => expect(result.current.registrationUtxo).not.toBeNull());

    registrations = () => json({}, 503);
    await act(() => result.current.refetch());

    expect(result.current.registrationUtxo?.txHash).toBe('tx1');
    expect(result.current.registrationUtxoError).toContain('503');
    expect(result.current.isLoadingRegistrationUtxo).toBe(false);
  });

  it('merges other registrations when polling finds the new transaction first', async () => {
    registrations = () => json({ data: [] });
    const { result } = renderHook(() => useRegistrationUtxo('addr1', 'dustB'));
    await waitFor(() => expect(result.current.isLoadingRegistrationUtxo).toBe(false));

    registrations = () => json({ data: [cached('tx1', 'dustA')] });
    const { amount, inlineDatum } = cached('tx2', 'dustB');
    txUtxos = () =>
      json({
        hash: 'tx2',
        inputs: [],
        outputs: [{ output_index: 0, address: 'addr_validator', amount, inline_datum: inlineDatum }],
      });
    await act(() => result.current.pollUntilFound('tx2'));

    expect(hashes(result.current.registrations)).toEqual(['tx2', 'tx1']);
  });

  it('hides registrations marked as spent, even if the server still lists them', async () => {
    registrations = () => json({ data: [cached('tx1', 'dustA'), cached('tx2', 'dustB')] });
    const { result } = renderHook(() => useRegistrationUtxo('addr1', 'dustB'));
    await waitFor(() => expect(result.current.registrations).toHaveLength(2));

    act(() => result.current.markRegistrationsSpent([result.current.registrations[0].utxo]));
    await act(() => result.current.refetch());

    expect(hashes(result.current.registrations)).toEqual(['tx2']);
  });

  it('clears registrations when the Cardano wallet disconnects', async () => {
    registrations = () => json({ data: [cached('tx1', 'dustA')] });
    const { result, rerender } = renderHook(({ addr }) => useRegistrationUtxo(addr, null), {
      initialProps: { addr: 'addr1' as string | null },
    });
    await waitFor(() => expect(result.current.registrationUtxo).not.toBeNull());

    rerender({ addr: null });
    expect(result.current.registrationUtxo).toBeNull();
    expect(result.current.registrationDustPKH).toBeNull();
  });
});
