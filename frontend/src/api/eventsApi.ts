import type { ApiClient } from './apiClient';
import type { EventCategory } from '../utils/categoryTheme';
import { localDateToIsoEnd, localDateToIsoStart, rupeesInputToPaise } from '../utils/formatters';

export interface PublicEvent {
  id: string;
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: string;
  priceInPaise: number;
  seatsAvailable: number;
}

export interface EventListResponse {
  events: PublicEvent[];
  truncated: boolean;
  limit: number;
}

export type EventAvailabilityStatus = 'all' | 'on-sale' | 'sold-out';

export interface EventPaginationMeta {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface EventStatsSummary {
  totalEvents: number;
  onSaleCount: number;
  soldOutCount: number;
  totalSeatsAvailable: number;
}

export interface PaginatedEventsResponse {
  events: PublicEvent[];
  pagination: EventPaginationMeta;
  stats: EventStatsSummary;
}

export interface PaginatedEventsQuery {
  page?: number;
  limit?: number;
  q?: string;
  name?: string;
  venue?: string;
  category?: EventCategory | 'all';
  status?: EventAvailabilityStatus;
  from?: string;
  to?: string;
  minPriceRupees?: string;
  maxPriceRupees?: string;
}

export interface EventSeatsResponse {
  eventId: string;
  seatsAvailable: number;
  takenSeats: string[];
  mySeats: string[];
}

export interface EventSearchFilters {
  name: string;
  venue: string;
  category: EventCategory | 'all';
  from: string;
  to: string;
  minPriceRupees: string;
  maxPriceRupees: string;
}

export const EMPTY_EVENT_FILTERS: EventSearchFilters = {
  name: '',
  venue: '',
  category: 'all',
  from: '',
  to: '',
  minPriceRupees: '',
  maxPriceRupees: '',
};

/**
 * Fetches upcoming events from GET /api/events.
 */
export const getUpcomingEvents = (client: ApiClient): Promise<EventListResponse> =>
  client.request<EventListResponse>('/events');

/**
 * Fetches live seat occupancy for an event from GET /api/events/:id/seats.
 */
export const getEventSeats = (client: ApiClient, eventId: string): Promise<EventSeatsResponse> =>
  client.request<EventSeatsResponse>(`/events/${encodeURIComponent(eventId)}/seats`);

const appendSharedFilterParams = (
  params: URLSearchParams,
  filters: Partial<EventSearchFilters>,
): void => {
  const name = filters.name?.trim() ?? '';
  if (name.length > 0) {
    params.set('name', name);
  }

  const venue = filters.venue?.trim() ?? '';
  if (venue.length > 0) {
    params.set('venue', venue);
  }

  if (filters.category && filters.category !== 'all') {
    params.set('category', filters.category);
  }

  const fromIso = filters.from ? localDateToIsoStart(filters.from) : undefined;
  if (fromIso) {
    params.set('from', fromIso);
  }

  const toIso = filters.to ? localDateToIsoEnd(filters.to) : undefined;
  if (toIso) {
    params.set('to', toIso);
  }

  const minPrice = filters.minPriceRupees ? rupeesInputToPaise(filters.minPriceRupees) : undefined;
  if (minPrice !== undefined) {
    params.set('minPrice', String(minPrice));
  }

  const maxPrice = filters.maxPriceRupees ? rupeesInputToPaise(filters.maxPriceRupees) : undefined;
  if (maxPrice !== undefined) {
    params.set('maxPrice', String(maxPrice));
  }
};

/**
 * Builds strict query parameters matching GET /api/events/search and falls back to GET /api/events
 * when no filter is active.
 */
export const searchEvents = (
  client: ApiClient,
  filters: EventSearchFilters,
): Promise<EventListResponse> => {
  const params = new URLSearchParams();
  appendSharedFilterParams(params, filters);

  const query = params.toString();
  if (query.length === 0) {
    return getUpcomingEvents(client);
  }

  return client.request<EventListResponse>(`/events/search?${query}`);
};

/**
 * Fetches one backend-paginated page of upcoming events and summary stats from GET /api/events/paginated.
 */
export const getPaginatedEvents = (
  client: ApiClient,
  filters: PaginatedEventsQuery,
): Promise<PaginatedEventsResponse> => {
  const params = new URLSearchParams();
  if (filters.page !== undefined) {
    params.set('page', String(filters.page));
  }
  if (filters.limit !== undefined) {
    params.set('limit', String(filters.limit));
  }
  const unifiedQuery = filters.q?.trim() ?? '';
  if (unifiedQuery.length > 0) {
    params.set('q', unifiedQuery);
  }
  if (filters.status && filters.status !== 'all') {
    params.set('status', filters.status);
  }
  appendSharedFilterParams(params, filters);

  const query = params.toString();
  return client.request<PaginatedEventsResponse>(
    query.length > 0 ? `/events/paginated?${query}` : '/events/paginated',
  );
};
