import type { ApiClient } from './apiClient';
import type { EventCategory } from '../utils/categoryTheme';

export interface AdminEventRecord {
  id: string;
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: string;
  priceInPaise: number;
  seatsAvailable: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateEventPayload {
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: string;
  priceInPaise: number;
  seatsAvailable: number;
}

export interface UpdateEventPayload {
  code?: string;
  name?: string;
  venue?: string;
  category?: EventCategory;
  startsAt?: string;
  priceInPaise?: number;
}

interface AdminEventResponse {
  event: AdminEventRecord;
}

/**
 * Creates a new event via POST /api/events (ADMIN only).
 */
export const createEvent = async (
  client: ApiClient,
  payload: CreateEventPayload,
): Promise<AdminEventRecord> => {
  const response = await client.request<AdminEventResponse>('/events', {
    method: 'POST',
    body: payload,
  });
  return response.event;
};

/**
 * Updates mutable metadata for an upcoming event via PUT /api/events/:id (ADMIN only).
 */
export const updateEvent = async (
  client: ApiClient,
  eventId: string,
  payload: UpdateEventPayload,
): Promise<AdminEventRecord> => {
  const response = await client.request<AdminEventResponse>(
    `/events/${encodeURIComponent(eventId)}`,
    {
      method: 'PUT',
      body: payload,
    },
  );
  return response.event;
};

/**
 * Atomically increments seatsAvailable for an upcoming event via POST /api/events/:id/add-seats (ADMIN only).
 */
export const addEventSeats = async (
  client: ApiClient,
  eventId: string,
  seats: number,
): Promise<AdminEventRecord> => {
  const response = await client.request<AdminEventResponse>(
    `/events/${encodeURIComponent(eventId)}/add-seats`,
    {
      method: 'POST',
      body: { seats },
    },
  );
  return response.event;
};

/**
 * Deletes an unbooked event via DELETE /api/events/:id (ADMIN only).
 */
export const deleteEvent = async (client: ApiClient, eventId: string): Promise<void> => {
  await client.request<void>(`/events/${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
  });
};
