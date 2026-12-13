import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe, toHaveNoViolations } from 'jest-axe';
import { delay, http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { saveStoredToken } from '../src/auth/tokenStorage';
import type { PublicEvent } from '../src/api/eventsApi';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

expect.extend(toHaveNoViolations);

const makeEvent = (index: number, overrides: Partial<PublicEvent> = {}): PublicEvent => ({
  id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  code: `EVT-${String(index).padStart(3, '0')}`,
  name: `Show ${index}`,
  venue: `Venue ${index}`,
  category: 'concert',
  startsAt: `2027-01-${String((index % 20) + 5).padStart(2, '0')}T18:00:00.000Z`,
  priceInPaise: 100000 + index * 10000,
  seatsAvailable: 25,
  ...overrides,
});

describe('EventsPage (M13 backend pagination)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'user-1', role: 'USER' }));
  });

  it('loads backend-paginated events, navigates pages via /api/events/paginated, changes page size, and passes axe', async () => {
    const allEvents = Array.from({ length: 8 }, (_, idx) =>
      makeEvent(idx + 1, {
        name: `Encore Event ${idx + 1}`,
        priceInPaise: (idx + 1) * 50000,
        category: idx % 2 === 0 ? 'concert' : 'theatre',
      }),
    );

    const requestedUrls: string[] = [];
    server.use(
      http.get('/api/events/paginated', ({ request }) => {
        requestedUrls.push(request.url);
        const url = new URL(request.url);
        const page = Number(url.searchParams.get('page') ?? '1');
        const limit = Number(url.searchParams.get('limit') ?? '6');
        const slice = allEvents.slice((page - 1) * limit, page * limit);
        const totalPages = Math.max(1, Math.ceil(allEvents.length / limit));
        return HttpResponse.json({
          events: slice,
          pagination: {
            page,
            limit,
            totalItems: allEvents.length,
            totalPages,
            hasNextPage: page < totalPages,
            hasPreviousPage: page > 1,
          },
          stats: {
            totalEvents: allEvents.length,
            onSaleCount: allEvents.length,
            soldOutCount: 0,
            totalSeatsAvailable: allEvents.length * 25,
          },
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={['/events']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /upcoming events/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Encore Event 1')).toBeInTheDocument();
    expect(screen.getByText('₹500')).toBeInTheDocument();
    expect(screen.getByText(/^8 events · page 1 of 2$/i)).toBeInTheDocument();
    expect(screen.getByText(/showing 1 to 6 of 8 events/i)).toBeInTheDocument();
    expect(screen.queryByText('Encore Event 7')).not.toBeInTheDocument();

    // Navigate to Page 2 via backend request
    await user.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(await screen.findByText('Encore Event 7')).toBeInTheDocument();
    expect(screen.queryByText('Encore Event 1')).not.toBeInTheDocument();
    expect(screen.getByText(/showing 7 to 8 of 8 events/i)).toBeInTheDocument();

    const lastPageUrl = new URL(requestedUrls[requestedUrls.length - 1] ?? 'http://localhost');
    expect(lastPageUrl.searchParams.get('page')).toBe('2');
    expect(lastPageUrl.searchParams.get('limit')).toBe('6');

    // Change Events per page to 12 -> resets to page 1 and shows all 8 events
    await user.selectOptions(screen.getByLabelText(/events per page/i), '12');
    expect(await screen.findByText('Encore Event 1')).toBeInTheDocument();
    expect(screen.getByText('Encore Event 8')).toBeInTheDocument();

    const limitChangeUrl = new URL(requestedUrls[requestedUrls.length - 1] ?? 'http://localhost');
    expect(limitChangeUrl.searchParams.get('page')).toBe('1');
    expect(limitChangeUrl.searchParams.get('limit')).toBe('12');

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('sends backend filter params (name, venue, category) to /api/events/paginated and resets to page 1', async () => {
    const capturedUrls: string[] = [];
    server.use(
      http.get('/api/events/paginated', ({ request }) => {
        capturedUrls.push(request.url);
        const url = new URL(request.url);
        const category = url.searchParams.get('category');
        const events =
          category === 'sports'
            ? [makeEvent(2, { name: 'City Derby', venue: 'Metro Stadium', category: 'sports' })]
            : [makeEvent(1, { name: 'Jazz Night', venue: 'Skyline', category: 'concert' })];
        return HttpResponse.json({
          events,
          pagination: {
            page: Number(url.searchParams.get('page') ?? '1'),
            limit: Number(url.searchParams.get('limit') ?? '6'),
            totalItems: events.length,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
          stats: {
            totalEvents: events.length,
            onSaleCount: events.length,
            soldOutCount: 0,
            totalSeatsAvailable: 25,
          },
        });
      }),
    );

    const user = userEvent.setup();
    render(<App initialEntries={['/events?page=2']} />);
    expect(await screen.findByText('Jazz Night')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^sports$/i }));
    expect(await screen.findByText('City Derby')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/search by event name/i), 'Derby');
    await user.click(screen.getByRole('button', { name: /^venue$/i }));
    await user.type(screen.getByLabelText(/search by venue/i), 'Metro');

    await waitFor(() => {
      const last = new URL(capturedUrls[capturedUrls.length - 1] ?? 'http://localhost');
      expect(last.searchParams.get('page')).toBe('1');
      expect(last.searchParams.get('name')).toBe('Derby');
      expect(last.searchParams.get('venue')).toBe('Metro');
      expect(last.searchParams.get('category')).toBe('sports');
    });
  });

  it('renders compact ellipsis pagination when totalPages > 7 and displays error alert on 500', async () => {
    const samplePage = Array.from({ length: 6 }, (_, i) => makeEvent(i + 1));
    server.use(
      http.get('/api/events/paginated', () =>
        HttpResponse.json({
          events: samplePage,
          pagination: {
            page: 6,
            limit: 6,
            totalItems: 72,
            totalPages: 12,
            hasNextPage: true,
            hasPreviousPage: true,
          },
          stats: {
            totalEvents: 72,
            onSaleCount: 72,
            soldOutCount: 0,
            totalSeatsAvailable: 1800,
          },
        }),
      ),
    );

    render(<App initialEntries={['/events?page=6']} />);
    expect(await screen.findByText('Show 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Page 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Page 12' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Page 3' })).not.toBeInTheDocument();
    expect(screen.getByText(/showing 31 to 36 of 72 events/i)).toBeInTheDocument();
  });

  it('displays an error alert when the backend fails', async () => {
    server.use(
      http.get('/api/events/paginated', () =>
        HttpResponse.json(
          { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Database unavailable' },
          { status: 500 },
        ),
      ),
    );

    render(<App initialEntries={['/events']} />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('M14: shows Ticket skeleton on initial load, Gate scanner while searching, and Perforated progress on page change', async () => {
    const allEvents = Array.from({ length: 8 }, (_, idx) =>
      makeEvent(idx + 1, { name: `Show ${idx + 1}` }),
    );

    server.use(
      http.get('/api/events/paginated', async ({ request }) => {
        await delay(120);
        const url = new URL(request.url);
        const page = Number(url.searchParams.get('page') ?? '1');
        const limit = Number(url.searchParams.get('limit') ?? '6');
        const name = url.searchParams.get('name') ?? '';
        const list = name ? allEvents.filter((e) => e.name.includes(name)) : allEvents;
        const slice = list.slice((page - 1) * limit, page * limit);
        const totalPages = Math.max(1, Math.ceil(list.length / limit));
        return HttpResponse.json({
          events: slice,
          pagination: {
            page,
            limit,
            totalItems: list.length,
            totalPages,
            hasNextPage: page < totalPages,
            hasPreviousPage: page > 1,
          },
          stats: {
            totalEvents: list.length,
            onSaleCount: list.length,
            soldOutCount: 0,
            totalSeatsAvailable: list.length * 25,
          },
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={['/events']} />);

    // Initial load shows Ticket skeleton (once session restore finishes and page fetches)
    await waitFor(() => {
      expect(container.querySelector('[data-encore-loader="skel"]')).toBeInTheDocument();
    });
    expect(await screen.findByText('Show 1')).toBeInTheDocument();

    // Page change shows Perforated progress
    await user.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(container.querySelector('[data-encore-loader="bar"]')).toBeInTheDocument();
    expect(await screen.findByText('Show 7')).toBeInTheDocument();

    // Filtering/searching shows Gate scanner
    await user.type(screen.getByLabelText(/search by event name/i), 'Show 1');
    await waitFor(() => {
      expect(container.querySelector('[data-encore-loader="scan"]')).toBeInTheDocument();
    });
    expect(await screen.findByText('Show 1')).toBeInTheDocument();
  });
});
