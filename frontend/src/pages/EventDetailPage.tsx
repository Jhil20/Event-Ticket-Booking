import { useCallback, useEffect, useMemo, useState, type CSSProperties, type JSX } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { ApiClient } from '../api/apiClient';
import { bookTickets, MAX_TICKETS_PER_BOOKING } from '../api/bookingsApi';
import { ApiError } from '../api/errors';
import { getEventSeats, getUpcomingEvents, type PublicEvent } from '../api/eventsApi';
import { Alert } from '../components/Alert';
import { PaymentStampLoader, SeatWaveLoader } from '../components/EncoreLoaders';
import { EventArtwork } from '../components/EventArtwork';
import { SeatMap } from '../components/SeatMap';
import { StageDiagram } from '../components/StageDiagram';
import { TicketPrinterLoader } from '../components/TicketPrinterLoader';
import { Toast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { getCategoryMeta } from '../utils/categoryTheme';
import { formatEventDate, formatInrFromPaise } from '../utils/formatters';
import { buildSeatLayout } from '../utils/seatLayout';

interface EventRouteState {
  event?: PublicEvent;
}

const isEventRouteState = (value: unknown): value is EventRouteState =>
  typeof value === 'object' && value !== null;

const getPrinterDelayMs = (): number => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 0;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 400 : 1900;
};

const sleep = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => window.setTimeout(resolve, ms));

/**
 * Customer event detail & booking screen with live PostgreSQL-backed seat occupancy
 * and thermal ticket-printer loader while submitting exact seats to POST /api/events/:id/book.
 */
export const EventDetailPage = (): JSX.Element => {
  const { id = '' } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { apiFetch } = useAuth();

  const apiClient = useMemo<ApiClient>(
    () => ({
      request: apiFetch,
      resetUnauthorizedGuard: () => {},
      setOnUnauthorized: () => {},
    }),
    [apiFetch],
  );

  const initialEvent =
    isEventRouteState(location.state) && location.state.event?.id === id
      ? location.state.event
      : null;

  const [event, setEvent] = useState<PublicEvent | null>(initialEvent);
  const [isLoading, setIsLoading] = useState(initialEvent === null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [takenSeats, setTakenSeats] = useState<string[]>([]);
  const [mySeats, setMySeats] = useState<string[]>([]);
  const [seatsLoaded, setSeatsLoaded] = useState(false);
  const [selectedSeats, setSelectedSeats] = useState<string[]>([]);
  const [hasUserAdjustedSeats, setHasUserAdjustedSeats] = useState(false);
  const [isRefreshingSeats, setIsRefreshingSeats] = useState(false);
  const [bookingPhase, setBookingPhase] = useState<'idle' | 'paying' | 'printing'>('idle');
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const isBooking = bookingPhase !== 'idle';

  useDocumentTitle(`Encore: ${event?.name ?? 'event'}`);

  const seatsAvailable = event?.seatsAvailable ?? 0;
  const maxAllowedTickets = event
    ? Math.min(MAX_TICKETS_PER_BOOKING, Math.max(0, seatsAvailable))
    : 0;
  const isSoldOut = event !== null && seatsAvailable <= 0;

  const seatLayout = useMemo(
    () =>
      event
        ? buildSeatLayout(seatsAvailable + takenSeats.length + mySeats.length, takenSeats, mySeats)
        : null,
    [event, seatsAvailable, takenSeats, mySeats],
  );

  const effectiveSelectedSeats = useMemo<string[]>(() => {
    if (isSoldOut || !seatLayout || !seatsLoaded) {
      return [];
    }
    if (hasUserAdjustedSeats) {
      return selectedSeats
        .filter((label) => seatLayout.freeSeatLabels.includes(label))
        .slice(0, maxAllowedTickets);
    }
    const firstFree = seatLayout.freeSeatLabels[0];
    return firstFree ? [firstFree] : [];
  }, [hasUserAdjustedSeats, isSoldOut, maxAllowedTickets, seatLayout, seatsLoaded, selectedSeats]);

  const tickets = effectiveSelectedSeats.length;
  const totalInPaise = event ? tickets * event.priceInPaise : 0;

  const refreshSeats = useCallback(async (): Promise<void> => {
    if (!id) {
      return;
    }
    setIsRefreshingSeats(true);
    try {
      const seats = await getEventSeats(apiClient, id);
      setTakenSeats(seats.takenSeats);
      setMySeats(seats.mySeats);
      setSeatsLoaded(true);
      setEvent((prev) => (prev ? { ...prev, seatsAvailable: seats.seatsAvailable } : prev));
      setHasUserAdjustedSeats(false);
      setSelectedSeats([]);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.statusCode === 401) {
        return;
      }
      setLoadError(err instanceof Error ? err.message : 'Unable to load seat availability.');
    } finally {
      setIsRefreshingSeats(false);
    }
  }, [apiClient, id]);

  const refreshEventFromList = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const res = await getUpcomingEvents(apiClient);
      const found = res.events.find((item) => item.id === id) ?? null;
      setEvent(found);
      if (found) {
        await refreshSeats();
      } else {
        setSeatsLoaded(false);
        setTakenSeats([]);
        setMySeats([]);
      }
    } catch (err: unknown) {
      if (err instanceof ApiError && err.statusCode === 401) {
        return;
      }
      setLoadError(err instanceof Error ? err.message : 'Unable to load event details.');
    } finally {
      setIsLoading(false);
    }
  }, [apiClient, id, refreshSeats]);

  useEffect(() => {
    let active = true;

    const load = async (): Promise<void> => {
      try {
        let resolvedEvent = initialEvent;
        if (resolvedEvent === null) {
          const res = await getUpcomingEvents(apiClient);
          if (!active) return;
          resolvedEvent = res.events.find((item) => item.id === id) ?? null;
          setEvent(resolvedEvent);
        }

        if (!resolvedEvent) {
          setSeatsLoaded(false);
          return;
        }

        const seats = await getEventSeats(apiClient, id);
        if (!active) return;
        setTakenSeats(seats.takenSeats);
        setMySeats(seats.mySeats);
        setSeatsLoaded(true);
        setEvent((prev) => (prev ? { ...prev, seatsAvailable: seats.seatsAvailable } : prev));
        setLoadError(null);
      } catch (err: unknown) {
        if (!active) return;
        if (err instanceof ApiError && err.statusCode === 401) {
          return;
        }
        setLoadError(err instanceof Error ? err.message : 'Unable to load event details.');
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [apiClient, id, initialEvent]);

  const handleToggleSeat = (seatLabel: string): void => {
    if (isSoldOut || isBooking) {
      return;
    }
    setHasUserAdjustedSeats(true);
    const current = effectiveSelectedSeats;
    if (current.includes(seatLabel)) {
      setSelectedSeats(current.filter((label) => label !== seatLabel));
      return;
    }
    if (current.length >= maxAllowedTickets) {
      setToastMessage(
        maxAllowedTickets === MAX_TICKETS_PER_BOOKING
          ? `You can book up to ${MAX_TICKETS_PER_BOOKING} seats at a time.`
          : `Only ${maxAllowedTickets} seats available for this event.`,
      );
      return;
    }
    setSelectedSeats([...current, seatLabel]);
  };

  const handleDecrease = (): void => {
    if (isSoldOut || isBooking || effectiveSelectedSeats.length <= 1) {
      return;
    }
    setHasUserAdjustedSeats(true);
    setSelectedSeats(effectiveSelectedSeats.slice(0, -1));
  };

  const handleIncrease = (): void => {
    if (
      isSoldOut ||
      isBooking ||
      !seatLayout ||
      effectiveSelectedSeats.length >= maxAllowedTickets
    ) {
      return;
    }
    const chosen = new Set(effectiveSelectedSeats);
    const nextFree = seatLayout.freeSeatLabels.find((label) => !chosen.has(label));
    if (!nextFree) {
      return;
    }
    setHasUserAdjustedSeats(true);
    setSelectedSeats([...effectiveSelectedSeats, nextFree]);
  };

  const handleBook = async (): Promise<void> => {
    if (!event || isSoldOut || isBooking || tickets < 1) {
      return;
    }
    setBookingError(null);
    setBookingPhase('paying');
    const seatsToBook = [...effectiveSelectedSeats];

    try {
      const result = await bookTickets(apiClient, event.id, seatsToBook.length, seatsToBook);
      setBookingPhase('printing');
      await sleep(getPrinterDelayMs());

      const ref = result.booking.id.slice(0, 8).toUpperCase();
      navigate('/tickets', {
        state: { toast: `Booked. Your ticket ref is ${ref}.` },
      });
    } catch (err: unknown) {
      setBookingPhase('idle');
      if (err instanceof ApiError) {
        if (err.statusCode === 401) {
          return;
        }
        if (err.code === 'SEAT_ALREADY_TAKEN') {
          setBookingError('One or more selected seats are already taken. Seat map refreshed.');
          void refreshSeats();
        } else if (err.code === 'SOLD_OUT') {
          setBookingError('This event is sold out.');
          void refreshEventFromList();
        } else if (err.code === 'INSUFFICIENT_SEATS') {
          setBookingError('Not enough seats remain for that ticket count. Availability refreshed.');
          void refreshEventFromList();
        } else if (err.code === 'EVENT_ALREADY_STARTED') {
          setBookingError('Booking is closed because this event has already started.');
        } else {
          setBookingError(err.message);
        }
      } else {
        setBookingError('Could not complete your booking. Please try again.');
      }
    }
  };

  if (isLoading) {
    return <SeatWaveLoader message="Checking live seats…" />;
  }

  if (loadError) {
    return (
      <div className="encore-page">
        <p>
          <Link to="/events" className="encore-focus">
            ← All events
          </Link>
        </p>
        <div className="mt-6">
          <Alert tone="error">{loadError}</Alert>
        </div>
      </div>
    );
  }

  if (!event) {
    return (
      <div className="encore-page">
        <p>
          <Link to="/events" className="encore-focus">
            ← All events
          </Link>
        </p>
        <h1 className="mt-6">Event not found</h1>
        <p className="encore-sub">
          This event may have already started or is no longer available for booking.
        </p>
        <Link to="/events" className="encore-btn encore-focus">
          Browse upcoming events
        </Link>
      </div>
    );
  }

  const meta = getCategoryMeta(event.category);
  const accentVars = { '--c': meta.accent } as CSSProperties;

  return (
    <div className="encore-page">
      {bookingPhase === 'paying' && <PaymentStampLoader message="Confirming your payment…" />}
      {bookingPhase === 'printing' && <TicketPrinterLoader message="Printing your ticket…" />}

      <p>
        <Link to="/events" className="encore-focus">
          ← All events
        </Link>
      </p>

      <div style={{ ...accentVars, marginTop: '14px' }}>
        <div className="encore-ev-hero">
          <EventArtwork category={event.category} seed={event.code || event.id} />
        </div>

        <span className="encore-tag" style={accentVars}>
          {meta.label}
        </span>
        <h1 style={{ marginTop: '8px' }}>{event.name}</h1>
        <p className="encore-sub">
          {event.venue} · {formatEventDate(event.startsAt)} ·{' '}
          {formatInrFromPaise(event.priceInPaise)} per seat · {event.seatsAvailable} seats available
          · Code {event.code}
        </p>

        {bookingError && (
          <div className="mb-5">
            <Alert tone="error">{bookingError}</Alert>
          </div>
        )}

        <div className="encore-bk">
          <div className="encore-pan">
            {isRefreshingSeats && (
              <SeatWaveLoader overlay={false} message="Refreshing live seats…" />
            )}
            <div className="encore-stg">
              <StageDiagram category={event.category} />
            </div>
            <SeatMap
              seatsAvailable={event.seatsAvailable}
              takenSeats={takenSeats}
              mySeats={mySeats}
              selectedSeats={effectiveSelectedSeats}
              onToggleSeat={handleToggleSeat}
              disabled={isSoldOut || isBooking || !seatsLoaded}
            />
          </div>

          <aside className="encore-pan encore-sum">
            <h2 style={{ margin: 0 }}>Your seats</h2>

            <div className="encore-stepper" aria-label="Ticket quantity">
              <button
                type="button"
                className="encore-focus"
                aria-label="Decrease tickets"
                disabled={isSoldOut || tickets <= 1 || isBooking}
                onClick={handleDecrease}
              >
                −
              </button>
              <output aria-live="polite">{isSoldOut ? 0 : tickets}</output>
              <button
                type="button"
                className="encore-focus"
                aria-label="Increase tickets"
                disabled={isSoldOut || tickets >= maxAllowedTickets || isBooking}
                onClick={handleIncrease}
              >
                +
              </button>
            </div>

            {isSoldOut ? (
              <p className="encore-mt">Currently sold out — check back later for released seats.</p>
            ) : tickets > 0 ? (
              <>
                <div className="encore-row">
                  <span>{[...effectiveSelectedSeats].sort().join(', ')}</span>
                  <span>
                    {tickets} × {formatInrFromPaise(event.priceInPaise)}
                  </span>
                </div>

                <div className="encore-hold">
                  Pick up to {MAX_TICKETS_PER_BOOKING} seats. Seats are reserved atomically when you
                  confirm.
                </div>

                <div className="encore-row">
                  <span>Total</span>
                  <span className="encore-tot">{formatInrFromPaise(totalInPaise)}</span>
                </div>
              </>
            ) : (
              <p className="encore-mt">
                Pick up to {maxAllowedTickets} seats on the map to continue.
              </p>
            )}

            <button
              type="button"
              className={`encore-btn encore-btn-ticket${isBooking ? ' is-busy' : ''} encore-focus`}
              disabled={isSoldOut || tickets < 1 || isBooking}
              onClick={() => void handleBook()}
            >
              {isSoldOut
                ? 'Sold out'
                : bookingPhase === 'paying'
                  ? 'Confirming…'
                  : bookingPhase === 'printing'
                    ? 'Printing…'
                    : tickets < 1
                      ? 'Choose seats'
                      : `Book ${tickets} ${tickets === 1 ? 'ticket' : 'tickets'}`}
            </button>

            <p className="encore-pol">
              You can cancel a confirmed booking anytime before the event starts from My tickets.
              Cancelled seats are returned to availability immediately.
            </p>
          </aside>
        </div>
      </div>

      <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />
    </div>
  );
};
