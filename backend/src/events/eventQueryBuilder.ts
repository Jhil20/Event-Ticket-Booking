import { ValidationError } from '../errors/AppError';
import type { EventCategory } from '../repositories/eventRepository';
import type { Clock } from '../utils/clock';
import { EVENT_CATEGORIES } from './eventSchemas';

export const MAX_EVENT_QUERY_LIMIT = 500;
export const DEFAULT_PAGINATION_PAGE = 1;
export const DEFAULT_PAGINATION_LIMIT = 6;
export const MAX_PAGINATION_LIMIT = 50;
export const MAX_PAGINATION_PAGE = 100_000;
export const EVENT_AVAILABILITY_STATUSES = ['all', 'on-sale', 'sold-out'] as const;

export type EventAvailabilityStatus = (typeof EVENT_AVAILABILITY_STATUSES)[number];

/**
 * Filter inputs accepted by the pure query builder and EventQueryService.
 */
export interface EventSearchInput {
  name?: string;
  venue?: string;
  category?: string;
  from?: Date;
  to?: Date;
  minPrice?: number;
  maxPrice?: number;
}

/**
 * Paginated filter inputs supporting unified search (`q`), status, page, and limit.
 */
export interface PaginatedEventSearchInput extends EventSearchInput {
  page?: number;
  limit?: number;
  q?: string;
  status?: string;
}

/**
 * Deterministic ordering clause entry for event queries.
 */
export interface EventQueryOrderBy {
  readonly field: 'startsAt' | 'id';
  readonly direction: 'asc';
}

export const DEFAULT_EVENT_ORDER_BY = [
  { field: 'startsAt', direction: 'asc' },
  { field: 'id', direction: 'asc' },
] as const;

/**
 * Database-agnostic query descriptor for upcoming events.
 */
export interface EventQuery {
  startsAfter: Date;
  nameContains?: string;
  venueContains?: string;
  category?: EventCategory;
  startsFrom?: Date;
  startsTo?: Date;
  minPriceInPaise?: number;
  maxPriceInPaise?: number;
  orderBy: readonly [
    { readonly field: 'startsAt'; readonly direction: 'asc' },
    { readonly field: 'id'; readonly direction: 'asc' },
  ];
  limit: number;
}

/**
 * Database-agnostic paginated query descriptor for upcoming events.
 */
export interface PaginatedEventQuery extends EventQuery {
  page: number;
  searchContains?: string;
  availabilityStatus?: EventAvailabilityStatus;
}

/**
 * Trims and lower-cases a raw category string, throwing ValidationError if invalid.
 */
export const normalizeEventCategory = (raw: string): EventCategory => {
  const normalized = raw.trim().toLowerCase();
  const matched = EVENT_CATEGORIES.find((allowed) => allowed === normalized);
  if (!matched) {
    throw new ValidationError(`category: category must be one of: ${EVENT_CATEGORIES.join(', ')}`);
  }
  return matched;
};

/**
 * Trims and lower-cases an availability status filter, throwing ValidationError if invalid.
 */
export const normalizeAvailabilityStatus = (raw: string): EventAvailabilityStatus => {
  const normalized = raw.trim().toLowerCase();
  const matched = EVENT_AVAILABILITY_STATUSES.find((allowed) => allowed === normalized);
  if (!matched) {
    throw new ValidationError(
      `status: status must be one of: ${EVENT_AVAILABILITY_STATUSES.join(', ')}`,
    );
  }
  return matched;
};

const buildBaseQuery = (filters: EventSearchInput, clock: Clock, limit: number): EventQuery => ({
  startsAfter: new Date(clock.now().getTime()),
  ...(filters.name !== undefined ? { nameContains: filters.name.trim() } : {}),
  ...(filters.venue !== undefined ? { venueContains: filters.venue.trim() } : {}),
  ...(filters.category !== undefined ? { category: normalizeEventCategory(filters.category) } : {}),
  ...(filters.from !== undefined ? { startsFrom: new Date(filters.from.getTime()) } : {}),
  ...(filters.to !== undefined ? { startsTo: new Date(filters.to.getTime()) } : {}),
  ...(filters.minPrice !== undefined ? { minPriceInPaise: filters.minPrice } : {}),
  ...(filters.maxPrice !== undefined ? { maxPriceInPaise: filters.maxPrice } : {}),
  orderBy: DEFAULT_EVENT_ORDER_BY,
  limit,
});

/**
 * Pure function converting validated search filters and Clock into a repository EventQuery.
 */
export const buildEventQuery = (filters: EventSearchInput, clock: Clock): EventQuery =>
  buildBaseQuery(filters, clock, MAX_EVENT_QUERY_LIMIT);

/**
 * Pure function converting validated paginated filters and Clock into a PaginatedEventQuery.
 */
export const buildPaginatedEventQuery = (
  filters: PaginatedEventSearchInput,
  clock: Clock,
): PaginatedEventQuery => {
  const limit = filters.limit ?? DEFAULT_PAGINATION_LIMIT;
  const page = filters.page ?? DEFAULT_PAGINATION_PAGE;

  return {
    ...buildBaseQuery(filters, clock, limit),
    page,
    ...(filters.q !== undefined ? { searchContains: filters.q.trim() } : {}),
    ...(filters.status !== undefined
      ? { availabilityStatus: normalizeAvailabilityStatus(filters.status) }
      : {}),
  };
};
