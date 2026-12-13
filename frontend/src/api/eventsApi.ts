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

/**
 * Builds strict query parameters matching GET /api/events/search and falls back to GET /api/events
 * when no filter is active.
 */
export const searchEvents = (
  client: ApiClient,
  filters: EventSearchFilters,
): Promise<EventListResponse> => {
  const params = new URLSearchParams();

  const name = filters.name.trim();
  if (name.length > 0) {
    params.set('name', name);
  }

  const venue = filters.venue.trim();
  if (venue.length > 0) {
    params.set('venue', venue);
  }

  if (filters.category !== 'all') {
    params.set('category', filters.category);
  }

  const fromIso = localDateToIsoStart(filters.from);
  if (fromIso) {
    params.set('from', fromIso);
  }

  const toIso = localDateToIsoEnd(filters.to);
  if (toIso) {
    params.set('to', toIso);
  }

  const minPrice = rupeesInputToPaise(filters.minPriceRupees);
  if (minPrice !== undefined) {
    params.set('minPrice', String(minPrice));
  }

  const maxPrice = rupeesInputToPaise(filters.maxPriceRupees);
  if (maxPrice !== undefined) {
    params.set('maxPrice', String(maxPrice));
  }

  const query = params.toString();
  if (query.length === 0) {
    return getUpcomingEvents(client);
  }

  return client.request<EventListResponse>(`/events/search?${query}`);
};
