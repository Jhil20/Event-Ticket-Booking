import { Fragment, useEffect, useMemo, useState, type JSX } from 'react';
import { Link } from 'react-router-dom';
import { deleteEvent } from '../api/adminEventsApi';
import { ApiError } from '../api/errors';
import { getUpcomingEvents, type PublicEvent } from '../api/eventsApi';
import { AdminDeletePanel } from '../components/AdminDeletePanel';
import { Alert } from '../components/Alert';
import { EventArtwork } from '../components/EventArtwork';
import { TicketPrinterLoader } from '../components/TicketPrinterLoader';
import { Toast } from '../components/Toast';
import { useApiClient } from '../hooks/useApiClient';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { EVENT_CATEGORIES, getCategoryMeta, type EventCategory } from '../utils/categoryTheme';
import { formatEventDate, formatInrFromPaise } from '../utils/formatters';

type StatusFilter = 'all' | 'on-sale' | 'sold-out';

/**
 * Admin events management dashboard replicating Encore Admin_ events.html
 * with real backend listing, filtering, and inline deletion.
 */
export const AdminEventsPage = (): JSX.Element => {
  useDocumentTitle('Encore Admin: events');
  const apiClient = useApiClient();

  const [events, setEvents] = useState<PublicEvent[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [limit, setLimit] = useState(500);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [searchText, setSearchText] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<EventCategory | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [deleteConflictError, setDeleteConflictError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    getUpcomingEvents(apiClient)
      .then((response) => {
        if (cancelled) return;
        setEvents(response.events);
        setTruncated(response.truncated);
        setLimit(response.limit);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load events.');
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [apiClient, reloadTick]);

  const filteredEvents = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    return [...events]
      .filter((event) => {
        if (query.length > 0) {
          const haystack = `${event.name} ${event.code} ${event.venue}`.toLowerCase();
          if (!haystack.includes(query)) {
            return false;
          }
        }
        if (categoryFilter !== 'all' && event.category !== categoryFilter) {
          return false;
        }
        if (statusFilter === 'on-sale' && event.seatsAvailable <= 0) {
          return false;
        }
        if (statusFilter === 'sold-out' && event.seatsAvailable > 0) {
          return false;
        }
        return true;
      })
      .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
  }, [events, searchText, categoryFilter, statusFilter]);

  const stats = useMemo(() => {
    const onSaleCount = events.filter((event) => event.seatsAvailable > 0).length;
    const soldOutCount = events.filter((event) => event.seatsAvailable === 0).length;
    const totalSeatsAvailable = events.reduce((sum, event) => sum + event.seatsAvailable, 0);
    return {
      total: events.length,
      onSaleCount,
      soldOutCount,
      totalSeatsAvailable,
    };
  }, [events]);

  const handleConfirmDelete = async (event: PublicEvent): Promise<void> => {
    setIsDeleting(true);
    setDeleteConflictError(null);
    try {
      await deleteEvent(apiClient, event.id);
      setEvents((prev) => prev.filter((item) => item.id !== event.id));
      setDeleteTargetId(null);
      setToastMessage(`“${event.name}” was deleted.`);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'EVENT_HAS_BOOKINGS') {
        setDeleteConflictError(
          `“${event.name}” has existing bookings. Events with bookings cannot be deleted.`,
        );
      } else {
        setDeleteConflictError(err instanceof Error ? err.message : 'Unable to delete event.');
      }
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="encore-admin-main">
      <div className="encore-admin-top">
        <div>
          <h1 className="encore-admin-h1">
            <span className="sr-only">Admin Dashboard: </span>Events
          </h1>
          <p className="encore-admin-sub">Search, open, and manage every upcoming event.</p>
        </div>
        <Link to="/admin/new" className="encore-focus encore-admin-btn">
          Add event
        </Link>
      </div>

      <div className="encore-admin-stats">
        <div className="encore-admin-st">
          <small>Upcoming events</small>
          <b>{stats.total}</b>
        </div>
        <div className="encore-admin-st">
          <small>On sale</small>
          <b>{stats.onSaleCount}</b>
        </div>
        <div className="encore-admin-st">
          <small>Sold out</small>
          <b>{stats.soldOutCount}</b>
        </div>
        <div className="encore-admin-st">
          <small>Seats available</small>
          <b>{stats.totalSeatsAvailable.toLocaleString('en-IN')}</b>
        </div>
      </div>

      <div className="encore-admin-tool">
        <div className="encore-srch" style={{ flex: '1 1 280px' }}>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-4-4" />
          </svg>
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search by event name, code, or venue"
            aria-label="Search events"
          />
        </div>

        <select
          aria-label="Category"
          className="encore-focus encore-admin-select"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as EventCategory | 'all')}
        >
          <option value="all">All categories</option>
          {EVENT_CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {getCategoryMeta(category).label}
            </option>
          ))}
        </select>

        <select
          aria-label="Status"
          className="encore-focus encore-admin-select"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
        >
          <option value="all">All statuses</option>
          <option value="on-sale">On sale</option>
          <option value="sold-out">Sold out</option>
        </select>
      </div>

      {truncated && (
        <div className="mb-4">
          <Alert tone="info">
            Showing the first {limit} upcoming events. Use search to narrow results.
          </Alert>
        </div>
      )}

      {loadError && (
        <div className="mb-4">
          <Alert tone="error">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>{loadError}</span>
              <button
                type="button"
                className="encore-focus encore-admin-btn is-ghost is-sm"
                onClick={() => {
                  setIsLoading(true);
                  setLoadError(null);
                  setReloadTick((tick) => tick + 1);
                }}
              >
                Retry
              </button>
            </div>
          </Alert>
        </div>
      )}

      {isLoading ? (
        <TicketPrinterLoader message="Loading admin events..." />
      ) : (
        <>
          <p className="encore-admin-sub" style={{ margin: '0 0 10px' }}>
            {filteredEvents.length} {filteredEvents.length === 1 ? 'event' : 'events'}
          </p>

          <div className="encore-pan encore-admin-tw">
            <table className="encore-admin-table">
              <thead>
                <tr>
                  <th>
                    <span className="sr-only">Artwork</span>
                  </th>
                  <th>Event</th>
                  <th>Date and venue</th>
                  <th>Seats available</th>
                  <th>Price</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="encore-admin-empty">
                      {events.length === 0
                        ? 'No upcoming events yet. Add your first event to start selling.'
                        : 'No events match. Try a different search or filter.'}
                    </td>
                  </tr>
                ) : (
                  filteredEvents.map((event) => {
                    const meta = getCategoryMeta(event.category);
                    const isSoldOut = event.seatsAvailable <= 0;
                    const isDeletingThis = deleteTargetId === event.id;

                    return (
                      <Fragment key={event.id}>
                        <tr>
                          <td>
                            <div className="encore-admin-th">
                              <EventArtwork
                                category={event.category}
                                seed={event.code || event.id}
                              />
                            </div>
                          </td>
                          <td>
                            <b>{event.name}</b>
                            <small>
                              {event.code} · {meta.label}
                            </small>
                          </td>
                          <td>
                            {formatEventDate(event.startsAt)}
                            <small>{event.venue}</small>
                          </td>
                          <td>
                            <b>{event.seatsAvailable.toLocaleString('en-IN')}</b>
                            <small>{isSoldOut ? 'None left' : 'Available'}</small>
                          </td>
                          <td>{formatInrFromPaise(event.priceInPaise)}</td>
                          <td>
                            <span className={`encore-admin-pill ${isSoldOut ? 'is-hot' : 'is-ok'}`}>
                              {isSoldOut ? 'Sold out' : 'On sale'}
                            </span>
                          </td>
                          <td>
                            <div className="encore-admin-ac">
                              <Link
                                to={`/admin/events/${event.id}`}
                                state={{ event }}
                                className="encore-focus encore-admin-btn is-ghost is-sm"
                              >
                                Manage
                              </Link>
                              <Link
                                to={`/admin/events/${event.id}/edit`}
                                state={{ event }}
                                className="encore-focus encore-admin-btn is-ghost is-sm"
                              >
                                Edit
                              </Link>
                              <button
                                type="button"
                                aria-label={`Delete ${event.name}`}
                                className="encore-focus encore-admin-btn is-ghost is-sm"
                                onClick={() => {
                                  setDeleteTargetId(event.id);
                                  setDeleteConflictError(null);
                                }}
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isDeletingThis && (
                          <tr>
                            <td colSpan={7}>
                              <AdminDeletePanel
                                eventName={event.name}
                                conflictError={deleteConflictError}
                                isDeleting={isDeleting}
                                onConfirmDelete={() => void handleConfirmDelete(event)}
                                onCancel={() => {
                                  setDeleteTargetId(null);
                                  setDeleteConflictError(null);
                                }}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {toastMessage && <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />}
    </div>
  );
};
