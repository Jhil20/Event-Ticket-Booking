import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { ApiClient } from '../api/apiClient';
import { cancelBooking, getMyBookings, type MyBookingItem } from '../api/bookingsApi';
import { ApiError } from '../api/errors';
import { Alert } from '../components/Alert';
import { BookingStubCard } from '../components/BookingStubCard';
import { QrAssemblingLoader, TearRefundLoader } from '../components/EncoreLoaders';
import { Toast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { groupBookings } from '../utils/bookingGrouping';

type TicketTab = 'upcoming' | 'past' | 'cancelled';

interface TicketsLocationState {
  toast?: string;
}

const isTicketsLocationState = (value: unknown): value is TicketsLocationState =>
  typeof value === 'object' && value !== null;

/**
 * Customer bookings screen matching the Encore paper-stub design and powered by
 * GET /api/bookings/me and POST /api/bookings/:id/cancel.
 */
export const MyTicketsPage = (): JSX.Element => {
  useDocumentTitle('Encore: my tickets');
  const { apiFetch } = useAuth();
  const location = useLocation();

  const apiClient = useMemo<ApiClient>(
    () => ({
      request: apiFetch,
      resetUnauthorizedGuard: () => {},
      setOnUnauthorized: () => {},
    }),
    [apiFetch],
  );

  const initialToast =
    isTicketsLocationState(location.state) && typeof location.state.toast === 'string'
      ? location.state.toast
      : null;

  const [bookings, setBookings] = useState<MyBookingItem[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [limit, setLimit] = useState(500);
  const [activeTab, setActiveTab] = useState<TicketTab>('upcoming');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(initialToast);

  const loadBookings = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const result = await getMyBookings(apiClient);
      setBookings(result.bookings);
      setTruncated(result.truncated);
      setLimit(result.limit);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.statusCode === 401) {
        return;
      }
      setErrorMessage(err instanceof Error ? err.message : 'Could not load your bookings.');
    } finally {
      setIsLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    let active = true;
    getMyBookings(apiClient)
      .then((result) => {
        if (!active) return;
        setBookings(result.bookings);
        setTruncated(result.truncated);
        setLimit(result.limit);
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof ApiError && err.statusCode === 401) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : 'Could not load your bookings.');
      })
      .finally(() => {
        if (active) {
          setIsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [apiClient]);

  const grouped = useMemo(() => groupBookings(bookings), [bookings]);

  const tabItems: Array<{ key: TicketTab; label: string; count: number }> = [
    { key: 'upcoming', label: 'Upcoming', count: grouped.upcoming.length },
    { key: 'past', label: 'Past', count: grouped.past.length },
    { key: 'cancelled', label: 'Cancelled', count: grouped.cancelled.length },
  ];

  const activeBookings = grouped[activeTab];

  const handleConfirmCancel = async (bookingId: string): Promise<void> => {
    setCancellingId(bookingId);
    setErrorMessage(null);
    try {
      const result = await cancelBooking(apiClient, bookingId);
      setBookings((prev) =>
        prev.map((item) => (item.id === result.booking.id ? result.booking : item)),
      );
      setConfirmingId(null);
      setActiveTab('cancelled');
      setToastMessage('Booking cancelled. Seats have been released.');
    } catch (err: unknown) {
      if (err instanceof ApiError && err.statusCode === 401) {
        return;
      }
      setErrorMessage(err instanceof Error ? err.message : 'Could not cancel booking.');
      void loadBookings();
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div className="encore-page">
      <h1>My tickets</h1>
      <p className="encore-sub">
        Show your booking reference at entry. Cancel here if plans change.
      </p>

      {errorMessage && (
        <div className="mb-5">
          <Alert tone="error">{errorMessage}</Alert>
        </div>
      )}

      {truncated && (
        <div className="mb-5">
          <Alert tone="info">Showing your most recent {limit} bookings.</Alert>
        </div>
      )}

      <div className="encore-tabs" role="tablist" aria-label="Booking categories">
        {tabItems.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            className="encore-focus"
            aria-selected={activeTab === tab.key}
            onClick={() => {
              setActiveTab(tab.key);
              setConfirmingId(null);
            }}
          >
            {tab.label} ({tab.count})
          </button>
        ))}
      </div>

      {cancellingId !== null && <TearRefundLoader showCoin message="Cancelling and refunding…" />}

      {isLoading ? (
        <QrAssemblingLoader overlay={false} message="Loading your tickets…" />
      ) : activeBookings.length === 0 ? (
        <p className="encore-empty">
          {activeTab === 'upcoming' ? (
            <>
              No upcoming tickets.{' '}
              <Link to="/events" className="encore-focus underline">
                Browse events
              </Link>
            </>
          ) : (
            'Nothing here yet.'
          )}
        </p>
      ) : (
        <div className="encore-tix">
          {activeBookings.map((booking) => (
            <BookingStubCard
              key={booking.id}
              booking={booking}
              isConfirmingCancel={confirmingId === booking.id}
              isCancelling={cancellingId === booking.id}
              onRequestCancel={(id) => setConfirmingId(id)}
              onDismissCancel={() => setConfirmingId(null)}
              onConfirmCancel={(id) => void handleConfirmCancel(id)}
            />
          ))}
        </div>
      )}

      <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />
    </div>
  );
};
