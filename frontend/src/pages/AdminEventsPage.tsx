import { Fragment, useEffect, useRef, useState, type JSX } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { deleteEvent } from '../api/adminEventsApi';
import { ApiError } from '../api/errors';
import {
  getPaginatedEvents,
  type EventAvailabilityStatus,
  type EventPaginationMeta,
  type EventStatsSummary,
  type PublicEvent,
} from '../api/eventsApi';
import { AdminDeletePanel } from '../components/AdminDeletePanel';
import { Alert } from '../components/Alert';
import {
  GateScannerLoader,
  PerforatedProgressLoader,
  TearRefundLoader,
  TicketSkeletonLoader,
} from '../components/EncoreLoaders';
import { EventArtwork } from '../components/EventArtwork';
import { PageSizeSelector, PaginationBar } from '../components/PaginationBar';
import { Toast } from '../components/Toast';
import { useApiClient } from '../hooks/useApiClient';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { EVENT_CATEGORIES, getCategoryMeta, type EventCategory } from '../utils/categoryTheme';
import { formatEventDate, formatInrFromPaise } from '../utils/formatters';
import {
  DEFAULT_PAGE_SIZE,
  parsePageLimitParam,
  parsePositivePageParam,
} from '../utils/pagination';

const SEARCH_DEBOUNCE_MS = 180;

/**
 * Admin events management dashboard powered by backend pagination (GET /api/events/paginated)
 * with DB-computed summary stats, filtering, inline deletion, and no duplicate page-top Add button.
 */
export const AdminEventsPage = (): JSX.Element => {
  useDocumentTitle('Encore Admin: events');
  const apiClient = useApiClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const page = parsePositivePageParam(searchParams.get('page'));
  const limit = parsePageLimitParam(searchParams.get('limit'));

  const [events, setEvents] = useState<PublicEvent[]>([]);
  const [pagination, setPagination] = useState<EventPaginationMeta>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    totalItems: 0,
    totalPages: 1,
    hasNextPage: false,
    hasPreviousPage: false,
  });
  const [stats, setStats] = useState<EventStatsSummary>({
    totalEvents: 0,
    onSaleCount: 0,
    soldOutCount: 0,
    totalSeatsAvailable: 0,
  });
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [fetchKind, setFetchKind] = useState<'initial' | 'search' | 'page' | 'refresh'>('initial');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [searchText, setSearchText] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<EventCategory | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<EventAvailabilityStatus>('all');

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [deleteConflictError, setDeleteConflictError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const prevSearchRef = useRef(searchText);
  const prevFiltersRef = useRef({ categoryFilter, statusFilter, reloadTick });
  const hasFetchedOnceRef = useRef(false);

  const updateUrlPagination = (nextPage: number, nextLimit: number): void => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (nextPage <= 1) {
          next.delete('page');
        } else {
          next.set('page', String(nextPage));
        }
        if (nextLimit === DEFAULT_PAGE_SIZE) {
          next.delete('limit');
        } else {
          next.set('limit', String(nextLimit));
        }
        return next;
      },
      { replace: true },
    );
  };

  useEffect(() => {
    const searchChanged = prevSearchRef.current !== searchText;
    const prevMeta = prevFiltersRef.current;
    const filterChanged =
      searchChanged ||
      prevMeta.categoryFilter !== categoryFilter ||
      prevMeta.statusFilter !== statusFilter;
    const reloadChanged = prevMeta.reloadTick !== reloadTick;
    prevSearchRef.current = searchText;
    prevFiltersRef.current = { categoryFilter, statusFilter, reloadTick };
    const delayMs = searchChanged ? SEARCH_DEBOUNCE_MS : 0;

    const nextKind: 'initial' | 'search' | 'page' | 'refresh' = !hasFetchedOnceRef.current
      ? 'initial'
      : reloadChanged
        ? 'refresh'
        : filterChanged
          ? 'search'
          : 'page';

    let cancelled = false;
    const fetchPage = (): void => {
      hasFetchedOnceRef.current = true;
      setFetchKind(nextKind);
      setIsLoading(true);
      getPaginatedEvents(apiClient, {
        page,
        limit,
        q: searchText,
        category: categoryFilter,
        status: statusFilter,
      })
        .then((response) => {
          if (cancelled) return;
          if (page > response.pagination.totalPages) {
            updateUrlPagination(response.pagination.totalPages, limit);
            return;
          }
          setEvents(response.events);
          setPagination(response.pagination);
          setStats(response.stats);
          setLoadError(null);
          setHasLoadedOnce(true);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setLoadError(err instanceof Error ? err.message : 'Unable to load events.');
          setHasLoadedOnce(true);
        })
        .finally(() => {
          if (!cancelled) {
            setIsLoading(false);
          }
        });
    };

    if (delayMs === 0) {
      fetchPage();
      return () => {
        cancelled = true;
      };
    }

    const timer = window.setTimeout(fetchPage, delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiClient, categoryFilter, limit, page, reloadTick, searchText, statusFilter]);

  const handleConfirmDelete = async (event: PublicEvent): Promise<void> => {
    setIsDeleting(true);
    setDeleteConflictError(null);
    try {
      await deleteEvent(apiClient, event.id);
      setEvents((prev) => prev.filter((item) => item.id !== event.id));
      setDeleteTargetId(null);
      setToastMessage(`“${event.name}” was deleted.`);
      if (events.length <= 1 && page > 1) {
        updateUrlPagination(page - 1, limit);
      } else {
        setReloadTick((tick) => tick + 1);
      }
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

  const handlePageChange = (nextPage: number): void => {
    if (nextPage < 1 || nextPage > pagination.totalPages || nextPage === page) return;
    updateUrlPagination(nextPage, limit);
    if (typeof tableContainerRef.current?.scrollIntoView === 'function') {
      tableContainerRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleLimitChange = (nextLimit: number): void => {
    updateUrlPagination(1, nextLimit);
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
      </div>

      <div className="encore-admin-stats">
        <div className="encore-admin-st">
          <small>Upcoming events</small>
          <b>{stats.totalEvents}</b>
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
            onChange={(e) => {
              setSearchText(e.target.value);
              if (page !== 1) updateUrlPagination(1, limit);
            }}
            placeholder="Search by event name, code, or venue"
            aria-label="Search events"
          />
        </div>

        <select
          aria-label="Category"
          className="encore-focus encore-admin-select"
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value as EventCategory | 'all');
            if (page !== 1) updateUrlPagination(1, limit);
          }}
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
          onChange={(e) => {
            setStatusFilter(e.target.value as EventAvailabilityStatus);
            if (page !== 1) updateUrlPagination(1, limit);
          }}
        >
          <option value="all">All statuses</option>
          <option value="on-sale">On sale</option>
          <option value="sold-out">Sold out</option>
        </select>
      </div>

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

      {isDeleting && <TearRefundLoader showCoin={false} message="Deleting event…" />}

      {isLoading && !hasLoadedOnce ? (
        <TicketSkeletonLoader variant="table" count={limit} label="Loading admin events…" />
      ) : (
        <>
          <div className="encore-cnt" ref={tableContainerRef}>
            <span>
              {pagination.totalItems} {pagination.totalItems === 1 ? 'event' : 'events'}
              {pagination.totalPages > 1
                ? ` · Page ${pagination.page} of ${pagination.totalPages}`
                : ''}
            </span>
            <PageSizeSelector limit={limit} onLimitChange={handleLimitChange} />
          </div>

          {isLoading && fetchKind === 'page' && (
            <PerforatedProgressLoader inline message="Loading page…" />
          )}

          {isLoading && fetchKind === 'search' && <GateScannerLoader message="Searching events…" />}

          <div
            className={`encore-pan encore-admin-tw${isLoading ? ' is-loading' : ''}`}
            aria-busy={isLoading}
          >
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
                {events.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="encore-admin-empty">
                      {stats.totalEvents === 0
                        ? 'No upcoming events yet. Use Add event in the header to create one.'
                        : 'No events match. Try a different search or filter.'}
                    </td>
                  </tr>
                ) : (
                  events.map((event) => {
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

          <PaginationBar
            page={pagination.page}
            limit={pagination.limit}
            totalItems={pagination.totalItems}
            totalPages={pagination.totalPages}
            onPageChange={handlePageChange}
          />
        </>
      )}

      {toastMessage && <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />}
    </div>
  );
};
