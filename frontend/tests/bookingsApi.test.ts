import {
  bookTickets,
  cancelBooking,
  getMyBookings,
  type BookingCreatedResponse,
  type CancelBookingResponse,
  type MyBookingsResponse,
} from '../src/api/bookingsApi';
import type { ApiClient, ApiRequestOptions } from '../src/api/apiClient';
import { groupBookings } from '../src/utils/bookingGrouping';

const createStubClient = (
  response: unknown,
): { client: ApiClient; calls: Array<{ path: string; options?: ApiRequestOptions }> } => {
  const calls: Array<{ path: string; options?: ApiRequestOptions }> = [];
  const client: ApiClient = {
    resetUnauthorizedGuard: () => {},
    setOnUnauthorized: () => {},
    request: async <T>(path: string, options?: ApiRequestOptions): Promise<T> => {
      calls.push({ path, options });
      return Promise.resolve(response as T);
    },
  };
  return { client, calls };
};

describe('bookingsApi & bookingGrouping', () => {
  it('calls POST /events/:id/book with exact tickets payload', async () => {
    const mockCreated: BookingCreatedResponse = {
      booking: {
        id: 'b1111111-1111-4111-8111-111111111111',
        userId: 'u1111111-1111-4111-8111-111111111111',
        eventId: 'e1111111-1111-4111-8111-111111111111',
        tickets: 3,
        seats: [],
        totalInPaise: 300000,
        status: 'CONFIRMED',
        bookedAt: '2026-12-13T10:00:00.000Z',
        createdAt: '2026-12-13T10:00:00.000Z',
        event: {
          name: 'Symphony Night',
          startsAt: '2027-01-10T18:00:00.000Z',
        },
      },
    };
    const { client, calls } = createStubClient(mockCreated);
    const result = await bookTickets(client, 'e1111111-1111-4111-8111-111111111111', 3);

    expect(calls).toEqual([
      {
        path: '/events/e1111111-1111-4111-8111-111111111111/book',
        options: { method: 'POST', body: { tickets: 3 } },
      },
    ]);
    expect(result.booking.tickets).toBe(3);
  });

  it('M11: calls POST /events/:id/book with tickets and selected seats', async () => {
    const mockCreated: BookingCreatedResponse = {
      booking: {
        id: 'b1111111-1111-4111-8111-111111111111',
        userId: 'u1111111-1111-4111-8111-111111111111',
        eventId: 'e1111111-1111-4111-8111-111111111111',
        tickets: 2,
        seats: ['A1', 'A2'],
        totalInPaise: 200000,
        status: 'CONFIRMED',
        bookedAt: '2026-12-13T10:00:00.000Z',
        createdAt: '2026-12-13T10:00:00.000Z',
        event: {
          name: 'Symphony Night',
          startsAt: '2027-01-10T18:00:00.000Z',
        },
      },
    };
    const { client, calls } = createStubClient(mockCreated);
    const result = await bookTickets(client, 'e1111111-1111-4111-8111-111111111111', 2, [
      'A1',
      'A2',
    ]);

    expect(calls).toEqual([
      {
        path: '/events/e1111111-1111-4111-8111-111111111111/book',
        options: { method: 'POST', body: { tickets: 2, seats: ['A1', 'A2'] } },
      },
    ]);
    expect(result.booking.seats).toEqual(['A1', 'A2']);
  });

  it('calls GET /bookings/me', async () => {
    const mockList: MyBookingsResponse = {
      bookings: [],
      truncated: false,
      limit: 500,
    };
    const { client, calls } = createStubClient(mockList);
    const result = await getMyBookings(client);

    expect(calls).toEqual([{ path: '/bookings/me' }]);
    expect(result.limit).toBe(500);
  });

  it('calls POST /bookings/:id/cancel with empty object body', async () => {
    const mockCancelled: CancelBookingResponse = {
      booking: {
        id: 'b1111111-1111-4111-8111-111111111111',
        tickets: 2,
        seats: ['A1', 'A2'],
        totalInPaise: 200000,
        status: 'CANCELLED',
        bookedAt: '2026-12-13T10:00:00.000Z',
        cancelledAt: '2026-12-13T11:00:00.000Z',
        canCancel: false,
        event: {
          id: 'e1',
          code: 'EVT-1',
          name: 'Symphony Night',
          venue: 'Main Hall',
          startsAt: '2027-01-10T18:00:00.000Z',
        },
      },
    };
    const { client, calls } = createStubClient(mockCancelled);
    const result = await cancelBooking(client, 'b1111111-1111-4111-8111-111111111111');

    expect(calls).toEqual([
      {
        path: '/bookings/b1111111-1111-4111-8111-111111111111/cancel',
        options: { method: 'POST', body: {} },
      },
    ]);
    expect(result.booking.status).toBe('CANCELLED');
  });

  it('groups bookings accurately into upcoming, past, and cancelled', () => {
    const now = new Date('2026-12-13T12:00:00.000Z');
    const grouped = groupBookings(
      [
        {
          id: 'up-1',
          tickets: 2,
          seats: ['A1', 'A2'],
          totalInPaise: 100000,
          status: 'CONFIRMED',
          bookedAt: '2026-12-10T10:00:00.000Z',
          cancelledAt: null,
          canCancel: true,
          event: {
            id: 'e1',
            code: 'E1',
            name: 'Future Show',
            venue: 'V1',
            startsAt: '2027-01-01T18:00:00.000Z',
          },
        },
        {
          id: 'past-1',
          tickets: 1,
          seats: [],
          totalInPaise: 50000,
          status: 'CONFIRMED',
          bookedAt: '2026-11-01T10:00:00.000Z',
          cancelledAt: null,
          canCancel: false,
          event: {
            id: 'e2',
            code: 'E2',
            name: 'Old Show',
            venue: 'V2',
            startsAt: '2026-12-01T18:00:00.000Z',
          },
        },
        {
          id: 'can-1',
          tickets: 3,
          seats: ['C1', 'C2', 'C3'],
          totalInPaise: 150000,
          status: 'CANCELLED',
          bookedAt: '2026-12-02T10:00:00.000Z',
          cancelledAt: '2026-12-03T10:00:00.000Z',
          canCancel: false,
          event: {
            id: 'e3',
            code: 'E3',
            name: 'Cancelled Show',
            venue: 'V3',
            startsAt: '2027-02-01T18:00:00.000Z',
          },
        },
      ],
      now,
    );

    expect(grouped.upcoming.map((b) => b.id)).toEqual(['up-1']);
    expect(grouped.past.map((b) => b.id)).toEqual(['past-1']);
    expect(grouped.cancelled.map((b) => b.id)).toEqual(['can-1']);
  });
});
