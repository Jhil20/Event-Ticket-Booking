import { render, screen, waitFor, within } from '@testing-library/react';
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
  id: `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  code: `ENC-${String(index).padStart(6, '0')}`,
  name: `Admin Show ${index}`,
  venue: `Venue ${index}`,
  category: 'concert',
  startsAt: `2027-02-${String((index % 20) + 5).padStart(2, '0')}T18:00:00.000Z`,
  priceInPaise: 120000,
  seatsAvailable: 40,
  ...overrides,
});

describe('AdminEventsPage (M13 backend pagination & UI fixes)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'admin-1', role: 'ADMIN' }));
  });

  it('omits Add event button inside main while keeping Add event in header, and paginates/filters via backend', async () => {
    const allEvents: PublicEvent[] = Array.from({ length: 8 }, (_, idx) =>
      makeEvent(idx + 1, {
        name: idx === 7 ? 'City Derby Final' : `Neon Parade ${idx + 1}`,
        venue: idx === 7 ? 'Metro Stadium' : `Riverfront Arena ${idx + 1}`,
        category: idx === 7 ? 'sports' : 'concert',
        seatsAvailable: idx === 7 ? 0 : 50,
      }),
    );

    const requestedUrls: string[] = [];
    server.use(
      http.get('/api/events/paginated', ({ request }) => {
        requestedUrls.push(request.url);
        const url = new URL(request.url);
        const page = Number(url.searchParams.get('page') ?? '1');
        const limit = Number(url.searchParams.get('limit') ?? '6');
        const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
        const category = url.searchParams.get('category');
        const status = url.searchParams.get('status');

        const filtered = allEvents.filter((item) => {
          if (q && !`${item.name} ${item.code} ${item.venue}`.toLowerCase().includes(q)) {
            return false;
          }
          if (category && item.category !== category) {
            return false;
          }
          if (status === 'on-sale' && item.seatsAvailable <= 0) {
            return false;
          }
          if (status === 'sold-out' && item.seatsAvailable > 0) {
            return false;
          }
          return true;
        });

        const totalPages = Math.max(1, Math.ceil(filtered.length / limit));
        const slice = filtered.slice((page - 1) * limit, page * limit);

        return HttpResponse.json({
          events: slice,
          pagination: {
            page,
            limit,
            totalItems: filtered.length,
            totalPages,
            hasNextPage: page < totalPages,
            hasPreviousPage: page > 1,
          },
          stats: {
            totalEvents: allEvents.length,
            onSaleCount: 7,
            soldOutCount: 1,
            totalSeatsAvailable: 350,
          },
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={['/admin']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /admin dashboard/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Neon Parade 1')).toBeInTheDocument();
    expect(screen.queryByText('City Derby Final')).not.toBeInTheDocument();

    // Add event link exists in header nav, NOT inside main dashboard body
    const nav = screen.getByRole('navigation', { name: /main navigation/i });
    expect(within(nav).getByRole('link', { name: /^add event$/i })).toHaveAttribute(
      'href',
      '/admin/new',
    );
    const main = screen.getByRole('main');
    expect(within(main).queryByRole('link', { name: /add event/i })).not.toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: /add event/i })).not.toBeInTheDocument();

    // Navigate to Page 2 via backend pagination
    await user.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(await screen.findByText('City Derby Final')).toBeInTheDocument();
    expect(screen.getByText(/showing 7 to 8 of 8 events/i)).toBeInTheDocument();

    // Filter by search text -> resets to page 1 and passes q to backend
    await user.type(screen.getByLabelText(/search events/i), 'Derby');
    await waitFor(() => {
      const last = new URL(requestedUrls[requestedUrls.length - 1] ?? 'http://localhost');
      expect(last.searchParams.get('q')).toBe('Derby');
      expect(last.searchParams.get('page')).toBe('1');
    });
    expect(screen.getByText('City Derby Final')).toBeInTheDocument();

    // Clear search and filter by category and status
    await user.clear(screen.getByLabelText(/search events/i));
    await user.selectOptions(screen.getByLabelText(/category/i), 'sports');
    await user.selectOptions(screen.getByLabelText(/status/i), 'sold-out');
    await waitFor(() => {
      const last = new URL(requestedUrls[requestedUrls.length - 1] ?? 'http://localhost');
      expect(last.searchParams.get('category')).toBe('sports');
      expect(last.searchParams.get('status')).toBe('sold-out');
    });

    await user.selectOptions(screen.getByLabelText(/category/i), 'all');
    await user.selectOptions(screen.getByLabelText(/status/i), 'all');
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('deletes an event via inline confirmation and refreshes backend page', async () => {
    let currentEvents = [makeEvent(1, { name: 'Jazz on the Terrace' })];
    let deletedId = '';

    server.use(
      http.get('/api/events/paginated', () =>
        HttpResponse.json({
          events: currentEvents,
          pagination: {
            page: 1,
            limit: 6,
            totalItems: currentEvents.length,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
          stats: {
            totalEvents: currentEvents.length,
            onSaleCount: currentEvents.length,
            soldOutCount: 0,
            totalSeatsAvailable: currentEvents.length * 40,
          },
        }),
      ),
      http.delete('/api/events/:id', ({ params }) => {
        deletedId = String(params['id'] ?? '');
        currentEvents = currentEvents.filter((item) => item.id !== deletedId);
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    render(<App initialEntries={['/admin']} />);

    expect(await screen.findByText('Jazz on the Terrace')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /delete jazz on the terrace/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/delete “jazz on the terrace”\?/i);

    await user.click(screen.getByRole('button', { name: /yes, delete event/i }));

    await waitFor(() => {
      expect(deletedId).toBe('20000000-0000-4000-8000-000000000001');
      expect(screen.queryByText('Jazz on the Terrace')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('status')).toHaveTextContent(/was deleted/i);
  });

  it('shows clear conflict alert when backend returns 409 EVENT_HAS_BOOKINGS on delete', async () => {
    const event = makeEvent(1, { name: 'Sold Show' });

    server.use(
      http.get('/api/events/paginated', () =>
        HttpResponse.json({
          events: [event],
          pagination: {
            page: 1,
            limit: 6,
            totalItems: 1,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
          stats: {
            totalEvents: 1,
            onSaleCount: 1,
            soldOutCount: 0,
            totalSeatsAvailable: 40,
          },
        }),
      ),
      http.delete('/api/events/:id', () =>
        HttpResponse.json(
          {
            statusCode: 409,
            code: 'EVENT_HAS_BOOKINGS',
            message: 'Cannot delete an event with existing bookings',
          },
          { status: 409 },
        ),
      ),
    );

    const user = userEvent.setup();
    render(<App initialEntries={['/admin']} />);

    expect(await screen.findByText('Sold Show')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /delete sold show/i }));
    await user.click(screen.getByRole('button', { name: /yes, delete event/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /can’t be deleted|existing bookings/i,
    );
    expect(screen.getByText('Sold Show')).toBeInTheDocument();
  });

  it('M14: uses Ticket skeleton on table load, Perforated progress on pagination, Tear (no coin) on delete, and never uses Ticket printer/Payment/QR', async () => {
    const allEvents = Array.from({ length: 8 }, (_, idx) =>
      makeEvent(idx + 1, { name: `Table Event ${idx + 1}` }),
    );

    server.use(
      http.get('/api/events/paginated', async ({ request }) => {
        await delay(100);
        const url = new URL(request.url);
        const page = Number(url.searchParams.get('page') ?? '1');
        const limit = Number(url.searchParams.get('limit') ?? '6');
        const slice = allEvents.slice((page - 1) * limit, page * limit);
        return HttpResponse.json({
          events: slice,
          pagination: {
            page,
            limit,
            totalItems: allEvents.length,
            totalPages: 2,
            hasNextPage: page < 2,
            hasPreviousPage: page > 1,
          },
          stats: {
            totalEvents: allEvents.length,
            onSaleCount: allEvents.length,
            soldOutCount: 0,
            totalSeatsAvailable: allEvents.length * 40,
          },
        });
      }),
      http.delete('/api/events/:id', async () => {
        await delay(120);
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={['/admin']} />);

    // Initial table load uses Ticket skeleton, NEVER Ticket printer
    await waitFor(() => {
      expect(container.querySelector('[data-encore-loader="skel"]')).toBeInTheDocument();
    });
    expect(container.querySelector('[data-encore-loader="print"]')).not.toBeInTheDocument();
    expect(container.querySelector('[data-encore-loader="pay"]')).not.toBeInTheDocument();
    expect(container.querySelector('[data-encore-loader="qr"]')).not.toBeInTheDocument();

    expect(await screen.findByText('Table Event 1')).toBeInTheDocument();

    // Page change shows Perforated progress
    await user.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(container.querySelector('[data-encore-loader="bar"]')).toBeInTheDocument();
    expect(await screen.findByText('Table Event 7')).toBeInTheDocument();

    // Deleting event shows Tear and refund WITHOUT coin
    await user.click(screen.getByRole('button', { name: /delete table event 7/i }));
    await user.click(screen.getByRole('button', { name: /yes, delete event/i }));
    expect(container.querySelector('[data-encore-loader="tear"]')).toBeInTheDocument();
    expect(container.querySelector('.encore-coin')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/was deleted/i);
    });
  });
});
