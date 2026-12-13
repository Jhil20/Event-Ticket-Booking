import {
  addEventSeats,
  createEvent,
  deleteEvent,
  updateEvent,
  type AdminEventRecord,
  type CreateEventPayload,
  type UpdateEventPayload,
} from '../src/api/adminEventsApi';
import type { ApiClient, ApiRequestOptions } from '../src/api/apiClient';

interface CapturedCall {
  path: string;
  options: ApiRequestOptions | undefined;
}

const createStubClient = (response: unknown): { client: ApiClient; calls: CapturedCall[] } => {
  const calls: CapturedCall[] = [];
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

const sampleAdminEvent: AdminEventRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'NEON-2027',
  name: 'Neon Parade Live',
  venue: 'Riverfront Arena',
  category: 'concert',
  startsAt: '2027-01-20T14:30:00.000Z',
  priceInPaise: 240000,
  seatsAvailable: 96,
  createdAt: '2026-12-13T10:00:00.000Z',
  updatedAt: '2026-12-13T10:00:00.000Z',
};

describe('adminEventsApi', () => {
  it('createEvent sends POST /events with strict CreateEventPayload', async () => {
    const { client, calls } = createStubClient({ event: sampleAdminEvent });
    const payload: CreateEventPayload = {
      code: 'NEON-2027',
      name: 'Neon Parade Live',
      venue: 'Riverfront Arena',
      category: 'concert',
      startsAt: '2027-01-20T14:30:00.000Z',
      priceInPaise: 240000,
      seatsAvailable: 96,
    };

    const result = await createEvent(client, payload);
    expect(result).toEqual(sampleAdminEvent);
    expect(calls).toEqual([
      {
        path: '/events',
        options: {
          method: 'POST',
          body: payload,
        },
      },
    ]);
  });

  it('updateEvent sends PUT /events/:id without seatsAvailable', async () => {
    const { client, calls } = createStubClient({ event: sampleAdminEvent });
    const payload: UpdateEventPayload = {
      name: 'Neon Parade Live — Encore',
      priceInPaise: 260000,
    };

    const result = await updateEvent(client, sampleAdminEvent.id, payload);
    expect(result).toEqual(sampleAdminEvent);
    expect(calls).toEqual([
      {
        path: `/events/${sampleAdminEvent.id}`,
        options: {
          method: 'PUT',
          body: payload,
        },
      },
    ]);
  });

  it('addEventSeats sends POST /events/:id/add-seats with { seats }', async () => {
    const { client, calls } = createStubClient({
      event: { ...sampleAdminEvent, seatsAvailable: 120 },
    });

    const result = await addEventSeats(client, sampleAdminEvent.id, 24);
    expect(result.seatsAvailable).toBe(120);
    expect(calls).toEqual([
      {
        path: `/events/${sampleAdminEvent.id}/add-seats`,
        options: {
          method: 'POST',
          body: { seats: 24 },
        },
      },
    ]);
  });

  it('deleteEvent sends DELETE /events/:id', async () => {
    const { client, calls } = createStubClient(undefined);

    await deleteEvent(client, sampleAdminEvent.id);
    expect(calls).toEqual([
      {
        path: `/events/${sampleAdminEvent.id}`,
        options: {
          method: 'DELETE',
        },
      },
    ]);
  });
});
