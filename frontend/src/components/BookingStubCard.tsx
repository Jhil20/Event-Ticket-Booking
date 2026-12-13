import type { CSSProperties, JSX } from 'react';
import type { MyBookingItem } from '../api/bookingsApi';
import { createSeededRandom, type EventCategory } from '../utils/categoryTheme';
import { formatEventDate, formatInrFromPaise } from '../utils/formatters';
import { EventArtwork } from './EventArtwork';

export interface BookingStubCardProps {
  booking: MyBookingItem;
  isConfirmingCancel: boolean;
  isCancelling: boolean;
  onRequestCancel: (bookingId: string) => void;
  onDismissCancel: () => void;
  onConfirmCancel: (bookingId: string) => void;
}

const inferVisualCategory = (code: string): EventCategory => {
  const upper = code.toUpperCase();
  if (upper.includes('CONF')) return 'conference';
  if (upper.includes('SPT') || upper.includes('SPR') || upper.includes('DERB')) return 'sports';
  if (upper.includes('THT') || upper.includes('THEA') || upper.includes('COM')) return 'theatre';
  return 'concert';
};

/**
 * Cream paper Encore ticket stub with punch notches, dashed perforation, deterministic QR visual
 * derived from the booking ID, real backend fields only, and inline cancel confirmation panel.
 */
export const BookingStubCard = ({
  booking,
  isConfirmingCancel,
  isCancelling,
  onRequestCancel,
  onDismissCancel,
  onConfirmCancel,
}: BookingStubCardProps): JSX.Element => {
  const isCancelled = booking.status === 'CANCELLED';
  const category = inferVisualCategory(booking.event.code);
  const shortRef = booking.id.slice(0, 8).toUpperCase();
  const ticketLabel = booking.tickets === 1 ? '1 ticket' : `${booking.tickets} tickets`;
  const seatsLabel = booking.seats.length > 0 ? `Seats ${booking.seats.join(', ')}` : null;

  const rand = createSeededRandom(booking.id);
  const qrCells = Array.from({ length: 49 }, () => rand() < 0.42);

  const styleVars = { '--c': 'var(--acc)' } as CSSProperties;

  return (
    <article
      className={`encore-t${isCancelled ? ' is-cancelled' : ''}`}
      style={styleVars}
      aria-label={`Booking for ${booking.event.name}`}
    >
      <div className="encore-t-tp">
        <div className="encore-t-im">
          <EventArtwork category={category} seed={booking.event.code || booking.event.id} />
        </div>
        <div className="encore-t-m">
          <span className="encore-tag">{booking.event.code}</span>
          <h3>{booking.event.name}</h3>
          <p>
            {booking.event.venue}
            <br />
            {formatEventDate(booking.event.startsAt)}
            <br />
            {ticketLabel}
            {seatsLabel ? (
              <>
                <br />
                {seatsLabel}
              </>
            ) : null}
          </p>
        </div>
        <div className="encore-t-s2">
          <div>
            <div className="encore-t-qr" aria-hidden="true">
              {qrCells.map((filled, idx) => (
                <i key={idx} className={filled ? 'k' : undefined} />
              ))}
            </div>
            <span>{isCancelled ? 'Void' : shortRef}</span>
          </div>
        </div>
      </div>

      <div className="encore-ta">
        <span>
          Ref {shortRef} ·{' '}
          {isCancelled ? 'Cancelled' : `Paid ${formatInrFromPaise(booking.totalInPaise)}`}
        </span>

        {booking.status === 'CONFIRMED' &&
          (booking.canCancel ? (
            <button
              type="button"
              className="encore-btn encore-btn-g encore-focus"
              style={{ color: 'var(--ink)', borderColor: '#1c142040', padding: '8px 16px' }}
              onClick={() => onRequestCancel(booking.id)}
              disabled={isCancelling}
            >
              Cancel booking
            </button>
          ) : (
            <span>Cancellation closed (event has started)</span>
          ))}
      </div>

      {isConfirmingCancel && (
        <div className="encore-cp" role="alert">
          Cancel {ticketLabel} for {booking.event.name}? Your seats will be released immediately.
          This can’t be undone.
          <div className="encore-cp-actions">
            <button
              type="button"
              className="encore-btn encore-btn-d encore-focus"
              onClick={() => onConfirmCancel(booking.id)}
              disabled={isCancelling}
            >
              {isCancelling ? 'Cancelling…' : 'Yes, cancel booking'}
            </button>
            <button
              type="button"
              className="encore-btn encore-btn-g encore-focus"
              style={{ color: 'var(--ink)', borderColor: '#1c142040' }}
              onClick={onDismissCancel}
              disabled={isCancelling}
            >
              Keep my tickets
            </button>
          </div>
        </div>
      )}
    </article>
  );
};
