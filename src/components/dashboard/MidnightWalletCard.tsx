import { Button } from '@heroui/button';
import { Card } from '@heroui/card';
import { Tooltip } from '@heroui/tooltip';
import { logger } from '@/lib/logger';
import Image from 'next/image';
import React, { useState } from 'react';

import InfoIcon from '@/assets/icons/info.svg';
import CopyIcon from '@/assets/icons/copy.svg';
import CheckIcon from '@/assets/icons/check.svg';
import MidnightBg from '@/assets/midnight.svg';
import DustBalanceIcon from '@/assets/icons/DUST.svg';
import { useWalletContext } from '@/contexts/WalletContext';
import ToastContainer from '../ui/ToastContainer';
import { useToast } from '@/hooks/useToast';
import { useTransaction } from '@/contexts/TransactionContext';
import { LucidEvolution } from '@lucid-evolution/lucid';
import DustTransactionsUtils from '@/lib/dustTransactionsUtils';
import UpdateAddressModal from '../modals/UpdateAddressModal';
import StopGenerationModal from '../modals/StopGenerationModal';
import WalletsModal from '../wallet-connect/WalletsModal';
import { SupportedMidnightWallet, SupportedWallet } from '@/contexts/WalletContext';
import LoadingBackdrop from '../ui/LoadingBackdrop';
import { useRouter } from 'next/navigation';
import { specksToTDust, specksToTDustFull } from '@/lib/specksToTDust';
import { parseDustMappingDatum } from '@/lib/contractUtils';
import { getDustAddressFromBytes } from '@/lib/utils';
import { useRuntimeConfig } from '@/contexts/RuntimeConfigContext';

const MidnightWalletCard = () => {
  const { toasts, showToast, removeToast } = useToast();
  const router = useRouter();
  const { currentNetwork } = useRuntimeConfig();

  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [isStopModalOpen, setIsStopModalOpen] = useState(false);
  const [isMidnightModalOpen, setIsMidnightModalOpen] = useState(false);

  const {
    cardano,
    midnight,
    generationStatus,
    refetchGenerationStatus,
    isLoadingRegistrationUtxo,
    registrationUtxo,
    registrations,
    connectMidnightWallet,
    getAvailableMidnightWallets,
    disconnectMidnightWallet,
    disconnectCardanoWallet,
    updateMidnightAddress,
    markRegistrationsSpent,
  } = useWalletContext();

  // Check if indexer has synced
  const isIndexerSyncing = registrationUtxo && generationStatus?.registered === false;
  const isIndexerSynced = generationStatus?.registered === true;

  // Changing address can't be combined with removing duplicates, so those have to go first
  const hasDuplicates = registrations.length > 1;
  const isFirstLoad = isLoadingRegistrationUtxo && !registrationUtxo;
  const registeredDustPKH = registrations.length === 1 ? registrations[0].dustPKH : null;
  const isRegisteredElsewhere =
    midnight.isConnected && !!midnight.coinPublicKey && !!registeredDustPKH && registeredDustPKH !== midnight.coinPublicKey;

  // Check if user is connected with Midnight wallet (has wallet API access)
  const isWalletConnected = midnight.isConnected && midnight.walletName !== 'Manual' && midnight.api !== null;

  // Get DUST balance - prefer wallet data if connected, otherwise use indexer
  const getDustBalance = () => {
    if (isWalletConnected && midnight.dustBalance !== null) {
      return specksToTDust(midnight.dustBalance);
    }
    // Otherwise, use indexer data
    if (isIndexerSynced && generationStatus?.currentCapacity) {
      return specksToTDust(generationStatus.currentCapacity);
    }
    if (isIndexerSyncing) {
      return '...';
    }
    return '0';
  };

  // Full-precision balance for tooltip (no ellipsis)
  const getDustBalanceFull = () => {
    if (isWalletConnected && midnight.dustBalance !== null) {
      return specksToTDustFull(midnight.dustBalance);
    }
    if (isIndexerSynced && generationStatus?.currentCapacity) {
      return specksToTDustFull(generationStatus.currentCapacity);
    }
    return null;
  };

  // Get DUST address - prefer wallet data if connected, otherwise use indexer or manual address
  const getDustAddress = () => {
    // Source of truth: on-chain registration datum (registration UTXO).
    if (registrationUtxo?.datum) {
      const parsed = parseDustMappingDatum(registrationUtxo.datum);
      if (parsed?.dustPKH) {
        const networkId = currentNetwork === 'Mainnet' ? 'mainnet' : currentNetwork.toLowerCase();
        const reconstructed = getDustAddressFromBytes(parsed.dustPKH, networkId);
        if (reconstructed) {
          return reconstructed;
        }
      }
    }

    // Fallbacks when registration datum is not available yet.
    if (isWalletConnected && midnight.dustAddress) {
      return midnight.dustAddress;
    }
    if (midnight.address) {
      return midnight.address;
    }
    return generationStatus?.dustAddress || '';
  };

  const [isDisconnecting, setIsDisconnecting] = useState(false);

  // Transaction management
  const transaction = useTransaction();

  const handleUpdateModalOpenChange = (isOpen: boolean) => {
    setIsUpdateModalOpen(isOpen);
    if (!isOpen) {
      transaction.resetTransaction();
    }
  };

  const handleStopModalOpenChange = (isOpen: boolean) => {
    setIsStopModalOpen(isOpen);
    if (!isOpen) {
      transaction.resetTransaction();
    }
  };

  const handleDisconnect = async () => {
    setIsDisconnecting(true);

    // Add small delay for better UX
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Disconnect both wallets and clear localStorage
    disconnectCardanoWallet();
    disconnectMidnightWallet();

    // Redirect to home
    router.push('/');
  };

  const handleUnregisterAddress = async () => {
    if (!cardano.lucid) {
      logger.error('❌ Cardano wallet not connected');
      return;
    }

    if (!registrationUtxo) {
      logger.error('❌ Registration UTXO not found');
      transaction.setError('Registration UTXO not found. Please ensure you have registered your address.');
      return;
    }

    try {
      logger.log('🚀 Starting DUST unregistration...', {
        registrations: registrations.length,
      });

      // Remove every registration: leaving one behind would keep DUST generation running
      const unregistrationExecutor = DustTransactionsUtils.createUnregistrationExecutor(
        cardano.lucid as LucidEvolution,
        registrations.map((r) => r.utxo)
      );

      const transactionState = await transaction.executeTransaction(
        'unregister',
        unregistrationExecutor,
        {},
        cardano.lucid as LucidEvolution
      );

      // Only open success modal if transaction actually succeeded
      if (transactionState === 'success') {
        markRegistrationsSpent(registrations.map((r) => r.utxo));
        transaction.resetTransaction();
        handleDisconnect();
      } else {
        logger.error('transactionState:', transactionState);
        throw new Error('transactionState:' + transactionState);
      }
    } catch (error) {
      logger.error('❌ DUST unregistration failed:', error);
      // Re-throw error so modal can handle it
      throw error;
    }
  };

  const handleUpdateAddress = async (newAddress: string, newCoinPublicKey: string) => {
    if (!cardano.lucid) {
      logger.error('❌ Cardano wallet not connected');
      return;
    }

    // Use the new coin public key passed from the modal
    if (!newCoinPublicKey) {
      logger.error('❌ New coin public key not provided');
      transaction.setError('New coin public key not provided. Please enter a valid Midnight address.');
      return;
    }

    if (!registrationUtxo) {
      logger.error('❌ Registration UTXO not found');
      transaction.setError('Registration UTXO not found. Please ensure you have registered your address.');
      return;
    }

    try {
      logger.log('🚀 Starting DUST update...', {
        newAddress,
        newCoinPublicKey,
        registrationUtxo: {
          txHash: registrationUtxo.txHash,
          outputIndex: registrationUtxo.outputIndex,
        },
      });

      // Create the update executor with the NEW coin public key
      const updateExecutor = DustTransactionsUtils.createUpdateExecutor(
        cardano.lucid as LucidEvolution,
        newCoinPublicKey, // ← Using the NEW coin public key!
        registrationUtxo
      );

      const transactionState = await transaction.executeTransaction(
        'update',
        updateExecutor,
        {},
        cardano.lucid as LucidEvolution
      );

      // Only open success modal if transaction actually succeeded
      if (transactionState === 'success') {
        // Update Midnight wallet state with new address
        // This changes coinPublicKey, which triggers useRegistrationUtxo's useEffect automatically
        updateMidnightAddress(newAddress, newCoinPublicKey);
        transaction.resetTransaction();
        refetchGenerationStatus();
      } else {
        logger.error('transactionState:', transactionState);
        throw new Error('transactionState:' + transactionState);
      }
    } catch (error) {
      logger.error('❌ DUST update failed:', error);
      // Re-throw error so modal can handle it
      throw error;
    }
  };

  const handleConnectMidnight = () => {
    setIsMidnightModalOpen(true);
  };

  const handleMidnightWalletSelect = async (wallet: SupportedWallet | SupportedMidnightWallet) => {
    await connectMidnightWallet(wallet as SupportedMidnightWallet);
    setIsMidnightModalOpen(false);
  };

  const handleFormatWalletAddress = (address: string) => {
    return address.slice(0, 10) + '...' + address.slice(-10);
  };

  const handleCopyAddress = async () => {
    const addressToCopy = getDustAddress();
    if (addressToCopy) {
      try {
        await navigator.clipboard.writeText(addressToCopy);
        showToast({
          message: 'DUST address copied to clipboard!',
          type: 'success',
        });
      } catch {
        showToast({
          message: 'Failed to copy address',
          type: 'error',
        });
      }
    }
  };

  return (
    <Card className="bg-[#70707035] p-[24px] w-full lg:w-[40%] flex flex-col gap-4 relative pb-8">
      <div className="absolute top-1/2 right-[16px] transform -translate-y-1/2">
        <Image src={MidnightBg} alt="cardano bg" width={100} height={100} />
      </div>
      <div className="flex flex-row gap-2 z-10">
        <span className="text-[18px] font-normal">DUST Balance</span>
        <Tooltip
          content={
            isWalletConnected ? 'Fetching data directly from your wallet' : 'Fetching maximum DUST generation capacity'
          }
          placement="top"
          classNames={{
            content: 'bg-gray-800 text-white text-sm px-2 py-1',
          }}
        >
          <Image src={InfoIcon} alt="info" width={24} height={24} className="cursor-pointer" />
        </Tooltip>
      </div>
      <div className="flex flex-row gap-2 items-center z-10">
        <Image src={DustBalanceIcon} alt="dust balance" width={42} height={42} />
        <Tooltip
          content={`${getDustBalanceFull() ?? getDustBalance()} DUST`}
          placement="top"
          classNames={{
            content: 'bg-gray-800 text-white text-sm px-2 py-1',
          }}
        >
          <span
            className={`text-[24px] font-bold cursor-help ${!isWalletConnected && isIndexerSyncing ? 'text-amber-400 animate-pulse' : ''}`}
          >
            {getDustBalance()} DUST
          </span>
        </Tooltip>
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex flex-row gap-2 items-center z-10">
          <span className="text-[14px] font-normal text-gray-400">Recipient Address Midnight</span>
          <Tooltip
            content="Midnight DUST address where DUST will be generated."
            placement="top"
            classNames={{
              content: 'bg-gray-800 text-white text-sm px-2 py-1',
            }}
          >
            <Image src={InfoIcon} alt="info" width={20} height={20} className="cursor-pointer" />
          </Tooltip>
        </div>
        <div className="flex flex-row gap-2 items-center z-10">
          <Image src={CheckIcon} alt="check" width={18} height={18} />
          <span>{handleFormatWalletAddress(getDustAddress())}</span>
          <Image
            src={CopyIcon}
            alt="copy"
            width={18}
            height={18}
            className="cursor-pointer hover:opacity-70"
            onClick={handleCopyAddress}
          />
        </div>
      </div>

      <div className="flex flex-col z-10 mt-4 gap-3">
        {isRegisteredElsewhere && (
          <p className="text-amber-300 text-sm">
            DUST goes to the address above, not to the Midnight wallet you connected. To switch, use CHANGE ADDRESS.
          </p>
        )}
        {hasDuplicates && (
          <p className="text-gray-300 text-sm">
            To change address, remove your duplicate registrations first. STOP GENERATION removes all of them.
          </p>
        )}
        {(midnight.isConnected || midnight.isRegisteredOnChain) && (
          <div className="flex gap-4">
            <Button
              className="bg-brand-primary hover:bg-brand-primary-hover text-white w-full py-2 text-sm disabled:bg-gray-600 disabled:text-gray-400"
              radius="md"
              size="sm"
              onPress={() => setIsUpdateModalOpen(true)}
              isLoading={isFirstLoad}
              isDisabled={
                isFirstLoad ||
                !registrationUtxo ||
                hasDuplicates ||
                (!transaction.isCurrentTransaction('update') && transaction.isAnyTransactionRunning())
              }
            >
              {isFirstLoad
                ? 'LOADING REGISTRATION UTXO...'
                : !registrationUtxo
                  ? 'NO REGISTRATION FOUND'
                  : 'CHANGE ADDRESS'}
            </Button>
            <Button
              className="bg-transparent border border-gray-600 text-gray-300 hover:bg-gray-700 w-full py-2 text-sm disabled:bg-gray-600 disabled:text-gray-400"
              radius="md"
              size="sm"
              onPress={() => setIsStopModalOpen(true)}
              isLoading={isFirstLoad}
              isDisabled={
                isFirstLoad ||
                !registrationUtxo ||
                transaction.isAnyTransactionRunning()
              }
            >
              {isFirstLoad
                ? 'LOADING REGISTRATION UTXO...'
                : !registrationUtxo
                  ? 'NO REGISTRATION FOUND'
                  : 'STOP GENERATION'}
            </Button>
          </div>
        )}
        {!midnight.isConnected && !midnight.isRegisteredOnChain && (
          <Button
            className="bg-blue-600 hover:bg-blue-700 text-white w-full py-2 text-sm"
            radius="md"
            size="sm"
            onPress={handleConnectMidnight}
            isLoading={midnight.isLoading}
            isDisabled={midnight.isLoading}
          >
            {midnight.isLoading ? 'CONNECTING...' : 'CONNECT MIDNIGHT WALLET'}
          </Button>
        )}
      </div>

      {/* Toast Notifications */}
      <ToastContainer toasts={toasts} onRemove={removeToast} />

      {/* Modals */}
      <UpdateAddressModal
        isOpen={isUpdateModalOpen}
        onOpenChange={handleUpdateModalOpenChange}
        onAddressUpdate={handleUpdateAddress}
      />

      <StopGenerationModal
        isOpen={isStopModalOpen}
        onOpenChange={handleStopModalOpenChange}
        dustAddress={getDustAddress()}
        onStopGeneration={handleUnregisterAddress}
      />

      {/* Midnight Wallet Selection Modal */}
      <WalletsModal
        isOpen={isMidnightModalOpen}
        onOpenChange={setIsMidnightModalOpen}
        wallets={getAvailableMidnightWallets()}
        handleWalletSelect={handleMidnightWalletSelect}
      />

      <LoadingBackdrop
        isVisible={isDisconnecting}
        title="Disconnecting wallet..."
        subtitle="Redirecting to home page"
      />
    </Card>
  );
};

export default MidnightWalletCard;
