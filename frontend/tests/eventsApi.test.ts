import {
  getEventSeats,
  getPaginatedEvents,
  getUpcomingEvents,
  searchEvents,
  type EventListResponse,
  type EventSeatsResponse,
  type PaginatedEventsResponse,
} from '../src/api/eventsApi';
import type { ApiClient } from '../src/api/apiClient';
import {
  formatEventDate,
  formatInrFromPaise,
  localDateToIsoEnd,
  localDateToIsoStart,
  rupeesInputToPaise,
} from '../src/utils/formatters';

const createStubClient = (response: unknown): { client: ApiClient; calls: string[] } => {
  const calls: string[] = [];
  const client: ApiClient = {
    resetUnauthorizedGuard: () => {},
    setOnUnauthorized: () => {},
    request: async <T>(path: string): Promise<T> => {
      calls.push(path);
      return Promise.resolve(response as T);
    },
  };
  return { client, calls };
};

describe('eventsApi & formatters', () => {
  const sampleResponse: EventListResponse = {
    events: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        code: 'EVT-001',
        name: 'Neon Parade Live',
        venue: 'Riverfront Arena',
        category: 'concert',
        startsAt: '2026-12-20T14:30:00.000Z',
        priceInPaise: 240000,
        seatsAvailable: 42,
      },
    ],
    truncated: false,
    limit: 500,
  };

  it('fetches GET /events with no query params', async () => {
    const { client, calls } = createStubClient(sampleResponse);
    const result = await getUpcomingEvents(client);
    expect(calls).toEqual(['/events']);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.priceInPaise).toBe(240000);
  });

  it('M11: fetches GET /events/:id/seats for live occupancy', async () => {
    const seatsResponse: EventSeatsResponse = {
      eventId: '11111111-1111-4111-8111-111111111111',
      seatsAvailable: 7,
      takenSeats: ['B4'],
      mySeats: ['A1', 'A2'],
    };
    const { client, calls } = createStubClient(seatsResponse);
    const result = await getEventSeats(client, '11111111-1111-4111-8111-111111111111');
    expect(calls).toEqual(['/events/11111111-1111-4111-8111-111111111111/seats']);
    expect(result).toEqual(seatsResponse);
  });

  it('builds GET /events/search query params strictly matching backend schema', async () => {
    const { client, calls } = createStubClient(sampleResponse);
    await searchEvents(client, {
      name: '  Neon Parade  ',
      venue: 'Riverfront',
      category: 'concert',
      from: '2026-12-20',
      to: '2026-12-27',
      minPriceRupees: '500',
      maxPriceRupees: '2500.50',
    });

    expect(calls).toHaveLength(1);
    const url = new URL(`http://localhost${calls[0] ?? ''}`);
    expect(url.pathname).toBe('/events/search');
    expect(url.searchParams.get('name')).toBe('Neon Parade');
    expect(url.searchParams.get('venue')).toBe('Riverfront');
    expect(url.searchParams.get('category')).toBe('concert');
    expect(url.searchParams.get('minPrice')).toBe('50000');
    expect(url.searchParams.get('maxPrice')).toBe('250050');
    expect(url.searchParams.get('from')).toBe(localDateToIsoStart('2026-12-20'));
    expect(url.searchParams.get('to')).toBe(localDateToIsoEnd('2026-12-27'));
  });

  it('omits empty/all filter params and falls back to /events when no filters are active', async () => {
    const { client, calls } = createStubClient(sampleResponse);
    await searchEvents(client, {
      name: '   ',
      venue: '',
      category: 'all',
      from: '',
      to: '',
      minPriceRupees: '',
      maxPriceRupees: '',
    });

    expect(calls).toEqual(['/events']);
  });

  it('M13: builds GET /events/paginated query params for backend pagination and admin/user filters', async () => {
    const paginatedResponse: PaginatedEventsResponse = {
      events: sampleResponse.events,
      pagination: {
        page: 2,
        limit: 12,
        totalItems: 14,
        totalPages: 2,
        hasNextPage: false,
        hasPreviousPage: true,
      },
      stats: {
        totalEvents: 14,
        onSaleCount: 12,
        soldOutCount: 2,
        totalSeatsAvailable: 420,
      },
    };
    const { client, calls } = createStubClient(paginatedResponse);

    const result = await getPaginatedEvents(client, {
      page: 2,
      limit: 12,
      q: '  ENC-001 ',
      category: 'concert',
      status: 'on-sale',
    });

    expect(result).toEqual(paginatedResponse);
    expect(calls).toHaveLength(1);
    const url = new URL(`http://localhost${calls[0] ?? ''}`);
    expect(url.pathname).toBe('/events/paginated');
    expect(url.searchParams.get('page')).toBe('2');
    expect(url.searchParams.get('limit')).toBe('12');
    expect(url.searchParams.get('q')).toBe('ENC-001');
    expect(url.searchParams.get('category')).toBe('concert');
    expect(url.searchParams.get('status')).toBe('on-sale');
  });

  it('formats paise into INR currency strings', () => {
    expect(formatInrFromPaise(240000)).toBe('₹2,400');
    expect(formatInrFromPaise(45050)).toBe('₹450.50');
    expect(formatInrFromPaise(0)).toBe('₹0');
  });

  it('converts rupee text inputs into whole paise safely', () => {
    expect(rupeesInputToPaise('1500')).toBe(150000);
    expect(rupeesInputToPaise('499.99')).toBe(49999);
    expect(rupeesInputToPaise('')).toBeUndefined();
    expect(rupeesInputToPaise('-10')).toBeUndefined();
    expect(rupeesInputToPaise('abc')).toBeUndefined();
  });

  it('produces valid ISO 8601 UTC strings for date range bounds and readable event dates', () => {
    expect(localDateToIsoStart('2026-12-20')).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
    expect(localDateToIsoEnd('2026-12-20')).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
    expect(formatEventDate('2026-12-20T14:30:00.000Z')).toMatch(/dec/i);
  });
});
