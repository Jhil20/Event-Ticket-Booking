import type { ApiClient } from './apiClient';

export const MAX_TICKETS_PER_BOOKING = 10;

export type BookingStatus = 'CONFIRMED' | 'CANCELLED';

export interface SerializedBooking {
  id: string;
  userId: string;
  eventId: string;
  tickets: number;
  seats: string[];
  totalInPaise: number;
  status: BookingStatus;
  bookedAt: string;
  createdAt: string;
  event: {
    name: string;
    startsAt: string;
  };
}

export interface BookingCreatedResponse {
  booking: SerializedBooking;
}

export interface MyBookingItem {
  id: string;
  tickets: number;
  seats: string[];
  totalInPaise: number;
  status: BookingStatus;
  bookedAt: string;
  cancelledAt: string | null;
  canCancel: boolean;
  event: {
    id: string;
    code: string;
    name: string;
    venue: string;
    startsAt: string;
  };
}

export interface MyBookingsResponse {
  bookings: MyBookingItem[];
  truncated: boolean;
  limit: number;
}

export interface CancelBookingResponse {
  booking: MyBookingItem;
}

/**
 * Reserves `tickets` (1..10) for an event via POST /api/events/:id/book.
 * When `seats` is provided, the exact seat labels are persisted with the booking.
 */
export const bookTickets = (
  client: ApiClient,
  eventId: string,
  tickets: number,
  seats?: string[],
): Promise<BookingCreatedResponse> =>
  client.request<BookingCreatedResponse>(`/events/${encodeURIComponent(eventId)}/book`, {
    method: 'POST',
    body: seats === undefined ? { tickets } : { tickets, seats },
  });

/**
 * Lists the authenticated user's bookings via GET /api/bookings/me.
 */
export const getMyBookings = (client: ApiClient): Promise<MyBookingsResponse> =>
  client.request<MyBookingsResponse>('/bookings/me');

/**
 * Cancels a booking owned by the authenticated user via POST /api/bookings/:id/cancel.
 */
export const cancelBooking = (
  client: ApiClient,
  bookingId: string,
): Promise<CancelBookingResponse> =>
  client.request<CancelBookingResponse>(`/bookings/${encodeURIComponent(bookingId)}/cancel`, {
    method: 'POST',
    body: {},
  });
