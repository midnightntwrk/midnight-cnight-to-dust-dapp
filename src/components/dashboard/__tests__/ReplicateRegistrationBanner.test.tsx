import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import '@testing-library/jest-dom/vitest';

vi.mock('@heroui/card', () => ({
  Card: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@heroui/spinner', () => ({ Spinner: () => <span data-testid="spinner" /> }));
vi.mock('@/lib/utils', () => ({
  getDustAddressFromBytes: (hex: string, network: string) => `mn_dust_${network}_${hex}`,
}));

import ReplicateRegistrationBanner from '../ReplicateRegistrationBanner';

const registration = (txHash: string, dustPKH: string) => ({
  utxo: { txHash, outputIndex: 0, address: 'addr_test1', assets: { lovelace: 1586080n } },
  dustPKH,
});
const THREE = [registration('tx1', 'dustA'), registration('tx2', 'dustB'), registration('tx3', 'dustC')];

const setup = (props: Partial<React.ComponentProps<typeof ReplicateRegistrationBanner>> = {}) => {
  const onSelect = vi.fn();
  const onRemoveOthers = vi.fn();
  const view = render(
    <ReplicateRegistrationBanner
      registrations={THREE}
      connectedDustPKH={null}
      networkId="preview"
      selectedRef={null}
      onSelect={onSelect}
      onRemoveOthers={onRemoveOthers}
      isRemoving={false}
      {...props}
    />
  );
  return { ...view, onSelect, onRemoveOthers };
};

describe('ReplicateRegistrationBanner', () => {
  it.each([0, 1])('renders nothing with %i registration(s)', (count) => {
    const { container } = setup({ registrations: THREE.slice(0, count) });
    expect(container.innerHTML).toBe('');
  });

  it('lists every registration with its DUST address and marks the connected wallet', () => {
    setup({ connectedDustPKH: 'dustB' });
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByText('mn_dust_preview_dustA')).toBeInTheDocument();
    expect(screen.getByText('Connected wallet').closest('label')).toHaveTextContent('dustB');
  });

  it('cannot remove anything until a registration is chosen', () => {
    const { onSelect } = setup();
    expect(screen.getByRole('button')).toBeDisabled();
    fireEvent.click(screen.getAllByRole('radio')[1]);
    expect(onSelect).toHaveBeenCalledWith('tx2:0');
  });

  it('removes the others once one is chosen', () => {
    const { onRemoveOthers } = setup({ selectedRef: 'tx2:0' });
    const button = screen.getByRole('button', { name: 'Keep selected and remove 2 others' });
    fireEvent.click(button);
    expect(onRemoveOthers).toHaveBeenCalledTimes(1);
  });

  it.each([{ isRemoving: true }, { isDisabled: true }])('is locked with %o', (props) => {
    setup({ selectedRef: 'tx2:0', ...props });
    expect(screen.getByRole('button')).toBeDisabled();
    expect(screen.getByRole('group')).toBeDisabled();
  });
});
