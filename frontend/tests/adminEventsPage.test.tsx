import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe, toHaveNoViolations } from 'jest-axe';
import { http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { saveStoredToken } from '../src/auth/tokenStorage';
import type { PublicEvent } from '../src/api/eventsApi';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

expect.extend(toHaveNoViolations);

const makeEvent = (index: number, overrides: Partial<PublicEvent> = {}): PublicEvent => ({
  id: `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  code: `ADM-${String(index).padStart(3, '0')}`,
  name: `Admin Show ${index}`,
  venue: `Venue ${index}`,
  category: 'concert',
  startsAt: `2027-02-${String((index % 20) + 5).padStart(2, '0')}T18:00:00.000Z`,
  priceInPaise: 120000,
  seatsAvailable: 40,
  ...overrides,
});

describe('AdminEventsPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'admin-1', role: 'ADMIN' }));
  });

  it('renders admin stats and events table, and supports search, category, and status filters', async () => {
    const events: PublicEvent[] = [
      makeEvent(1, {
        code: 'NEON-01',
        name: 'Neon Parade Live',
        venue: 'Riverfront Arena',
        category: 'concert',
        priceInPaise: 240000,
        seatsAvailable: 50,
      }),
      makeEvent(2, {
        code: 'DERBY-02',
        name: 'City Derby Final',
        venue: 'Metro Stadium',
        category: 'sports',
        priceInPaise: 180000,
        seatsAvailable: 0,
      }),
    ];

    server.use(
      http.get('/api/events', () => HttpResponse.json({ events, truncated: false, limit: 500 })),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={['/admin']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /admin dashboard/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Neon Parade Live')).toBeInTheDocument();
    expect(screen.getByText('City Derby Final')).toBeInTheDocument();
    expect(screen.getByText('2 events')).toBeInTheDocument();

    // Filter by search text
    await user.type(screen.getByLabelText(/search events/i), 'Derby');
    expect(screen.queryByText('Neon Parade Live')).not.toBeInTheDocument();
    expect(screen.getByText('City Derby Final')).toBeInTheDocument();
    expect(screen.getByText('1 event')).toBeInTheDocument();

    // Clear search and filter by category
    await user.clear(screen.getByLabelText(/search events/i));
    await user.selectOptions(screen.getByLabelText(/category/i), 'concert');
    expect(screen.getByText('Neon Parade Live')).toBeInTheDocument();
    expect(screen.queryByText('City Derby Final')).not.toBeInTheDocument();

    // Reset category and filter by Sold out status
    await user.selectOptions(screen.getByLabelText(/category/i), 'all');
    await user.selectOptions(screen.getByLabelText(/status/i), 'sold-out');
    expect(screen.queryByText('Neon Parade Live')).not.toBeInTheDocument();
    expect(screen.getByText('City Derby Final')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/status/i), 'all');
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('deletes an unbooked event via inline confirmation and removes it from the table', async () => {
    const event = makeEvent(1, { name: 'Jazz on the Terrace' });
    let deletedId = '';

    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [event], truncated: false, limit: 500 }),
      ),
      http.delete('/api/events/:id', ({ params }) => {
        deletedId = String(params['id'] ?? '');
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
      expect(deletedId).toBe(event.id);
    });
    expect(screen.queryByText('Jazz on the Terrace')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/was deleted/i);
  });

  it('shows clear conflict alert when backend returns 409 EVENT_HAS_BOOKINGS on delete', async () => {
    const event = makeEvent(1, { name: 'Sold Show' });

    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [event], truncated: false, limit: 500 }),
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
});
