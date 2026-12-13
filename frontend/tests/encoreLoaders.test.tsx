import { render, screen } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import { Button } from '../src/components/Button';
import {
  GateScannerLoader,
  PaymentStampLoader,
  PerforatedProgressLoader,
  QrAssemblingLoader,
  SeatWaveLoader,
  TearRefundLoader,
  TicketSkeletonLoader,
} from '../src/components/EncoreLoaders';
import { TicketPrinterLoader } from '../src/components/TicketPrinterLoader';

expect.extend(toHaveNoViolations);

describe('EncoreLoaders (M14 all 9 ticket-themed loaders)', () => {
  it('renders all 9 loaders with semantic status announcements, proper variants, and zero axe violations', async () => {
    const { container } = render(
      <div>
        <TicketPrinterLoader message="Printing your ticket…" />
        <GateScannerLoader message="Searching events…" />
        <SeatWaveLoader message="Checking live seats…" />
        <PaymentStampLoader message="Confirming your payment…" />
        <TearRefundLoader message="Cancelling and refunding…" showCoin />
        <TearRefundLoader message="Deleting event…" showCoin={false} />
        <QrAssemblingLoader message="Generating your QR code…" />
        <TicketSkeletonLoader variant="grid" count={2} label="Loading events grid…" />
        <TicketSkeletonLoader variant="table" count={2} label="Loading admin table…" />
        <PerforatedProgressLoader message="Loading page…" inline />
        <Button isLoading loadingLabel="Working…">
          Pay ₹2,400
        </Button>
      </div>,
    );

    expect(container.querySelector('[data-encore-loader="print"]')).toBeInTheDocument();
    expect(container.querySelector('[data-encore-loader="scan"]')).toBeInTheDocument();
    expect(container.querySelector('[data-encore-loader="seats"]')).toBeInTheDocument();
    expect(container.querySelector('[data-encore-loader="pay"]')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-encore-loader="tear"]')).toHaveLength(2);
    expect(container.querySelector('[data-encore-loader="qr"]')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-encore-loader="skel"]')).toHaveLength(2);
    expect(container.querySelector('[data-encore-loader="bar"]')).toBeInTheDocument();

    // Paid stamp text
    expect(screen.getByText('PAID')).toBeInTheDocument();

    // Refund coin appears ONLY when showCoin={true}
    expect(container.querySelectorAll('.encore-coin')).toHaveLength(1);

    // Button ticket busy state
    const busyButton = screen.getByRole('button', { name: /working/i });
    expect(busyButton).toBeDisabled();
    expect(busyButton).toHaveClass('encore-btn-ticket', 'is-busy');

    // Status announcements present
    expect(screen.getByText('Printing your ticket…')).toBeInTheDocument();
    expect(screen.getByText('Searching events…')).toBeInTheDocument();
    expect(screen.getByText('Checking live seats…')).toBeInTheDocument();
    expect(screen.getByText('Confirming your payment…')).toBeInTheDocument();
    expect(screen.getByText('Cancelling and refunding…')).toBeInTheDocument();
    expect(screen.getByText('Deleting event…')).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
