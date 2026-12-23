import type { CachedRegistration } from '@/lib/registration-cache';
import type { UTxO } from '@lucid-evolution/lucid';

/** A live registration UTXO and the DUST address (hex bytes) it points to. */
export interface Registration {
  utxo: UTxO;
  dustPKH: string;
}

/** The lookup could not be completed. This must never be read as "not registered". */
export class RegistrationsUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistrationsUnavailableError';
  }
}

export const registrationRef = (utxo: Pick<UTxO, 'txHash' | 'outputIndex'>) => `${utxo.txHash}:${utxo.outputIndex}`;

/**
 * Fetch every live registration for the address's stake key, whatever DUST address each points to.
 * Midnight counts registrations by stake key only, so callers must not narrow this by DUST address.
 *
 * Resolves to [] only when the server confirmed there are none.
 * @throws RegistrationsUnavailableError when the answer is unknown
 */
export async function fetchRegistrations(cardanoAddress: string, signal?: AbortSignal): Promise<Registration[]> {
  let response: Response;
  try {
    response = await fetch(`/api/dust/registrations/${encodeURIComponent(cardanoAddress)}`, { signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new RegistrationsUnavailableError('Could not reach the registration service');
  }

  if (!response.ok) {
    throw new RegistrationsUnavailableError(`Registration API error: ${response.status} ${response.statusText}`);
  }

  const { data } = (await response.json()) as { data?: CachedRegistration[] };
  if (!Array.isArray(data) || data.some((r) => !r.txHash)) {
    throw new RegistrationsUnavailableError('Registration API returned an unexpected response');
  }

  return data.map((r) => ({
    utxo: {
      txHash: r.txHash,
      outputIndex: r.outputIndex,
      address: r.validatorAddress,
      assets: Object.fromEntries(r.amount.map((a) => [a.unit, BigInt(a.quantity)])),
      datum: r.inlineDatum,
    },
    dustPKH: r.dustPKH,
  }));
}
