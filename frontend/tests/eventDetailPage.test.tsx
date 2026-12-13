import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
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
      http.get(`/api/events/${EVENT_ID}/seats`, () =>
        HttpResponse.json({
          eventId: EVENT_ID,
          seatsAvailable: 4,
          takenSeats: [],
          mySeats: [],
        }),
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
              seats: ['A1', 'A2'],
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
              seats: ['A1', 'A2'],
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
      expect(submittedBody).toEqual({ tickets: 2, seats: ['A1', 'A2'] });
    });

    expect(
      await screen.findByRole('heading', { level: 1, name: /my tickets/i }),
    ).toBeInTheDocument();
  });

  it('fetches live seats, marks taken/my seats, and refreshes on SEAT_ALREADY_TAKEN', async () => {
    let seatsCalls = 0;

    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [sampleEvent], truncated: false, limit: 500 }),
      ),
      http.get(`/api/events/${EVENT_ID}/seats`, () => {
        seatsCalls += 1;
        if (seatsCalls === 1) {
          return HttpResponse.json({
            eventId: EVENT_ID,
            seatsAvailable: 4,
            takenSeats: ['A3'],
            mySeats: ['A1'],
          });
        }
        return HttpResponse.json({
          eventId: EVENT_ID,
          seatsAvailable: 3,
          takenSeats: ['A2', 'A3'],
          mySeats: ['A1'],
        });
      }),
      http.post(`/api/events/${EVENT_ID}/book`, () =>
        HttpResponse.json(
          {
            statusCode: 409,
            code: 'SEAT_ALREADY_TAKEN',
            message: 'One or more selected seats are already taken',
          },
          { status: 409 },
        ),
      ),
    );

    const user = userEvent.setup();
    render(<App initialEntries={[`/events/${EVENT_ID}`]} />);

    expect(
      await screen.findByRole('button', { name: /seat a1, already booked by you/i }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: /seat a3, taken/i })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /book 1 ticket/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already taken/i);

    await waitFor(() => {
      expect(seatsCalls).toBeGreaterThanOrEqual(2);
    });
    expect(await screen.findByRole('button', { name: /seat a2, taken/i })).toBeDisabled();
  });

  it('shows clear conflict message when backend returns SOLD_OUT or INSUFFICIENT_SEATS', async () => {
    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [sampleEvent], truncated: false, limit: 500 }),
      ),
      http.get(`/api/events/${EVENT_ID}/seats`, () =>
        HttpResponse.json({
          eventId: EVENT_ID,
          seatsAvailable: 4,
          takenSeats: [],
          mySeats: [],
        }),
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
      http.get(`/api/events/${EVENT_ID}/seats`, () =>
        HttpResponse.json({
          eventId: EVENT_ID,
          seatsAvailable: 0,
          takenSeats: ['A1', 'A2', 'A3', 'A4'],
          mySeats: [],
        }),
      ),
    );

    render(<App initialEntries={[`/events/${EVENT_ID}`]} />);
    expect(await screen.findByRole('button', { name: /sold out/i })).toBeDisabled();
  });

  it('M14: shows Seat wave on open, Payment stamp + Button ticket while paying, and Ticket printer after payment', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    try {
      server.use(
        http.get('/api/events', async () => {
          await delay(80);
          return HttpResponse.json({ events: [sampleEvent], truncated: false, limit: 500 });
        }),
        http.get(`/api/events/${EVENT_ID}/seats`, () =>
          HttpResponse.json({
            eventId: EVENT_ID,
            seatsAvailable: 4,
            takenSeats: [],
            mySeats: [],
          }),
        ),
        http.post(`/api/events/${EVENT_ID}/book`, async () => {
          await delay(140);
          return HttpResponse.json(
            {
              booking: {
                id: '30000000-0000-4000-8000-000000000001',
                userId: 'user-1',
                eventId: EVENT_ID,
                tickets: 1,
                seats: ['A1'],
                totalInPaise: 150000,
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
          HttpResponse.json({ bookings: [], truncated: false, limit: 500 }),
        ),
      );

      const user = userEvent.setup();
      const { container } = render(<App initialEntries={[`/events/${EVENT_ID}`]} />);

      // Opening event -> Seat wave (once session restore finishes and event/seats load)
      await waitFor(() => {
        expect(container.querySelector('[data-encore-loader="seats"]')).toBeInTheDocument();
      });
      const bookBtn = await screen.findByRole('button', { name: /book 1 ticket/i });

      await user.click(bookBtn);

      // Confirming payment -> Payment stamp + Button ticket busy
      expect(container.querySelector('[data-encore-loader="pay"]')).toBeInTheDocument();
      expect(bookBtn).toHaveClass('encore-btn-ticket', 'is-busy');

      // After payment -> Ticket printer before redirect
      await waitFor(() => {
        expect(container.querySelector('[data-encore-loader="print"]')).toBeInTheDocument();
      });

      expect(
        await screen.findByRole('heading', { level: 1, name: /my tickets/i }),
      ).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
