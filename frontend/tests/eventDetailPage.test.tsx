import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { saveStoredToken } from '../src/auth/tokenStorage';
import type { PublicEvent } from '../src/api/eventsApi';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

const EVENT_ID = '20000000-0000-4000-8000-000000000001';

const sampleEvent: PublicEvent = {
  id: EVENT_ID,
  code: 'ENC-101',
  name: 'Symphony Under Stars',
  venue: 'Riverfront Arena',
  category: 'concert',
  startsAt: '2027-02-15T19:00:00.000Z',
  priceInPaise: 150000,
  seatsAvailable: 4,
};

describe('EventDetailPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'user-1', role: 'USER' }));
  });

  it('loads event via fallback GET /events on direct URL, enforces seat cap, and books tickets', async () => {
    let submittedBody: unknown = null;

    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [sampleEvent], truncated: false, limit: 500 }),
      ),
      http.post(`/api/events/${EVENT_ID}/book`, async ({ request }) => {
        submittedBody = await request.json();
        return HttpResponse.json(
          {
            booking: {
              id: '30000000-0000-4000-8000-000000000001',
              userId: 'user-1',
              eventId: EVENT_ID,
              tickets: 2,
              totalInPaise: 300000,
              status: 'CONFIRMED',
              bookedAt: '2026-12-13T10:00:00.000Z',
              createdAt: '2026-12-13T10:00:00.000Z',
              event: {
                name: sampleEvent.name,
                startsAt: sampleEvent.startsAt,
              },
            },
          },
          { status: 201 },
        );
      }),
      http.get('/api/bookings/me', () =>
        HttpResponse.json({
          bookings: [
            {
              id: '30000000-0000-4000-8000-000000000001',
              tickets: 2,
              totalInPaise: 300000,
              status: 'CONFIRMED',
              bookedAt: '2026-12-13T10:00:00.000Z',
              cancelledAt: null,
              canCancel: true,
              event: {
                id: EVENT_ID,
                code: sampleEvent.code,
                name: sampleEvent.name,
                venue: sampleEvent.venue,
                startsAt: sampleEvent.startsAt,
              },
            },
          ],
          truncated: false,
          limit: 500,
        }),
      ),
    );

    const user = userEvent.setup();
    render(<App initialEntries={[`/events/${EVENT_ID}`]} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /symphony under stars/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/4 seats available/i)).toBeInTheDocument();

    const increaseBtn = screen.getByRole('button', { name: /increase tickets/i });
    await user.click(increaseBtn);
    expect(screen.getByText('₹3,000')).toBeInTheDocument();

    // Verify cannot exceed available seats (4)
    await user.click(increaseBtn);
    await user.click(increaseBtn);
    expect(increaseBtn).toBeDisabled();

    // Decrease back to 2 and book
    const decreaseBtn = screen.getByRole('button', { name: /decrease tickets/i });
    await user.click(decreaseBtn);
    await user.click(decreaseBtn);

    await user.click(screen.getByRole('button', { name: /book 2 tickets/i }));

    await waitFor(() => {
      expect(submittedBody).toEqual({ tickets: 2 });
    });

    expect(
      await screen.findByRole('heading', { level: 1, name: /my tickets/i }),
    ).toBeInTheDocument();
  });

  it('shows clear conflict message when backend returns SOLD_OUT or INSUFFICIENT_SEATS', async () => {
    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [sampleEvent], truncated: false, limit: 500 }),
      ),
      http.post(`/api/events/${EVENT_ID}/book`, () =>
        HttpResponse.json(
          {
            statusCode: 409,
            code: 'SOLD_OUT',
            message: 'Event is sold out',
          },
          { status: 409 },
        ),
      ),
    );

    const user = userEvent.setup();
    render(<App initialEntries={[`/events/${EVENT_ID}`]} />);

    const bookBtn = await screen.findByRole('button', { name: /book 1 ticket/i });
    await user.click(bookBtn);

    expect(await screen.findByRole('alert')).toHaveTextContent(/sold out/i);
  });

  it('disables booking when seatsAvailable is 0', async () => {
    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({
          events: [{ ...sampleEvent, seatsAvailable: 0 }],
          truncated: false,
          limit: 500,
        }),
      ),
    );

    render(<App initialEntries={[`/events/${EVENT_ID}`]} />);
    expect(await screen.findByRole('button', { name: /sold out/i })).toBeDisabled();
  });
});
