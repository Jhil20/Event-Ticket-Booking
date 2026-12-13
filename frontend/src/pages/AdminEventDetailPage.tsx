import { useEffect, useState, type FormEvent, type JSX } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { addEventSeats, deleteEvent } from '../api/adminEventsApi';
import { ApiError } from '../api/errors';
import {
  getEventSeats,
  getUpcomingEvents,
  type EventSeatsResponse,
  type PublicEvent,
} from '../api/eventsApi';
import { AdminDeletePanel } from '../components/AdminDeletePanel';
import { Alert } from '../components/Alert';
import {
  PerforatedProgressLoader,
  SeatWaveLoader,
  TearRefundLoader,
} from '../components/EncoreLoaders';
import { EventArtwork } from '../components/EventArtwork';
import { SeatMap } from '../components/SeatMap';
import { StageDiagram } from '../components/StageDiagram';
import { Toast } from '../components/Toast';
import { useApiClient } from '../hooks/useApiClient';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { getCategoryMeta } from '../utils/categoryTheme';
import { formatEventDate, formatInrFromPaise } from '../utils/formatters';

interface AdminDetailLocationState {
  event?: PublicEvent;
  toastMessage?: string;
}

const MAX_ADD_SEATS = 10_000;

/**
 * Admin event management view replicating Encore Admin_ events.html `#event/:id`
 * with live seat occupancy map, atomic Add Seats control, and inline delete panel.
 */
export const AdminEventDetailPage = (): JSX.Element => {
  const { id = '' } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const apiClient = useApiClient();

  const routeState = (location.state as AdminDetailLocationState | null) ?? null;
  const routeEvent = routeState?.event;

  const [event, setEvent] = useState<PublicEvent | null>(routeEvent ?? null);
  const [seatsData, setSeatsData] = useState<EventSeatsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [seatsToAdd, setSeatsToAdd] = useState('10');
  const [addSeatsError, setAddSeatsError] = useState<string | null>(null);
  const [isAddingSeats, setIsAddingSeats] = useState(false);

  const [showDeletePanel, setShowDeletePanel] = useState(false);
  const [deleteConflictError, setDeleteConflictError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [toastMessage, setToastMessage] = useState<string | null>(routeState?.toastMessage ?? null);

  useDocumentTitle(event ? `Encore Admin: ${event.name}` : 'Encore Admin: event');

  useEffect(() => {
    let cancelled = false;

    const load = async (): Promise<void> => {
      try {
        let resolvedEvent = routeEvent ?? null;
        if (!resolvedEvent || resolvedEvent.id !== id) {
          const listRes = await getUpcomingEvents(apiClient);
          resolvedEvent = listRes.events.find((item) => item.id === id) ?? null;
        }

        if (cancelled) return;

        if (!resolvedEvent) {
          setEvent(null);
          setSeatsData(null);
          setLoadError('Event not found.');
          return;
        }

        setEvent(resolvedEvent);
        setLoadError(null);
        const seatsRes = await getEventSeats(apiClient, resolvedEvent.id);
        if (!cancelled) {
          setSeatsData(seatsRes);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load event details.');
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [apiClient, id, routeEvent]);

  const handleAddSeats = async (ev: FormEvent<HTMLFormElement>): Promise<void> => {
    ev.preventDefault();
    if (!event) return;

    const parsed = Number.parseInt(seatsToAdd, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_ADD_SEATS) {
      setAddSeatsError(
        `Enter a whole number between 1 and ${MAX_ADD_SEATS.toLocaleString('en-IN')}.`,
      );
      return;
    }

    setAddSeatsError(null);
    setIsAddingSeats(true);
    try {
      const updated = await addEventSeats(apiClient, event.id, parsed);
      setEvent((prev) => (prev ? { ...prev, seatsAvailable: updated.seatsAvailable } : prev));
      const refreshedSeats = await getEventSeats(apiClient, event.id);
      setSeatsData(refreshedSeats);
      setToastMessage(`Added ${parsed} ${parsed === 1 ? 'seat' : 'seats'} to “${updated.name}”.`);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setAddSeatsError(err.message);
      } else {
        setAddSeatsError(err instanceof Error ? err.message : 'Unable to add seats.');
      }
    } finally {
      setIsAddingSeats(false);
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!event) return;
    setIsDeleting(true);
    setDeleteConflictError(null);
    try {
      await deleteEvent(apiClient, event.id);
      navigate('/admin', { replace: true });
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'EVENT_HAS_BOOKINGS') {
        setDeleteConflictError(`“${event.name}” has existing bookings and cannot be deleted.`);
      } else {
        setDeleteConflictError(err instanceof Error ? err.message : 'Unable to delete event.');
      }
      setIsDeleting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="encore-admin-main">
        <SeatWaveLoader message="Checking live seats…" />
      </div>
    );
  }

  if (loadError || !event) {
    return (
      <div className="encore-admin-main">
        <p className="mb-4">
          <Link to="/admin" className="encore-focus hover:underline">
            ← All events
          </Link>
        </p>
        <Alert tone="error">{loadError ?? 'Event not found.'}</Alert>
      </div>
    );
  }

  const meta = getCategoryMeta(event.category);
  const takenSeats = seatsData?.takenSeats ?? [];
  const mySeats = seatsData?.mySeats ?? [];
  const bookedCount = takenSeats.length + mySeats.length;
  const freeSeats = seatsData?.seatsAvailable ?? event.seatsAvailable;
  const capacity = bookedCount + freeSeats;
  const isSoldOut = freeSeats <= 0;

  return (
    <div className="encore-admin-main">
      {isDeleting && <TearRefundLoader showCoin={false} message="Deleting event…" />}
      <p>
        <Link to="/admin" className="encore-focus hover:underline">
          ← All events
        </Link>
      </p>

      <div className="encore-admin-hero">
        <EventArtwork category={event.category} seed={event.code || event.id} />
      </div>

      <div className="encore-admin-top">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="encore-tag" style={{ ['--c' as string]: meta.accent }}>
              {meta.label}
            </span>
            <span className={`encore-admin-pill ${isSoldOut ? 'is-hot' : 'is-ok'}`}>
              {isSoldOut ? 'Sold out' : 'On sale'}
            </span>
          </div>
          <h1 className="encore-admin-h1 mt-2">{event.name}</h1>
          <p className="encore-admin-sub">
            {event.code} · {event.venue} · {formatEventDate(event.startsAt)} ·{' '}
            {formatInrFromPaise(event.priceInPaise)} per seat
          </p>
        </div>

        <div className="encore-admin-ac">
          <Link
            to={`/admin/events/${event.id}/edit`}
            state={{ event }}
            className="encore-focus encore-admin-btn"
          >
            Edit event
          </Link>
          <button
            type="button"
            aria-label="Delete"
            className="encore-focus encore-admin-btn is-ghost"
            onClick={() => {
              setShowDeletePanel(true);
              setDeleteConflictError(null);
            }}
          >
            Delete
          </button>
        </div>
      </div>

      {showDeletePanel && (
        <div className="mb-6">
          <AdminDeletePanel
            eventName={event.name}
            bookedCount={bookedCount}
            conflictError={deleteConflictError}
            isDeleting={isDeleting}
            onConfirmDelete={() => void handleConfirmDelete()}
            onCancel={() => {
              setShowDeletePanel(false);
              setDeleteConflictError(null);
            }}
          />
        </div>
      )}

      <div className="encore-admin-stats encore-admin-sec">
        <div className="encore-admin-st">
          <small>Seats booked</small>
          <b>{bookedCount}</b>
        </div>
        <div className="encore-admin-st">
          <small>Seats free</small>
          <b>{freeSeats}</b>
        </div>
        <div className="encore-admin-st">
          <small>Capacity</small>
          <b>{capacity}</b>
        </div>
        <div className="encore-admin-st">
          <small>Ticket price</small>
          <b>{formatInrFromPaise(event.priceInPaise)}</b>
        </div>
      </div>

      <div className="encore-pan" style={{ ['--c' as string]: meta.accent }}>
        <h2 className="encore-admin-h2">Seat map</h2>
        <div className="encore-stg">
          <StageDiagram category={event.category} />
        </div>
        <SeatMap
          seatsAvailable={freeSeats}
          takenSeats={takenSeats}
          mySeats={mySeats}
          selectedSeats={[]}
          onToggleSeat={() => {}}
          disabled
          legendMode="admin"
        />
      </div>

      <div className="encore-pan encore-admin-sec">
        <h2 className="encore-admin-h2">Add seats</h2>
        <p className="encore-admin-sub" style={{ marginTop: 0, marginBottom: '14px' }}>
          Atomically increase seat capacity for this upcoming event (1 to 10,000 seats per request).
        </p>
        <form onSubmit={(e) => void handleAddSeats(e)} className="flex flex-wrap items-end gap-3">
          <div className="encore-admin-f" style={{ minWidth: '220px' }}>
            <label htmlFor="add-seats-input">Seats to add</label>
            <input
              id="add-seats-input"
              type="number"
              min={1}
              max={MAX_ADD_SEATS}
              className="encore-focus encore-admin-in"
              value={seatsToAdd}
              onChange={(e) => setSeatsToAdd(e.target.value)}
              aria-invalid={Boolean(addSeatsError)}
            />
          </div>
          <button
            type="submit"
            disabled={isAddingSeats}
            className={`encore-focus encore-admin-btn encore-btn-ticket${isAddingSeats ? ' is-busy' : ''}`}
            style={{ height: '46px' }}
          >
            {isAddingSeats ? 'Adding...' : 'Add seats'}
          </button>
        </form>
        {isAddingSeats && <PerforatedProgressLoader inline decorative />}
        {addSeatsError && (
          <div className="encore-admin-msg" aria-live="polite">
            {addSeatsError}
          </div>
        )}
      </div>

      <div className="encore-admin-sec">
        <h2 className="encore-admin-h2">Bookings ({bookedCount} seats reserved)</h2>
        <div className="encore-pan">
          <p className="text-sm text-[#a79fb6]">
            {bookedCount === 0
              ? 'No bookings yet. This event can be deleted.'
              : `${bookedCount} ${bookedCount === 1 ? 'seat is' : 'seats are'} currently reserved. Individual customer booking records are private to each user’s account.`}
          </p>
        </div>
      </div>

      {toastMessage && <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />}
    </div>
  );
};
