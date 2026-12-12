import { ValidationError } from '../errors/AppError';
import type { EventCategory } from '../repositories/eventRepository';
import type { Clock } from '../utils/clock';
import { EVENT_CATEGORIES } from './eventSchemas';

export const MAX_EVENT_QUERY_LIMIT = 500;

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
 * Deterministic ordering clause entry for event queries.
 */
export interface EventQueryOrderBy {
  readonly field: 'startsAt' | 'id';
  readonly direction: 'asc';
}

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
 * Pure function converting validated search filters and Clock into a repository EventQuery.
 */
export const buildEventQuery = (filters: EventSearchInput, clock: Clock): EventQuery => {
  const startsAfter = new Date(clock.now().getTime());

  return {
    startsAfter,
    ...(filters.name !== undefined ? { nameContains: filters.name.trim() } : {}),
    ...(filters.venue !== undefined ? { venueContains: filters.venue.trim() } : {}),
    ...(filters.category !== undefined
      ? { category: normalizeEventCategory(filters.category) }
      : {}),
    ...(filters.from !== undefined ? { startsFrom: new Date(filters.from.getTime()) } : {}),
    ...(filters.to !== undefined ? { startsTo: new Date(filters.to.getTime()) } : {}),
    ...(filters.minPrice !== undefined ? { minPriceInPaise: filters.minPrice } : {}),
    ...(filters.maxPrice !== undefined ? { maxPriceInPaise: filters.maxPrice } : {}),
    orderBy: [
      { field: 'startsAt', direction: 'asc' },
      { field: 'id', direction: 'asc' },
    ],
    limit: MAX_EVENT_QUERY_LIMIT,
  };
};
