'use client';
import { logger } from '@/lib/logger';
import { useRouter } from 'next/navigation';
import { useTransaction } from '@/contexts/TransactionContext';
import { useRuntimeConfig } from '@/contexts/RuntimeConfigContext';
import { SupportedMidnightWallet, SupportedWallet, useWalletContext } from '@/contexts/WalletContext';
import { DustTransactionsUtils } from '@/lib/dustTransactionsUtils';
import { fetchRegistrations } from '@/lib/registrations-client';
import type { LucidEvolution } from '@lucid-evolution/lucid';
import { useState } from 'react';
import ConnectCardanoCard from './onboard/ConnectCardanoCard';
import ConnectMidnightCard from './onboard/ConnectMidnightCard';
import MatchAddressesCard from './onboard/MatchAddressesCard';
import WalletsModal from './wallet-connect/WalletsModal';
import ToastContainer from './ui/ToastContainer';
import { useToast } from '@/hooks/useToast';

export default function Onboard() {
  const router = useRouter();
  const { isLoading: isConfigLoading } = useRuntimeConfig();
  const {
    cardano,
    midnight,
    connectCardanoWallet,
    connectMidnightWallet,
    disconnectCardanoWallet,
    disconnectMidnightWallet,
    getAvailableCardanoWallets,
    getAvailableMidnightWallets,
    setManualMidnightAddress,
    refetchGenerationStatus,
    findRegistrationUtxo,
    pollRegistrationUtxo,
  } = useWalletContext();

  const [isCardanoModalOpen, setIsCardanoModalOpen] = useState(false);
  const [isMidnightModalOpen, setIsMidnightModalOpen] = useState(false);

  // True while checking for an existing registration, to block a second click
  const [isCheckingExisting, setIsCheckingExisting] = useState(false);

  // Transaction management
  const transaction = useTransaction();

  // Toast notifications
  const { toasts, showToast, removeToast } = useToast();

  const handleCardanoWalletSelect = async (wallet: SupportedWallet | SupportedMidnightWallet) => {
    await connectCardanoWallet(wallet as SupportedWallet);
    setIsCardanoModalOpen(false);
  };

  const handleMidnightWalletSelect = async (wallet: SupportedWallet | SupportedMidnightWallet) => {
    await connectMidnightWallet(wallet as SupportedMidnightWallet);
    setIsMidnightModalOpen(false);
  };

  const handleManualMidnightAddress = (address: string) => {
    setManualMidnightAddress(address);
  };

  const handleMatchAddresses = async () => {
    if (!cardano.lucid || !cardano.address) {
      logger.error('❌ Cardano wallet not connected');
      return;
    }

    // Get DUST PKH from midnight wallet
    const dustPKHValue = midnight.coinPublicKey;
    if (!dustPKHValue) {
      logger.error('❌ Midnight wallet coinPublicKey not available');
      transaction.setError('Midnight wallet coinPublicKey not available. Please reconnect your Midnight wallet.');
      return;
    }

    // A second registration for the same stake key pauses DUST generation, whatever address it
    // points to. Only register when we know there is none.
    setIsCheckingExisting(true);
    try {
      const existing = await fetchRegistrations(cardano.address);
      if (existing.length > 0) {
        showToast({
          message: 'This Cardano wallet is already registered. Use CHANGE ADDRESS on the dashboard to switch DUST address.',
          type: 'info',
          duration: 8000,
        });
        // Loading the registration triggers the redirect to the dashboard
        await findRegistrationUtxo();
        return;
      }
    } catch (error) {
      logger.error('❌ Could not check for existing registrations:', error);
      showToast({
        message: "We couldn't check whether this wallet is already registered. Nothing was submitted. Try again in a minute.",
        type: 'error',
        duration: 8000,
      });
      return;
    } finally {
      setIsCheckingExisting(false);
    }

    try {
      logger.log('Starting DUST registration...');

      // Create the registration executor and execute it
      const buildSignSubmit = DustTransactionsUtils.createRegistrationExecutor(cardano.lucid as LucidEvolution, dustPKHValue);
      let txHash: string | undefined;
      const registrationExecutor: typeof buildSignSubmit = async (...args) => (txHash = await buildSignSubmit(...args));

      const transactionState = await transaction.executeTransaction('register', registrationExecutor, {}, cardano.lucid as LucidEvolution);

      // Only proceed if transaction actually succeeded
      if (transactionState === 'success') {
        transaction.resetTransaction();
        refetchGenerationStatus();
        // Redirect to dashboard immediately - user sees "Loading registration UTXO..." while we poll.
        // On mainnet, Blockfrost address index can lag; txs/{hash}/utxos is faster when txHash is known.
        router.push('/dashboard');
        pollRegistrationUtxo(txHash);
      } else {
        logger.error('transactionState:', transactionState);
        throw new Error('transactionState:' + transactionState);
      }
    } catch (error) {
      logger.error('❌ DUST registration failed:', error);
      showToast({
        message: error instanceof Error ? error.message : 'Registration failed',
        type: 'error',
        duration: 5000,
      });
    }
  };

  return (
    <div className="w-full max-w-4xl lg:max-w-6xl mx-auto p-6">
      {/* Step 2: Midnight Wallet Connection - Hide when both wallets connected */}
      {cardano.isConnected && !(cardano.isConnected && midnight.isConnected) && (
        <ConnectMidnightCard
          isConnected={midnight.isConnected}
          onConnect={() => setIsMidnightModalOpen(true)}
          onDisconnect={() => {
            disconnectMidnightWallet();
          }}
          isLoading={midnight.isLoading}
          error={midnight.error}
          walletName={midnight.walletName || ''}
          balance={midnight.balance || ''}
          address={midnight.address || ''}
          onManualAddressSubmit={handleManualMidnightAddress}
        />
      )}

      {/* Step 1: Cardano Wallet Connection - Hide when both wallets connected */}
      {!(cardano.isConnected && midnight.isConnected) && (
        <ConnectCardanoCard
          isConnected={cardano.isConnected}
          onConnect={() => setIsCardanoModalOpen(true)}
          onDisconnect={() => {
            disconnectCardanoWallet();
            // setCurrentStep(1);
          }}
          isLoading={cardano.isLoading || isConfigLoading}
          isConnectDisabled={isConfigLoading}
          error={cardano.error}
          walletName={cardano.walletName || ''}
          balanceNight={cardano.balanceNight || ''}
          address={cardano.address || ''}
        />
      )}

      {/* Step 3: Address Matching - Only show when both wallets connected */}
      {cardano.isConnected && midnight.isConnected && (
        <div className="space-y-4">
          <MatchAddressesCard
            cardanoWalletName={cardano.walletName || ''}
            cardanoBalanceNight={cardano.balanceNight || ''}
            cardanoBalanceADA={cardano.balanceADA || '0'}
            cardanoAddress={cardano.address || ''}
            onDisconnectCardano={() => {
              disconnectCardanoWallet();
              transaction.resetTransaction();
            }}
            midnightWalletName={midnight.walletName || ''}
            midnightAddress={midnight.address || ''}
            onDisconnectMidnight={() => {
              disconnectMidnightWallet();
              transaction.resetTransaction();
            }}
            onMatch={handleMatchAddresses}
            isChecking={isCheckingExisting}
          />
        </div>
      )}

      {/* Cardano Wallet Selection Modal */}
      <WalletsModal isOpen={isCardanoModalOpen} onOpenChange={setIsCardanoModalOpen} wallets={getAvailableCardanoWallets()} handleWalletSelect={handleCardanoWalletSelect} />

      {/* Midnight Wallet Selection Modal */}
      <WalletsModal isOpen={isMidnightModalOpen} onOpenChange={setIsMidnightModalOpen} wallets={getAvailableMidnightWallets()} handleWalletSelect={handleMidnightWalletSelect} />

      {/* Toast Notifications */}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </div>
  );
}
