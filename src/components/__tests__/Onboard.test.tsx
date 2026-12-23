import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  submit: vi.fn(async () => 'txnew'),
  createRegistrationExecutor: vi.fn(),
  findRegistrationUtxo: vi.fn(async () => {}),
  pollRegistrationUtxo: vi.fn(async () => {}),
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/dustTransactionsUtils', () => ({
  DustTransactionsUtils: { createRegistrationExecutor: mocks.createRegistrationExecutor },
}));
vi.mock('@/contexts/RuntimeConfigContext', () => ({ useRuntimeConfig: () => ({ isLoading: false }) }));
vi.mock('@/contexts/TransactionContext', () => ({
  useTransaction: () => ({
    executeTransaction: async (_id: string, executor: (p: object) => Promise<string>) => {
      await executor({});
      return 'success';
    },
    resetTransaction: vi.fn(),
    setError: vi.fn(),
  }),
}));
vi.mock('@/contexts/WalletContext', () => ({
  useWalletContext: () => ({
    cardano: { isConnected: true, lucid: {}, address: 'addr1' },
    midnight: { isConnected: true, coinPublicKey: 'dustB' },
    getAvailableCardanoWallets: () => [],
    getAvailableMidnightWallets: () => [],
    refetchGenerationStatus: vi.fn(),
    findRegistrationUtxo: mocks.findRegistrationUtxo,
    pollRegistrationUtxo: mocks.pollRegistrationUtxo,
  }),
}));
vi.mock('../onboard/ConnectCardanoCard', () => ({ default: () => null }));
vi.mock('../onboard/ConnectMidnightCard', () => ({ default: () => null }));
vi.mock('../wallet-connect/WalletsModal', () => ({ default: () => null }));
vi.mock('../onboard/MatchAddressesCard', () => ({
  default: ({ onMatch }: { onMatch: () => void }) => <button onClick={onMatch}>pair</button>,
}));
vi.mock('../ui/ToastContainer', () => ({
  default: ({ toasts }: { toasts: { id: string; message: string }[] }) => toasts.map((t) => <p key={t.id}>{t.message}</p>),
}));

import Onboard from '../Onboard';

const respond = (body: unknown, status = 200) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

describe('Onboard registration guard', () => {
  beforeEach(() => mocks.createRegistrationExecutor.mockReturnValue(mocks.submit));
  afterEach(() => vi.unstubAllGlobals());

  it('does not register again when the stake key is registered to another DUST address', async () => {
    respond({ data: [{ txHash: 'tx1', outputIndex: 0, validatorAddress: 'v', dustPKH: 'dustA', inlineDatum: '', amount: [] }] });
    render(<Onboard />);
    fireEvent.click(screen.getByText('pair'));

    await screen.findByText(/already registered. Use CHANGE ADDRESS/);
    expect(mocks.findRegistrationUtxo).toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it.each([
    ['the service is starting up', { error: 'initializing' }, 503],
    ['the response is malformed', {}, 200],
  ])('does not register when %s', async (_name, body, status) => {
    respond(body, status);
    render(<Onboard />);
    fireEvent.click(screen.getByText('pair'));

    await screen.findByText(/Nothing was submitted/);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('registers when there is no registration, then polls for that transaction', async () => {
    respond({ data: [] });
    render(<Onboard />);
    fireEvent.click(screen.getByText('pair'));

    await waitFor(() => expect(mocks.pollRegistrationUtxo).toHaveBeenCalledWith('txnew'));
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });
});
