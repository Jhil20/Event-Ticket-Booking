import { useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ApiClient } from '../api/apiClient';
import { ApiError } from '../api/errors';
import {
  EMPTY_EVENT_FILTERS,
  getPaginatedEvents,
  type EventPaginationMeta,
  type EventSearchFilters,
  type PublicEvent,
} from '../api/eventsApi';
import { Alert } from '../components/Alert';
import {
  GateScannerLoader,
  PerforatedProgressLoader,
  TicketSkeletonLoader,
} from '../components/EncoreLoaders';
import { EventArtwork } from '../components/EventArtwork';
import { PageSizeSelector, PaginationBar } from '../components/PaginationBar';
import { useAuth } from '../hooks/useAuth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { EVENT_CATEGORIES, getCategoryMeta, type EventCategory } from '../utils/categoryTheme';
import {
  formatEventDate,
  formatInrFromPaise,
  formatShortFilterDate,
  rupeesInputToPaise,
  toLocalDateInput,
} from '../utils/formatters';
import {
  DEFAULT_PAGE_SIZE,
  parsePageLimitParam,
  parsePositivePageParam,
} from '../utils/pagination';

const SEARCH_DEBOUNCE_MS = 200;

type SearchFieldMode = 'name' | 'venue';

const buildDateSummary = (from: string, to: string): string => {
  if (!from && !to) return 'Any date';
  return `${from ? formatShortFilterDate(from) : 'Any'} to ${to ? formatShortFilterDate(to) : 'Any'}`;
};

const buildPriceSummary = (minRupees: string, maxRupees: string): string => {
  if (!minRupees.trim() && !maxRupees.trim()) return 'Any price';
  const minPaise = rupeesInputToPaise(minRupees) ?? 0;
  const maxPaise = rupeesInputToPaise(maxRupees);
  return `${formatInrFromPaise(minPaise)} to ${maxPaise === undefined ? 'any' : formatInrFromPaise(maxPaise)}`;
};

/**
 * Customer upcoming events discovery & search view powered by backend pagination
 * (GET /api/events/paginated) with URL page/limit persistence and smart pagination bar.
 */
export const EventsPage = (): JSX.Element => {
  useDocumentTitle('Encore: events');
  const { apiFetch } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const page = parsePositivePageParam(searchParams.get('page'));
  const limit = parsePageLimitParam(searchParams.get('limit'));

  const apiClient = useMemo<ApiClient>(
    () => ({
      request: apiFetch,
      resetUnauthorizedGuard: () => {},
      setOnUnauthorized: () => {},
    }),
    [apiFetch],
  );

  const [filters, setFilters] = useState<EventSearchFilters>(EMPTY_EVENT_FILTERS);
  const [searchMode, setSearchMode] = useState<SearchFieldMode>('name');
  const [events, setEvents] = useState<PublicEvent[]>([]);
  const [pagination, setPagination] = useState<EventPaginationMeta>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    totalItems: 0,
    totalPages: 1,
    hasNextPage: false,
    hasPreviousPage: false,
  });
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [fetchKind, setFetchKind] = useState<'initial' | 'search' | 'page'>('initial');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const dateDetailsRef = useRef<HTMLDetailsElement | null>(null);
  const priceDetailsRef = useRef<HTMLDetailsElement | null>(null);
  const filterBarRef = useRef<HTMLDivElement | null>(null);
  const prevFiltersRef = useRef<EventSearchFilters>(filters);
  const hasFetchedOnceRef = useRef(false);

  const validationError = useMemo<string | null>(() => {
    if (filters.from && filters.to && filters.from > filters.to) {
      return 'Start date must not be after end date.';
    }
    const minP = rupeesInputToPaise(filters.minPriceRupees);
    const maxP = rupeesInputToPaise(filters.maxPriceRupees);
    if (filters.minPriceRupees.trim() !== '' && minP === undefined) {
      return 'Minimum price must be a non-negative amount.';
    }
    if (filters.maxPriceRupees.trim() !== '' && maxP === undefined) {
      return 'Maximum price must be a non-negative amount.';
    }
    if (minP !== undefined && maxP !== undefined && minP > maxP) {
      return 'Minimum price must not exceed maximum price.';
    }
    return null;
  }, [filters]);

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

  const applyFilterChange = (updater: (prev: EventSearchFilters) => EventSearchFilters): void => {
    setFilters(updater);
    if (page !== 1) {
      updateUrlPagination(1, limit);
    }
  };

  useEffect(() => {
    const onDocumentClick = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (dateDetailsRef.current?.open && target && !dateDetailsRef.current.contains(target)) {
        dateDetailsRef.current.open = false;
      }
      if (priceDetailsRef.current?.open && target && !priceDetailsRef.current.contains(target)) {
        priceDetailsRef.current.open = false;
      }
    };
    document.addEventListener('click', onDocumentClick);
    return () => {
      document.removeEventListener('click', onDocumentClick);
    };
  }, []);

  useEffect(() => {
    if (validationError) {
      return;
    }

    const filtersChanged = prevFiltersRef.current !== filters;
    prevFiltersRef.current = filters;
    const delayMs = filtersChanged ? SEARCH_DEBOUNCE_MS : 0;
    const nextKind: 'initial' | 'search' | 'page' = !hasFetchedOnceRef.current
      ? 'initial'
      : filtersChanged
        ? 'search'
        : 'page';

    let cancelled = false;
    const executeFetch = (): void => {
      hasFetchedOnceRef.current = true;
      setFetchKind(nextKind);
      setIsLoading(true);
      setErrorMessage(null);

      getPaginatedEvents(apiClient, {
        page,
        limit,
        name: filters.name,
        venue: filters.venue,
        category: filters.category,
        from: filters.from,
        to: filters.to,
        minPriceRupees: filters.minPriceRupees,
        maxPriceRupees: filters.maxPriceRupees,
      })
        .then((res) => {
          if (cancelled) return;
          if (page > res.pagination.totalPages) {
            updateUrlPagination(res.pagination.totalPages, limit);
            return;
          }
          setEvents(res.events);
          setPagination(res.pagination);
          setHasLoadedOnce(true);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          if (err instanceof ApiError && err.statusCode === 401) {
            return;
          }
          setErrorMessage(
            err instanceof Error
              ? err.message
              : 'Could not load upcoming events. Please try again.',
          );
          setHasLoadedOnce(true);
        })
        .finally(() => {
          if (!cancelled) {
            setIsLoading(false);
          }
        });
    };

    if (delayMs === 0) {
      executeFetch();
      return () => {
        cancelled = true;
      };
    }

    const timer = window.setTimeout(executeFetch, delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiClient, filters, limit, page, validationError]);

  const applyDatePreset = (days: number): void => {
    if (days <= 0) {
      applyFilterChange((prev) => ({ ...prev, from: '', to: '' }));
      return;
    }
    const start = new Date();
    const end = new Date();
    end.setDate(end.getDate() + days);
    applyFilterChange((prev) => ({
      ...prev,
      from: toLocalDateInput(start),
      to: toLocalDateInput(end),
    }));
  };

  const applyPricePreset = (min: string, max: string): void => {
    applyFilterChange((prev) => ({ ...prev, minPriceRupees: min, maxPriceRupees: max }));
  };

  const handleCategoryClick = (category: EventCategory | 'all'): void => {
    applyFilterChange((prev) => ({ ...prev, category }));
  };

  const handleClearAll = (): void => {
    applyFilterChange(() => EMPTY_EVENT_FILTERS);
    setSearchMode('name');
  };

  const handlePageChange = (nextPage: number): void => {
    if (nextPage < 1 || nextPage > pagination.totalPages || nextPage === page) return;
    updateUrlPagination(nextPage, limit);
    if (typeof filterBarRef.current?.scrollIntoView === 'function') {
      filterBarRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleLimitChange = (nextLimit: number): void => {
    updateUrlPagination(1, nextLimit);
  };

  const activeSearchValue = searchMode === 'name' ? filters.name : filters.venue;
  const activeSearchLabel = searchMode === 'name' ? 'Search by event name' : 'Search by venue';
  const activeSearchPlaceholder =
    searchMode === 'name' ? 'Search events by name' : 'Search events by venue';

  const countLabel =
    isLoading && !hasLoadedOnce
      ? 'Loading events…'
      : pagination.totalItems === 0
        ? '0 events'
        : pagination.totalPages > 1
          ? `${pagination.totalItems} ${pagination.totalItems === 1 ? 'event' : 'events'} · Page ${pagination.page} of ${pagination.totalPages}`
          : `${pagination.totalItems} ${pagination.totalItems === 1 ? 'event' : 'events'}`;

  return (
    <div className="encore-page">
      <h1>Upcoming events</h1>
      <p className="encore-sub">Find something worth leaving the house for.</p>

      <div className="encore-fb" ref={filterBarRef}>
        <div className="encore-srch">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
            style={{ flex: 'none', color: 'var(--mut)' }}
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-4-4" />
          </svg>
          <input
            type="search"
            aria-label={activeSearchLabel}
            placeholder={activeSearchPlaceholder}
            value={activeSearchValue}
            onChange={(event) => {
              const value = event.target.value;
              applyFilterChange((prev) =>
                searchMode === 'name' ? { ...prev, name: value } : { ...prev, venue: value },
              );
            }}
          />
          <div className="encore-srch-mode" role="group" aria-label="Search field">
            <button
              type="button"
              aria-pressed={searchMode === 'name'}
              onClick={() => setSearchMode('name')}
            >
              Name
            </button>
            <button
              type="button"
              aria-pressed={searchMode === 'venue'}
              onClick={() => setSearchMode('venue')}
            >
              Venue
            </button>
          </div>
          <button type="button" className="encore-x encore-focus" onClick={handleClearAll}>
            Clear all
          </button>
        </div>

        <div className="encore-frow">
          <div className="encore-chips" role="group" aria-label="Category">
            <button
              type="button"
              aria-pressed={filters.category === 'all'}
              onClick={() => handleCategoryClick('all')}
            >
              All
            </button>
            {EVENT_CATEGORIES.map((category) => {
              const meta = getCategoryMeta(category);
              return (
                <button
                  key={category}
                  type="button"
                  aria-pressed={filters.category === category}
                  onClick={() => handleCategoryClick(category)}
                >
                  <i style={{ background: meta.accent }} aria-hidden="true" />
                  {meta.label}
                </button>
              );
            })}
          </div>

          <div className="encore-dds">
            <details className="encore-dd" ref={dateDetailsRef}>
              <summary>{buildDateSummary(filters.from, filters.to)}</summary>
              <div className="encore-dp">
                <div className="encore-two">
                  <label>
                    From
                    <input
                      type="date"
                      value={filters.from}
                      onChange={(e) =>
                        applyFilterChange((prev) => ({ ...prev, from: e.target.value }))
                      }
                    />
                  </label>
                  <label>
                    To
                    <input
                      type="date"
                      value={filters.to}
                      onChange={(e) =>
                        applyFilterChange((prev) => ({ ...prev, to: e.target.value }))
                      }
                    />
                  </label>
                </div>
                <div className="encore-pre">
                  <button type="button" onClick={() => applyDatePreset(7)}>
                    Next 7 days
                  </button>
                  <button type="button" onClick={() => applyDatePreset(30)}>
                    Next 30 days
                  </button>
                  <button type="button" onClick={() => applyDatePreset(0)}>
                    Any date
                  </button>
                </div>
              </div>
            </details>

            <details className="encore-dd" ref={priceDetailsRef}>
              <summary>{buildPriceSummary(filters.minPriceRupees, filters.maxPriceRupees)}</summary>
              <div className="encore-dp">
                <div className="encore-two">
                  <label>
                    Min (₹)
                    <input
                      type="number"
                      min="0"
                      placeholder="0"
                      value={filters.minPriceRupees}
                      onChange={(e) =>
                        applyFilterChange((prev) => ({ ...prev, minPriceRupees: e.target.value }))
                      }
                    />
                  </label>
                  <label>
                    Max (₹)
                    <input
                      type="number"
                      min="0"
                      placeholder="Any"
                      value={filters.maxPriceRupees}
                      onChange={(e) =>
                        applyFilterChange((prev) => ({ ...prev, maxPriceRupees: e.target.value }))
                      }
                    />
                  </label>
                </div>
                <div className="encore-pre">
                  <button type="button" onClick={() => applyPricePreset('0', '500')}>
                    Under ₹500
                  </button>
                  <button type="button" onClick={() => applyPricePreset('500', '1500')}>
                    ₹500 to ₹1,500
                  </button>
                  <button type="button" onClick={() => applyPricePreset('1500', '')}>
                    Over ₹1,500
                  </button>
                  <button type="button" onClick={() => applyPricePreset('', '')}>
                    Any price
                  </button>
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>

      {validationError && (
        <div className="mb-4">
          <Alert tone="error">{validationError}</Alert>
        </div>
      )}

      {errorMessage && (
        <div className="mb-4">
          <Alert tone="error">{errorMessage}</Alert>
        </div>
      )}

      <div className="encore-cnt">
        <span>{countLabel}</span>
        <PageSizeSelector limit={limit} onLimitChange={handleLimitChange} />
      </div>

      {isLoading && hasLoadedOnce && fetchKind === 'page' && (
        <PerforatedProgressLoader inline message="Loading page…" />
      )}

      {isLoading && hasLoadedOnce && fetchKind === 'search' && (
        <GateScannerLoader message="Searching events…" />
      )}

      {isLoading && !hasLoadedOnce ? (
        <TicketSkeletonLoader variant="grid" count={limit} label="Loading events…" />
      ) : !isLoading && events.length === 0 && !errorMessage ? (
        <p className="encore-empty">
          No events match these filters. Try widening the dates or price range.
        </p>
      ) : (
        <div
          className={`encore-ev${isLoading && hasLoadedOnce ? ' is-loading' : ''}`}
          aria-busy={isLoading}
        >
          {events.map((event) => {
            const meta = getCategoryMeta(event.category);
            const cardStyle = { '--c': meta.accent } as CSSProperties;
            const soldOut = event.seatsAvailable <= 0;

            return (
              <Link
                key={event.id}
                className="encore-card encore-focus"
                to={`/events/${event.id}`}
                state={{ event }}
                style={cardStyle}
              >
                <div className="encore-band">
                  <EventArtwork category={event.category} seed={event.code || event.id} />
                  <span className="encore-ct">{meta.label}</span>
                  <span className="encore-pr">{formatInrFromPaise(event.priceInPaise)}</span>
                </div>
                <div className="encore-card-b">
                  <h2>{event.name}</h2>
                  <div className="encore-mt">
                    {event.venue}
                    <br />
                    {formatEventDate(event.startsAt)}
                  </div>
                  <div className="encore-card-f">
                    <span className="encore-mt">
                      {soldOut ? 'Sold out' : `${event.seatsAvailable} seats left`}
                    </span>
                    <span className="encore-btn" style={{ padding: '8px 16px' }}>
                      {soldOut ? 'Details' : 'Book'}
                    </span>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <PaginationBar
        page={pagination.page}
        limit={pagination.limit}
        totalItems={pagination.totalItems}
        totalPages={pagination.totalPages}
        onPageChange={handlePageChange}
      />
    </div>
  );
};
