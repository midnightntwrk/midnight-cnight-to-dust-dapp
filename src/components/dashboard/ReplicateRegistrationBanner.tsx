'use client';

import { Card } from '@heroui/card';
import { Spinner } from '@heroui/spinner';
import { Registration, registrationRef } from '@/lib/registrations-client';
import { getDustAddressFromBytes } from '@/lib/utils';

interface ReplicateRegistrationBannerProps {
  /** Every live registration for the stake key. The banner shows only when there is more than one. */
  registrations: Registration[];
  /** DUST address bytes of the connected Midnight wallet, if one is connected */
  connectedDustPKH: string | null;
  /** Midnight network id used to display DUST addresses */
  networkId: string;
  /** Ref of the registration to keep, or null while the user hasn't chosen */
  selectedRef: string | null;
  onSelect: (ref: string) => void;
  onRemoveOthers: () => void;
  isRemoving: boolean;
  /** Another transaction is in progress */
  isDisabled?: boolean;
}

const truncate = (value: string, size: number) =>
  value.length > size * 2 + 3 ? `${value.slice(0, size)}...${value.slice(-size)}` : value;

const ReplicateRegistrationBanner = ({
  registrations,
  connectedDustPKH,
  networkId,
  selectedRef,
  onSelect,
  onRemoveOthers,
  isRemoving,
  isDisabled = false,
}: ReplicateRegistrationBannerProps) => {
  if (registrations.length < 2) return null;

  const othersCount = registrations.length - 1;
  const locked = isRemoving || isDisabled;

  return (
    <Card className="bg-gradient-to-r from-red-900/40 to-red-800/30 border border-red-600/50 p-4 mb-6">
      <h3 className="text-red-300 font-semibold text-sm mb-1">
        Duplicate registrations found ({registrations.length})
      </h3>
      <p className="text-red-100/80 text-sm leading-relaxed mb-3">
        Your Cardano stake key has more than one registration, so DUST generation is paused. Choose the DUST address to
        keep. The others are removed in one transaction, and their locked ADA returns to your wallet.
      </p>
      <fieldset disabled={locked} className="space-y-2">
        <legend className="sr-only">Registration to keep</legend>
        {registrations.map(({ utxo, dustPKH }) => {
          const ref = registrationRef(utxo);
          const dustAddress = getDustAddressFromBytes(dustPKH, networkId) ?? dustPKH;
          return (
            <label key={ref} className="flex items-center gap-3 bg-red-950/30 rounded-lg px-3 py-2 cursor-pointer">
              <input
                type="radio"
                name="registration-to-keep"
                value={ref}
                checked={selectedRef === ref}
                onChange={() => onSelect(ref)}
              />
              <span className="flex flex-col min-w-0">
                <span className="text-red-100 text-sm font-mono break-all" title={dustAddress}>
                  {truncate(dustAddress, 16)}
                </span>
                <span className="text-red-200/70 text-xs font-mono">
                  {truncate(utxo.txHash, 8)}#{utxo.outputIndex}
                </span>
              </span>
              {dustPKH === connectedDustPKH && (
                <span className="ml-auto text-xs text-red-100 bg-red-600/40 rounded px-2 py-0.5 whitespace-nowrap">
                  Connected wallet
                </span>
              )}
            </label>
          );
        })}
      </fieldset>
      <button
        onClick={onRemoveOthers}
        disabled={locked || selectedRef === null}
        className="mt-3 self-start text-sm font-medium px-4 py-2 rounded bg-red-600/40 hover:bg-red-600/60 text-red-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
      >
        {isRemoving ? (
          <>
            <Spinner size="sm" color="white" />
            Removing...
          </>
        ) : (
          `Keep selected and remove ${othersCount} other${othersCount === 1 ? '' : 's'}`
        )}
      </button>
    </Card>
  );
};

export default ReplicateRegistrationBanner;
