import { dustGeneratorDetails, parseDustMappingDatum } from '@/lib/contractUtils';
import { logger } from '@/lib/logger';
import { fetchRegistrations, Registration, registrationRef } from '@/lib/registrations-client';
import { UTxO } from '@lucid-evolution/lucid';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// Blockfrost UTXO response type
interface BlockfrostUtxo {
  tx_hash: string;
  output_index: number;
  amount?: Array<{ unit: string; quantity: string }>;
  inline_datum: string | null;
  address?: string;
}

// Blockfrost txs/{hash}/utxos response
interface BlockfrostTxUtxosResponse {
  hash: string;
  inputs: BlockfrostUtxo[];
  outputs: BlockfrostUtxo[];
}

export interface UseRegistrationUtxoReturn {
  registrationUtxo: UTxO | null;
  registrationDustPKH: string | null;
  /** Every live registration for the stake key. More than one means DUST generation is paused. */
  registrations: Registration[];
  isLoadingRegistrationUtxo: boolean;
  registrationUtxoError: string | null;
  refetch: () => Promise<void>;
  pollUntilFound: (txHash?: string) => Promise<void>;
  /** Hide registrations whose removal is confirmed on-chain, in case the server hasn't caught up. */
  markRegistrationsSpent: (utxos: UTxO[]) => void;
}

/**
 * Track the stake key's registrations. `dustPKH` only decides which one is the primary; it never
 * hides the others, because Midnight counts registrations by stake key alone.
 */
export function useRegistrationUtxo(cardanoAddress: string | null, dustPKH: string | null): UseRegistrationUtxoReturn {
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [isLoadingRegistrationUtxo, setIsLoadingRegistrationUtxo] = useState(false);
  const [registrationUtxoError, setRegistrationUtxoError] = useState<string | null>(null);

  const primary = useMemo(
    () => registrations.find((r) => r.dustPKH === dustPKH) ?? registrations[0] ?? null,
    [registrations, dustPKH]
  );

  const loadedAddressRef = useRef<string | null>(null);
  const spentRefsRef = useRef<Set<string>>(new Set());
  const abortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef<boolean>(true);

  // Helper: try to find registration UTXO from tx outputs (faster on mainnet - no address index delay)
  const searchByTxHash = useCallback(
    async (txHash: string, signal?: AbortSignal): Promise<Registration | null> => {
      if (!cardanoAddress) return null;

      const response = await fetch(`/api/blockfrost/txs/${txHash}/utxos`, { signal });
      if (!response.ok) return null;
      const data: BlockfrostTxUtxosResponse = await response.json();
      if (!data.outputs?.length) return null;

      const { validatorAddress, assetName } = dustGeneratorDetails;
      const { getAddressDetails } = await import('@lucid-evolution/lucid');
      const stakeKeyHash = getAddressDetails(cardanoAddress)?.stakeCredential?.hash;

      for (const output of data.outputs) {
        if (output.address !== validatorAddress) continue;
        const hasAuthToken = output.amount?.some((a) => a.unit === assetName && a.quantity === '1');
        if (!hasAuthToken || !output.inline_datum) continue;

        const parsed = parseDustMappingDatum(output.inline_datum);
        if (!parsed) continue;
        if (stakeKeyHash && parsed.stakeKeyHash !== stakeKeyHash) continue;

        const assets: Record<string, bigint> = {};
        for (const a of output.amount || []) assets[a.unit] = BigInt(a.quantity);
        return {
          utxo: {
            txHash: data.hash,
            outputIndex: output.output_index,
            address: validatorAddress,
            assets,
            datum: output.inline_datum,
          },
          dustPKH: parsed.dustPKH,
        };
      }
      return null;
    },
    [cardanoAddress]
  );

  // Find all registrations for the stake key (server-side cache, O(1) lookup)
  const searchRegistrations = useCallback(
    async (signal?: AbortSignal): Promise<Registration[]> => {
      if (!cardanoAddress) return [];
      const found = await fetchRegistrations(cardanoAddress, signal);
      const live = found.filter((r) => !spentRefsRef.current.has(registrationRef(r.utxo)));
      logger.log('[RegistrationUtxo]', `Found ${live.length} registration UTXO(s) for the stake key`);
      return live;
    },
    [cardanoAddress]
  );

  // Method to find registration UTXO (single attempt, updates state)
  const findRegistrationUtxo = useCallback(async () => {
    // Cancel any pending request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    // Create new abort controller
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    setIsLoadingRegistrationUtxo(true);
    setRegistrationUtxoError(null);

    // A newer request (or poll) takes over the state when it replaces this controller
    const isCurrent = () =>
      isMountedRef.current && !abortController.signal.aborted && abortControllerRef.current === abortController;

    try {
      const found = await searchRegistrations(abortController.signal);
      if (isCurrent()) setRegistrations(found);
    } catch (error) {
      if (isCurrent()) {
        // Keep what we already know: a failed lookup doesn't mean the user is unregistered
        logger.error('[RegistrationUtxo]', '❌ Error finding registration UTXO:', error);
        setRegistrationUtxoError(error instanceof Error ? error.message : 'Failed to find registration UTXO');
      }
    } finally {
      if (isCurrent()) setIsLoadingRegistrationUtxo(false);
    }
  }, [searchRegistrations]);

  const refetch = async () => {
    if (cardanoAddress) {
      await findRegistrationUtxo();
    }
  };

  // Poll until registration UTXO is found (useful after registration transaction)
  // When txHash is provided, try txs/{hash}/utxos first (faster on mainnet - no address index delay)
  const pollUntilFound = useCallback(
    async (txHash?: string) => {
      // Cancel any pending request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      // Create new abort controller for polling
      const abortController = new AbortController();
      abortControllerRef.current = abortController;

      // Mainnet needs longer - Blockfrost address index can lag
      const MAX_DURATION_MS = 300000; // 5 minutes
      const INITIAL_INTERVAL_MS = 3000;
      const MAX_INTERVAL_MS = 30000;
      const BACKOFF_MULTIPLIER = 1.5;

      logger.log('[RegistrationUtxo]', '🔄 Starting polling for registration UTXO...', txHash ? { txHash } : {});
      setIsLoadingRegistrationUtxo(true);
      setRegistrationUtxoError(null);

      const startTime = Date.now();
      let attempt = 0;

      const doSearch = async (): Promise<Registration[]> => {
        const txResult = txHash ? await searchByTxHash(txHash, abortController.signal) : null;
        if (!txResult) return searchRegistrations(abortController.signal);

        // The new registration may not be in the server cache yet; still report any others
        const known = await searchRegistrations(abortController.signal).catch(() => []);
        const txRef = registrationRef(txResult.utxo);
        return [txResult, ...known.filter((r) => registrationRef(r.utxo) !== txRef)];
      };

      while (Date.now() - startTime < MAX_DURATION_MS) {
        attempt++;

        if (abortController.signal.aborted || !isMountedRef.current) {
          logger.log('[RegistrationUtxo]', '⏸️ Polling cancelled');
          return;
        }

        logger.log('[RegistrationUtxo]', `🔄 Polling attempt ${attempt}`);

        try {
          const result = await doSearch();

          // Check again if cancelled after async operation
          if (abortController.signal.aborted || !isMountedRef.current) {
            return;
          }

          // If found, update state and return
          if (result.length > 0) {
            const elapsedSeconds = ((Date.now() - startTime) / 1000).toFixed(1);
            logger.log(
              '[RegistrationUtxo]',
              `✅ Registration UTXO found after ${attempt} attempts in ${elapsedSeconds}s`
            );
            setRegistrations(result);
            setIsLoadingRegistrationUtxo(false);
            return;
          }

          // Calculate next backoff interval with exponential growth
          // Formula: min(INITIAL * (MULTIPLIER ^ (attempt - 1)), MAX)
          // Results: 3s → 4.5s → 6.75s → 10.1s → 15.2s → 22.8s → 30s → 30s...
          const nextInterval = Math.min(
            INITIAL_INTERVAL_MS * Math.pow(BACKOFF_MULTIPLIER, attempt - 1),
            MAX_INTERVAL_MS
          );

          // Check if we have time for another attempt
          const timeRemaining = MAX_DURATION_MS - (Date.now() - startTime);
          if (timeRemaining <= 0) {
            break; // No time left
          }

          // Wait for the calculated interval (or remaining time, whichever is less)
          const waitTime = Math.min(nextInterval, timeRemaining);
          logger.log('[RegistrationUtxo]', `⏳ Waiting ${(waitTime / 1000).toFixed(1)}s before next attempt...`);
          await new Promise((resolve) => setTimeout(resolve, waitTime));
        } catch (error) {
          // Don't log error if request was aborted
          if (error instanceof Error && error.name === 'AbortError') {
            return;
          }

          // Check if component is still mounted before logging
          if (!isMountedRef.current) {
            return;
          }

          logger.error('[RegistrationUtxo]', '❌ Error during polling attempt', attempt, error);

          // Calculate backoff even on error
          const nextInterval = Math.min(
            INITIAL_INTERVAL_MS * Math.pow(BACKOFF_MULTIPLIER, attempt - 1),
            MAX_INTERVAL_MS
          );

          const timeRemaining = MAX_DURATION_MS - (Date.now() - startTime);
          if (timeRemaining > 0) {
            const waitTime = Math.min(nextInterval, timeRemaining);
            await new Promise((resolve) => setTimeout(resolve, waitTime));
          }
        }
      }

      // Timeout reached - only update state if still mounted
      if (isMountedRef.current && !abortController.signal.aborted) {
        const totalSeconds = ((Date.now() - startTime) / 1000).toFixed(0);
        logger.log(
          '[RegistrationUtxo]',
          `❌ Registration UTXO not found after ${attempt} attempts in ${totalSeconds}s`
        );
        setRegistrationUtxoError(
          'Registration UTXO not found after polling. The transaction may still be pending on the blockchain. Please wait a moment and refresh the page.'
        );
        setIsLoadingRegistrationUtxo(false);
      }
    },
    [searchRegistrations, searchByTxHash]
  );

  useEffect(() => {
    isMountedRef.current = true;

    if (loadedAddressRef.current !== cardanoAddress) {
      loadedAddressRef.current = cardanoAddress;
      setRegistrations([]);
      setRegistrationUtxoError(null);
    }

    if (cardanoAddress) {
      findRegistrationUtxo();
    } else {
      setIsLoadingRegistrationUtxo(false);
    }

    // Cleanup: mark as unmounted and abort any pending requests
    return () => {
      isMountedRef.current = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [cardanoAddress, dustPKH, findRegistrationUtxo]);

  const markRegistrationsSpent = useCallback((utxos: UTxO[]) => {
    for (const utxo of utxos) spentRefsRef.current.add(registrationRef(utxo));
    setRegistrations((prev) => prev.filter((r) => !spentRefsRef.current.has(registrationRef(r.utxo))));
  }, []);

  return {
    registrationUtxo: primary?.utxo ?? null,
    registrationDustPKH: primary?.dustPKH ?? null,
    registrations,
    isLoadingRegistrationUtxo,
    registrationUtxoError,
    refetch,
    pollUntilFound,
    markRegistrationsSpent,
  };
}
