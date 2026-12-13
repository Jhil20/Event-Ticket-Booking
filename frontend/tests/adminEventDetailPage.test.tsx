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

const sampleEvent: PublicEvent = {
  id: '30000000-0000-4000-8000-000000000001',
  code: 'NEON-01',
  name: 'Neon Parade Live',
  venue: 'Riverfront Arena',
  category: 'concert',
  startsAt: '2027-03-10T18:00:00.000Z',
  priceInPaise: 240000,
  seatsAvailable: 10,
};

describe('AdminEventDetailPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'admin-1', role: 'ADMIN' }));
  });

  it('displays event details, live seat map occupancy, and allows adding seats', async () => {
    let currentSeatsAvailable = 10;
    let addedSeatsPayload: unknown = null;

    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({
          events: [{ ...sampleEvent, seatsAvailable: currentSeatsAvailable }],
          truncated: false,
          limit: 500,
        }),
      ),
      http.get(`/api/events/${sampleEvent.id}/seats`, () =>
        HttpResponse.json({
          eventId: sampleEvent.id,
          seatsAvailable: currentSeatsAvailable,
          takenSeats: ['A1', 'A2'],
          mySeats: [],
        }),
      ),
      http.post(`/api/events/${sampleEvent.id}/add-seats`, async ({ request }) => {
        const body = (await request.json()) as { seats: number };
        addedSeatsPayload = body;
        currentSeatsAvailable += body.seats;
        return HttpResponse.json({
          event: {
            ...sampleEvent,
            seatsAvailable: currentSeatsAvailable,
            createdAt: '2026-12-13T10:00:00.000Z',
            updatedAt: '2026-12-13T10:05:00.000Z',
          },
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={[`/admin/events/${sampleEvent.id}`]} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /neon parade live/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/NEON-01/)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /seat map/i })).toBeInTheDocument();

    // Uses scoped .encore-admin-hero instead of landing-page .encore-hero
    expect(container.querySelector('.encore-admin-hero')).toBeInTheDocument();
    expect(container.querySelector('.encore-hero')).not.toBeInTheDocument();

    // Admin seat map shows Free / Booked legend (not customer "Yours now" / "Already booked by you")
    expect(screen.getByText(/^free$/i)).toBeInTheDocument();
    expect(screen.getByText(/^booked$/i)).toBeInTheDocument();
    expect(screen.queryByText(/already booked by you/i)).not.toBeInTheDocument();

    const addInput = screen.getByLabelText(/seats to add/i);
    await user.clear(addInput);
    await user.type(addInput, '15');
    await user.click(screen.getByRole('button', { name: /^add seats$/i }));

    await waitFor(() => {
      expect(addedSeatsPayload).toEqual({ seats: 15 });
    });
    expect(await screen.findByRole('status')).toHaveTextContent(/added 15 seats/i);
    expect(screen.getByText('25')).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('blocks deletion inline when event has booked seats', async () => {
    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [sampleEvent], truncated: false, limit: 500 }),
      ),
      http.get(`/api/events/${sampleEvent.id}/seats`, () =>
        HttpResponse.json({
          eventId: sampleEvent.id,
          seatsAvailable: 10,
          takenSeats: ['A1', 'B3'],
          mySeats: [],
        }),
      ),
    );

    const user = userEvent.setup();
    render(<App initialEntries={[`/admin/events/${sampleEvent.id}`]} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /neon parade live/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/can’t be deleted/i);
    expect(alert).toHaveTextContent(/2 booked seats/i);
  });

  it('M14: shows Seat wave when opening event seat map, Button ticket on Add seats, and Tear (no coin) on delete', async () => {
    server.use(
      http.get('/api/events', async () => {
        await delay(90);
        return HttpResponse.json({ events: [sampleEvent], truncated: false, limit: 500 });
      }),
      http.get(`/api/events/${sampleEvent.id}/seats`, () =>
        HttpResponse.json({
          eventId: sampleEvent.id,
          seatsAvailable: 10,
          takenSeats: [],
          mySeats: [],
        }),
      ),
      http.post(`/api/events/${sampleEvent.id}/add-seats`, async () => {
        await delay(120);
        return HttpResponse.json({
          event: {
            ...sampleEvent,
            seatsAvailable: 20,
            createdAt: '2026-12-13T10:00:00.000Z',
            updatedAt: '2026-12-13T10:05:00.000Z',
          },
        });
      }),
      http.delete(`/api/events/${sampleEvent.id}`, async () => {
        await delay(120);
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={[`/admin/events/${sampleEvent.id}`]} />);

    // Opening admin event uses Seat wave (never Ticket printer)
    await waitFor(() => {
      expect(container.querySelector('[data-encore-loader="seats"]')).toBeInTheDocument();
    });
    expect(container.querySelector('[data-encore-loader="print"]')).not.toBeInTheDocument();

    expect(
      await screen.findByRole('heading', { level: 1, name: /neon parade live/i }),
    ).toBeInTheDocument();

    // Add seats uses Button ticket busy state
    await user.click(screen.getByRole('button', { name: /^add seats$/i }));
    expect(screen.getByRole('button', { name: /adding/i })).toHaveClass(
      'encore-btn-ticket',
      'is-busy',
    );
    expect(await screen.findByRole('status')).toHaveTextContent(/added 10 seats/i);

    // Deleting event uses Tear without coin
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    await user.click(screen.getByRole('button', { name: /yes, delete event/i }));
    expect(container.querySelector('[data-encore-loader="tear"]')).toBeInTheDocument();
    expect(container.querySelector('.encore-coin')).not.toBeInTheDocument();
  });
});
