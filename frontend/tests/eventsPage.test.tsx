import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { saveStoredToken } from '../src/auth/tokenStorage';
import type { PublicEvent } from '../src/api/eventsApi';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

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

describe('EventsPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'user-1', role: 'USER' }));
  });

  it('loads and displays upcoming events with formatted INR prices and pagination (6 per page)', async () => {
    const events = Array.from({ length: 8 }, (_, idx) =>
      makeEvent(idx + 1, {
        name: `Encore Event ${idx + 1}`,
        priceInPaise: (idx + 1) * 50000,
        category: idx % 2 === 0 ? 'concert' : 'theatre',
      }),
    );

    server.use(
      http.get('/api/events', () => HttpResponse.json({ events, truncated: false, limit: 500 })),
    );

    const user = userEvent.setup();
    render(<App initialEntries={['/events']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /upcoming events/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Encore Event 1')).toBeInTheDocument();
    expect(screen.getByText('₹500')).toBeInTheDocument();
    expect(screen.getByText('8 events')).toBeInTheDocument();
    expect(screen.queryByText('Encore Event 7')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(await screen.findByText('Encore Event 7')).toBeInTheDocument();
    expect(screen.queryByText('Encore Event 1')).not.toBeInTheDocument();
  });

  it('filters using backend search params for name, venue, and category', async () => {
    const capturedUrls: string[] = [];
    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({
          events: [makeEvent(1, { name: 'Jazz Night', venue: 'Skyline', category: 'concert' })],
          truncated: false,
          limit: 500,
        }),
      ),
      http.get('/api/events/search', ({ request }) => {
        capturedUrls.push(request.url);
        return HttpResponse.json({
          events: [
            makeEvent(2, { name: 'City Derby', venue: 'Metro Stadium', category: 'sports' }),
          ],
          truncated: false,
          limit: 500,
        });
      }),
    );

    const user = userEvent.setup();
    render(<App initialEntries={['/events']} />);
    expect(await screen.findByText('Jazz Night')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^sports$/i }));
    expect(await screen.findByText('City Derby')).toBeInTheDocument();

    await waitFor(() => {
      const last = capturedUrls[capturedUrls.length - 1];
      expect(last).toContain('category=sports');
    });

    await user.type(screen.getByLabelText(/search by event name/i), 'Derby');
    await user.click(screen.getByRole('button', { name: /^venue$/i }));
    await user.type(screen.getByLabelText(/search by venue/i), 'Metro');

    await waitFor(() => {
      const last = new URL(capturedUrls[capturedUrls.length - 1] ?? 'http://localhost');
      expect(last.searchParams.get('name')).toBe('Derby');
      expect(last.searchParams.get('venue')).toBe('Metro');
      expect(last.searchParams.get('category')).toBe('sports');
    });
  });

  it('shows empty state and truncation warning when truncated is true', async () => {
    server.use(
      http.get('/api/events', () => HttpResponse.json({ events: [], truncated: true, limit: 500 })),
    );

    render(<App initialEntries={['/events']} />);
    expect(await screen.findByText(/no events match/i)).toBeInTheDocument();
    expect(screen.getByText(/first 500 events/i)).toBeInTheDocument();
  });

  it('displays an error alert when the backend fails', async () => {
    server.use(
      http.get('/api/events', () =>
        HttpResponse.json(
          { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Database unavailable' },
          { status: 500 },
        ),
      ),
    );

    render(<App initialEntries={['/events']} />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
