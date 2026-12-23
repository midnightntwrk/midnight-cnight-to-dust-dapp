import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const registration = (txHash: string, dustPKH: string) => ({
  utxo: { txHash, outputIndex: 0, address: 'v', assets: {} },
  dustPKH,
});
const A = registration('tx1', 'dustA');
const B = registration('tx2', 'dustB');
const C = registration('tx3', 'dustC');

const mocks = vi.hoisted(() => ({
  wallet: {} as Record<string, unknown>,
  live: [] as unknown[],
  executeTransaction: vi.fn(),
  createUnregistrationExecutor: vi.fn(),
  markRegistrationsSpent: vi.fn(),
  findRegistrationUtxo: vi.fn(async () => {}),
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/registrations-client', async (original) => ({
  ...(await original<typeof import('@/lib/registrations-client')>()),
  fetchRegistrations: async () => mocks.live,
}));
vi.mock('@/lib/dustTransactionsUtils', () => ({
  DustTransactionsUtils: { createUnregistrationExecutor: mocks.createUnregistrationExecutor },
}));
vi.mock('@/lib/utils', () => ({ getDustAddressFromBytes: (hex: string) => hex }));
vi.mock('@/contexts/RuntimeConfigContext', () => ({ useRuntimeConfig: () => ({ currentNetwork: 'Preview' }) }));
vi.mock('@/contexts/TransactionContext', () => ({
  useTransaction: () => ({
    executeTransaction: mocks.executeTransaction,
    isAnyTransactionRunning: () => false,
    resetTransaction: vi.fn(),
  }),
}));
vi.mock('@/contexts/WalletContext', () => ({ useWalletContext: () => mocks.wallet }));
vi.mock('../dashboard/CardanoWalletCard', () => ({ default: () => null }));
vi.mock('../dashboard/GenerationRateCard', () => ({ default: () => null }));
vi.mock('../dashboard/MidnightWalletCard', () => ({ default: () => null }));
vi.mock('../dashboard/RegistrationUtxoCard', () => ({ default: () => null }));
vi.mock('../dashboard/IndexerSyncBanner', () => ({
  default: ({ isVisible }: { isVisible: boolean }) => (isVisible ? <p>syncing</p> : null),
}));
vi.mock('../wallet-connect/WalletsModal', () => ({ default: () => null }));
vi.mock('../ui/ToastContainer', () => ({
  default: ({ toasts }: { toasts: { id: string; message: string }[] }) => toasts.map((t) => <p key={t.id}>{t.message}</p>),
}));

import Dashboard from '../Dashboard';

const removeButton = () => screen.getByRole('button', { name: /Keep selected/ }) as HTMLButtonElement;

describe('Dashboard duplicate removal', () => {
  beforeEach(() => {
    mocks.live = [A, B, C];
    mocks.executeTransaction.mockResolvedValue('success');
    mocks.wallet = {
      cardano: { isConnected: true, lucid: {}, address: 'addr1' },
      midnight: { isConnected: true, coinPublicKey: 'dustB' },
      registrationUtxo: B.utxo,
      registrations: [A, B, C],
      generationStatus: { registered: false },
      refetchGenerationStatus: vi.fn(),
      findRegistrationUtxo: mocks.findRegistrationUtxo,
      markRegistrationsSpent: mocks.markRegistrationsSpent,
      getAvailableCardanoWallets: () => [],
      getAvailableMidnightWallets: () => [],
    };
  });

  it('keeps the connected address by default and removes only the others', async () => {
    render(<Dashboard />);
    expect(screen.queryByText('syncing')).toBeNull();
    fireEvent.click(removeButton());

    await waitFor(() => expect(mocks.markRegistrationsSpent).toHaveBeenCalledWith([A.utxo, C.utxo]));
    expect(mocks.createUnregistrationExecutor).toHaveBeenCalledWith({}, [A.utxo, C.utxo]);
  });

  it('keeps the address the user picks', async () => {
    render(<Dashboard />);
    fireEvent.click(screen.getAllByRole('radio')[2]);
    fireEvent.click(removeButton());

    await waitFor(() => expect(mocks.createUnregistrationExecutor).toHaveBeenCalledWith({}, [A.utxo, B.utxo]));
  });

  it.each([
    ['no address matches', 'dustX', true],
    ['the address comes from the chain, not a connected wallet', 'dustB', false],
  ])('makes the user choose when %s', (_name, coinPublicKey, isConnected) => {
    mocks.wallet.midnight = { isConnected, coinPublicKey };
    render(<Dashboard />);
    expect(removeButton().disabled).toBe(true);
  });

  it('removes nothing if the registration to keep is already gone', async () => {
    mocks.live = [A, C];
    render(<Dashboard />);
    fireEvent.click(removeButton());

    await screen.findByText(/registrations have changed/);
    expect(mocks.executeTransaction).not.toHaveBeenCalled();
  });

  it('shows the error and keeps the list when the transaction fails', async () => {
    mocks.executeTransaction.mockRejectedValue(new Error('User declined'));
    render(<Dashboard />);
    fireEvent.click(removeButton());

    await screen.findByText('User declined');
    expect(mocks.markRegistrationsSpent).not.toHaveBeenCalled();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  });
});
