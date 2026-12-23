'use client';

import InfoIcon from '@/assets/icons/info.svg';
import { SupportedMidnightWallet, SupportedWallet, useWalletContext } from '@/contexts/WalletContext';
import { Accordion, AccordionItem } from '@heroui/accordion';
import { Tooltip } from '@heroui/tooltip';
import Image from 'next/image';
import { useState } from 'react';
import { DustTransactionsUtils } from '@/lib/dustTransactionsUtils';
import { logger } from '@/lib/logger';
import { fetchRegistrations, registrationRef } from '@/lib/registrations-client';
import { useRuntimeConfig } from '@/contexts/RuntimeConfigContext';
import { useTransaction } from '@/contexts/TransactionContext';
import { useToast } from '@/hooks/useToast';
import { LucidEvolution } from '@lucid-evolution/lucid';
import CardanoWalletCard from './dashboard/CardanoWalletCard';
import GenerationRateCard from './dashboard/GenerationRateCard';
import IndexerSyncBanner from './dashboard/IndexerSyncBanner';
import ReplicateRegistrationBanner from './dashboard/ReplicateRegistrationBanner';
import MidnightWalletCard from './dashboard/MidnightWalletCard';
import RegistrationUtxoCard from './dashboard/RegistrationUtxoCard';
import LoadingBackdrop from './ui/LoadingBackdrop';
import ToastContainer from './ui/ToastContainer';
import WalletsModal from './wallet-connect/WalletsModal';

export default function Dashboard() {
  const {
    cardano,
    midnight,
    isAutoReconnecting,
    connectCardanoWallet,
    connectMidnightWallet,
    getAvailableCardanoWallets,
    getAvailableMidnightWallets,
    isLoadingRegistrationUtxo,
    registrationUtxo,
    registrations,
    findRegistrationUtxo,
    markRegistrationsSpent,
    generationStatus,
    refetchGenerationStatus,
  } = useWalletContext();

  const { currentNetwork } = useRuntimeConfig();
  const transaction = useTransaction();
  const { toasts, showToast, removeToast } = useToast();

  // The registration the user chose to keep. Lives here so it survives children re-mounting.
  const [chosenRef, setChosenRef] = useState<string | null>(null);
  const [isRemovingDuplicates, setIsRemovingDuplicates] = useState(false);

  const connectedDustPKH = midnight.isConnected ? midnight.coinPublicKey : null;
  const hasDuplicates = registrations.length > 1;

  // Preselect only when it's unambiguous; otherwise the user has to choose which address keeps earning
  const connectedMatches = registrations.filter((r) => r.dustPKH === connectedDustPKH);
  const defaultRef = connectedMatches.length === 1 ? registrationRef(connectedMatches[0].utxo) : null;
  const isChosenLive = registrations.some((r) => registrationRef(r.utxo) === chosenRef);
  const selectedRef = isChosenLive ? chosenRef : defaultRef;

  const handleRemoveDuplicates = async () => {
    if (!cardano.lucid || !cardano.address || !selectedRef) return;
    if (isRemovingDuplicates || transaction.isAnyTransactionRunning()) return;

    const others = registrations.map((r) => r.utxo).filter((u) => registrationRef(u) !== selectedRef);
    const lucid = cardano.lucid as LucidEvolution;

    setIsRemovingDuplicates(true);
    try {
      // Removing the others is only safe while the one to keep is still live
      const live = await fetchRegistrations(cardano.address);
      if (!live.some((r) => registrationRef(r.utxo) === selectedRef)) {
        await findRegistrationUtxo();
        throw new Error('Your registrations have changed. Review the list and try again.');
      }

      await transaction.executeTransaction(
        'remove-duplicates',
        DustTransactionsUtils.createUnregistrationExecutor(lucid, others),
        {},
        lucid
      );
      markRegistrationsSpent(others);
      refetchGenerationStatus();
      showToast({
        message: 'Duplicates removed. DUST generation restarts once Midnight picks up the change, in about 12 hours.',
        type: 'success',
        duration: 10000,
      });
    } catch (error) {
      logger.error('❌ Failed to remove duplicate registrations:', error);
      showToast({
        message: error instanceof Error ? error.message : 'Failed to remove duplicate registrations',
        type: 'error',
        duration: 10000,
      });
    } finally {
      transaction.resetTransaction();
      setIsRemovingDuplicates(false);
    }
  };

  // Show banner when registered on-chain (Blockfrost) but indexer hasn't synced yet
  // With duplicates, waiting won't help: the duplicates banner says what to do instead
  const showIndexerSyncBanner = !!(registrationUtxo && !hasDuplicates && generationStatus?.registered === false);
  const isIndexerSyncing = !!(registrationUtxo && generationStatus?.registered === false);

  // Disable lifecycle chart when indexer is syncing OR when DUST balance is 0
  const dustBalance = generationStatus?.currentCapacity ? parseFloat(generationStatus.currentCapacity) : 0;
  const shouldDisableLifecycleChart = isIndexerSyncing || dustBalance === 0;

  const [isCardanoModalOpen, setIsCardanoModalOpen] = useState(false);
  const [isMidnightModalOpen, setIsMidnightModalOpen] = useState(false);

  // useEffect(() => {
  //     if (!isAutoReconnecting && !cardano.isConnected) {
  //         router.push('/');
  //     }
  // }, [cardano.isConnected, isAutoReconnecting, router]);

  // Show loading backdrop while auto-reconnecting
  if (isAutoReconnecting) {
    return (
      <div className="max-w-6xl mx-auto p-6">
        <LoadingBackdrop
          isVisible={true}
          title="Connecting to saved wallets..."
          subtitle="Please wait while we restore your wallet connections"
        />
      </div>
    );
  }

  // Only on the first load: background refreshes must not unmount open modals or selections
  if (isLoadingRegistrationUtxo && !registrationUtxo) {
    return (
      <div className="max-w-6xl mx-auto p-6">
        <LoadingBackdrop
          isVisible={true}
          title="Loading registration UTXO..."
          subtitle="Please wait while we load your registration UTXO"
        />
      </div>
    );
  }

  // Don't render dashboard if Cardano wallet is not connected (after auto-reconnect is complete)
  if (!cardano.isConnected) {
    return null; // This should trigger redirect via useEffect
  }

  // Wallet display names and icons

  const handleCardanoWalletSelect = async (wallet: SupportedWallet | SupportedMidnightWallet) => {
    await connectCardanoWallet(wallet as SupportedWallet);
    setIsCardanoModalOpen(false);
  };

  const handleMidnightWalletSelect = async (wallet: SupportedWallet | SupportedMidnightWallet) => {
    await connectMidnightWallet(wallet as SupportedMidnightWallet);
    setIsMidnightModalOpen(false);
  };

  return (
    <div className="max-w-6xl mx-auto p-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
        <div>
          <h1 className="text-3xl font-bold mb-2">Generating DUST</h1>
          <p className="text-gray-500">Manage your Cardano and Midnight wallet connections</p>
        </div>
      </div>

      {/* Indexer Sync Banner - shows when on-chain registration exists but indexer hasn't synced */}
      <IndexerSyncBanner isVisible={!!showIndexerSyncBanner} />

      {/* Shows when multiple registration UTXOs exist for the same stake key */}
      <ReplicateRegistrationBanner
        registrations={registrations}
        connectedDustPKH={connectedDustPKH}
        networkId={currentNetwork.toLowerCase()}
        selectedRef={selectedRef}
        onSelect={setChosenRef}
        onRemoveOthers={handleRemoveDuplicates}
        isRemoving={isRemovingDuplicates}
        isDisabled={transaction.isAnyTransactionRunning()}
      />
      <ToastContainer toasts={toasts} onRemove={removeToast} />

      <div className="flex flex-col lg:flex-row gap-4 lg:gap-6">
        <CardanoWalletCard />
        <GenerationRateCard />
        <MidnightWalletCard />
      </div>

      {/* Accordion for Registration UTXO and DUST Lifecycle Chart */}
      <div className="mt-6">
        <Accordion variant="splitted" selectionMode="multiple" className="gap-6">
          <AccordionItem
            key="utxo"
            aria-label="Registration UTXO Details"
            title={
              <div className="flex flex-row gap-2 items-center">
                <span className="text-[18px] font-normal">Registration UTXO Details</span>
                <Tooltip
                  content="On-chain proof of your Cardano-Midnight address registration"
                  placement="top"
                  classNames={{
                    content: 'bg-gray-800 text-white text-sm px-2 py-1',
                  }}
                >
                  <Image src={InfoIcon} alt="info" width={24} height={24} className="cursor-pointer" />
                </Tooltip>
              </div>
            }
            classNames={{
              base: 'bg-[#70707035]',
              title: 'text-white',
              trigger: 'py-4 px-6',
              content: 'pb-6 px-6',
            }}
          >
            <RegistrationUtxoCard />
          </AccordionItem>
        </Accordion>
      </div>

      {/* Wallet Selection Modals */}
      <WalletsModal
        isOpen={isCardanoModalOpen}
        onOpenChange={setIsCardanoModalOpen}
        wallets={getAvailableCardanoWallets()}
        handleWalletSelect={handleCardanoWalletSelect}
      />

      <WalletsModal
        isOpen={isMidnightModalOpen}
        onOpenChange={setIsMidnightModalOpen}
        wallets={getAvailableMidnightWallets()}
        handleWalletSelect={handleMidnightWalletSelect}
      />
    </div>
  );
}
