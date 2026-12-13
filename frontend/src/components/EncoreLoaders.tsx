import type { CSSProperties, JSX, ReactNode } from 'react';

export type EncoreLoaderKind = 'print' | 'scan' | 'seats' | 'pay' | 'tear' | 'qr' | 'skel' | 'bar';

interface LoaderContainerProps {
  kind: EncoreLoaderKind;
  message: string;
  overlay?: boolean;
  children: ReactNode;
}

/**
 * Shared accessible container rendering either a full-screen blurred overlay or an inline panel.
 */
export const EncoreLoaderShell = ({
  kind,
  message,
  overlay = true,
  children,
}: LoaderContainerProps): JSX.Element => (
  <div
    className={overlay ? 'encore-ld' : 'encore-ld-inline'}
    role="status"
    aria-live="polite"
    data-encore-loader={kind}
  >
    {children}
    <p>{message}</p>
  </div>
);

export interface GateScannerLoaderProps {
  message?: string;
  overlay?: boolean;
}

/**
 * Ticket-themed gate scanner with a sweeping amber beam over a paper barcode stub.
 */
export const GateScannerLoader = ({
  message = 'Searching events…',
  overlay = false,
}: GateScannerLoaderProps): JSX.Element => (
  <EncoreLoaderShell kind="scan" message={message} overlay={overlay}>
    <div className="encore-sc" aria-hidden="true">
      <div className="encore-stk">
        <div className="encore-bcv" />
        <div className="encore-sc-tx">
          <b>Admit one</b>
          <i />
          <i style={{ width: '70%' }} />
        </div>
      </div>
      <div className="encore-beam" />
    </div>
  </EncoreLoaderShell>
);

export interface SeatWaveLoaderProps {
  message?: string;
  overlay?: boolean;
}

/**
 * Seat availability wave loader with curved stage arc and rippling seat grid.
 */
export const SeatWaveLoader = ({
  message = 'Checking live seats…',
  overlay = true,
}: SeatWaveLoaderProps): JSX.Element => (
  <EncoreLoaderShell kind="seats" message={message} overlay={overlay}>
    <div className="encore-sg" aria-hidden="true">
      <div className="encore-sg-arc" />
      {Array.from({ length: 5 }, (_, rowIdx) => (
        <div className="encore-sr2" key={rowIdx}>
          {Array.from({ length: 9 }, (_, colIdx) => {
            const isHeld = rowIdx === 2 && colIdx === 4;
            const style = { '--i': rowIdx + colIdx } as CSSProperties;
            return (
              <i key={colIdx} className={`encore-sd${isHeld ? ' is-held' : ''}`} style={style} />
            );
          })}
        </div>
      ))}
    </div>
  </EncoreLoaderShell>
);

export interface PaymentStampLoaderProps {
  message?: string;
  overlay?: boolean;
}

/**
 * Customer payment confirmation loader with a slamming PAID stamp.
 */
export const PaymentStampLoader = ({
  message = 'Confirming your payment…',
  overlay = true,
}: PaymentStampLoaderProps): JSX.Element => (
  <EncoreLoaderShell kind="pay" message={message} overlay={overlay}>
    <div className="encore-py" aria-hidden="true">
      <div className="encore-pk">
        <i style={{ width: '75%' }} />
        <i style={{ width: '50%' }} />
        <i style={{ width: '62%' }} />
      </div>
      <div className="encore-stamp2">PAID</div>
    </div>
  </EncoreLoaderShell>
);

export interface TearRefundLoaderProps {
  message?: string;
  showCoin?: boolean;
  overlay?: boolean;
}

/**
 * Perforated tear loader: includes rising ₹ coin for refunds (`showCoin = true`)
 * and omits coin for admin event deletion (`showCoin = false`).
 */
export const TearRefundLoader = ({
  message = 'Cancelling and refunding…',
  showCoin = true,
  overlay = true,
}: TearRefundLoaderProps): JSX.Element => (
  <EncoreLoaderShell kind="tear" message={message} overlay={overlay}>
    <div className="encore-tr" aria-hidden="true">
      <div className="encore-h1">
        <i style={{ width: '80%' }} />
        <i style={{ width: '55%' }} />
        <i style={{ width: '68%' }} />
      </div>
      <div className="encore-h2">
        <i />
        <i style={{ width: '60%' }} />
      </div>
      {showCoin && <div className="encore-coin">₹</div>}
    </div>
  </EncoreLoaderShell>
);

const QR_CELLS = Array.from({ length: 81 }, (_, idx) => {
  const x = idx % 9;
  const y = Math.floor(idx / 9);
  const inFinder = (x < 3 && y < 3) || (x > 5 && y < 3) || (x < 3 && y > 5);
  const finderRing = inFinder && !((x === 1 || x === 7) && y === 1) && !(x === 1 && y === 7);
  const active = inFinder ? finderRing : (idx * 37 + 11) % 5 < 2;
  const delayMs = ((idx * 53) % 17) * 90;
  return { idx, active, delayMs };
});

export interface QrAssemblingLoaderProps {
  message?: string;
  overlay?: boolean;
}

/**
 * Paper QR code assembling cell by cell for My Tickets & gate entry.
 */
export const QrAssemblingLoader = ({
  message = 'Generating your QR code…',
  overlay = false,
}: QrAssemblingLoaderProps): JSX.Element => (
  <EncoreLoaderShell kind="qr" message={message} overlay={overlay}>
    <div className="encore-qg" aria-hidden="true">
      {QR_CELLS.map((cell) => {
        const style = cell.active ? ({ '--d': `${cell.delayMs}ms` } as CSSProperties) : undefined;
        return <i key={cell.idx} className={cell.active ? 'k' : undefined} style={style} />;
      })}
    </div>
  </EncoreLoaderShell>
);

export interface TicketSkeletonLoaderProps {
  variant?: 'grid' | 'table';
  count?: number;
  label?: string;
}

/**
 * Ticket-notched shimmering placeholder cards (customer grid) or rows (admin table).
 */
export const TicketSkeletonLoader = ({
  variant = 'grid',
  count = 6,
  label = 'Loading events…',
}: TicketSkeletonLoaderProps): JSX.Element => {
  const items = Array.from({ length: count }, (_, idx) => idx);

  if (variant === 'table') {
    return (
      <div
        className="encore-pan encore-admin-tw"
        role="status"
        aria-live="polite"
        data-encore-loader="skel"
      >
        <span className="sr-only">{label}</span>
        <div className="encore-sk-table" aria-hidden="true">
          {items.map((item) => (
            <div className="encore-sk-row" key={item}>
              <div className="encore-sk-thumb encore-sh" />
              <div className="encore-sk-col">
                <i className="encore-sh" style={{ width: '58%' }} />
                <i className="encore-sh" style={{ width: '36%' }} />
              </div>
              <div className="encore-sk-col">
                <i className="encore-sh" style={{ width: '64%' }} />
                <i className="encore-sh" style={{ width: '44%' }} />
              </div>
              <div className="encore-sk-col">
                <i className="encore-sh" style={{ width: '45%' }} />
              </div>
              <div className="encore-sk-col">
                <i className="encore-sh" style={{ width: '70%' }} />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div role="status" aria-live="polite" data-encore-loader="skel">
      <span className="sr-only">{label}</span>
      <div className="encore-ev" aria-hidden="true">
        {items.map((item) => (
          <div className="encore-skc encore-skc-card" key={item}>
            <div className="encore-sk-h encore-sh" />
            <div className="encore-sk-b">
              <i className="encore-sh" style={{ width: '78%' }} />
              <i className="encore-sh" style={{ width: '54%' }} />
              <i className="encore-sh" style={{ width: '38%' }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export interface PerforatedProgressLoaderProps {
  message?: string;
  inline?: boolean;
  decorative?: boolean;
}

/**
 * Perforated progress bar with riding ticket stub for page changes, route transitions, and saving.
 */
export const PerforatedProgressLoader = ({
  message = 'Loading…',
  inline = false,
  decorative = false,
}: PerforatedProgressLoaderProps): JSX.Element => (
  <div
    className={inline ? 'encore-pg-bar-wrap is-inline' : 'encore-pg-bar-wrap'}
    role={decorative ? undefined : 'status'}
    aria-live={decorative ? undefined : 'polite'}
    aria-hidden={decorative ? 'true' : undefined}
    data-encore-loader="bar"
  >
    <div className="encore-pg-bar" aria-hidden="true">
      <div className="encore-trk" />
      <div className="encore-fillw">
        <div className="encore-fill" />
      </div>
      <div className="encore-rid" />
    </div>
    {!decorative && <p className="encore-pg-bar-msg">{message}</p>}
  </div>
);
