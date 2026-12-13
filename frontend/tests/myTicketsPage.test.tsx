import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { saveStoredToken } from '../src/auth/tokenStorage';
import type { MyBookingItem } from '../src/api/bookingsApi';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

const BOOKING_UP_ID = '40000000-0000-4000-8000-000000000001';
const BOOKING_PAST_ID = '40000000-0000-4000-8000-000000000002';
const BOOKING_CAN_ID = '40000000-0000-4000-8000-000000000003';

const baseBookings: MyBookingItem[] = [
  {
    id: BOOKING_UP_ID,
    tickets: 2,
    seats: ['A1', 'A2'],
    totalInPaise: 300000,
    status: 'CONFIRMED',
    bookedAt: '2026-12-12T10:00:00.000Z',
    cancelledAt: null,
    canCancel: true,
    event: {
      id: 'e-up',
      code: 'ENC-UP',
      name: 'Neon Parade Live',
      venue: 'Riverfront Arena',
      startsAt: '2027-03-01T18:00:00.000Z',
    },
  },
  {
    id: BOOKING_PAST_ID,
    tickets: 1,
    seats: [],
    totalInPaise: 45000,
    status: 'CONFIRMED',
    bookedAt: '2026-11-01T10:00:00.000Z',
    cancelledAt: null,
    canCancel: false,
    event: {
      id: 'e-past',
      code: 'ENC-PST',
      name: 'Retro Classics Night',
      venue: 'Civic Hall',
      startsAt: '2026-11-15T18:00:00.000Z',
    },
  },
  {
    id: BOOKING_CAN_ID,
    tickets: 3,
    seats: ['B1', 'B2', 'B3'],
    totalInPaise: 270000,
    status: 'CANCELLED',
    bookedAt: '2026-12-01T10:00:00.000Z',
    cancelledAt: '2026-12-02T10:00:00.000Z',
    canCancel: false,
    event: {
      id: 'e-can',
      code: 'ENC-CAN',
      name: 'Derby Qualifier',
      venue: 'Metro Stadium',
      startsAt: '2027-04-01T18:00:00.000Z',
    },
  },
];

describe('MyTicketsPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'user-1', role: 'USER' }));
  });

  it('groups bookings into Upcoming, Past, and Cancelled tabs with accurate backend fields', async () => {
    server.use(
      http.get('/api/bookings/me', () =>
        HttpResponse.json({ bookings: baseBookings, truncated: false, limit: 500 }),
      ),
    );

    const user = userEvent.setup();
    render(<App initialEntries={['/tickets']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /my tickets/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Neon Parade Live')).toBeInTheDocument();
    expect(screen.getByText(/paid ₹3,000/i)).toBeInTheDocument();
    expect(screen.getByText(/2 tickets/i)).toBeInTheDocument();
    expect(screen.getByText(/seats a1, a2/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel booking/i })).toBeInTheDocument();

    // No fake refund tiers or fake Gate 4
    expect(screen.queryByText(/gate 4/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/refund/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /past \(1\)/i }));
    expect(screen.getByText('Retro Classics Night')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel booking/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /cancelled \(1\)/i }));
    expect(screen.getByText('Derby Qualifier')).toBeInTheDocument();
    expect(screen.getByText(/void/i)).toBeInTheDocument();
  });

  it('supports inline cancellation confirmation and moves booking to Cancelled tab', async () => {
    server.use(
      http.get('/api/bookings/me', () =>
        HttpResponse.json({ bookings: baseBookings, truncated: false, limit: 500 }),
      ),
      http.post(`/api/bookings/${BOOKING_UP_ID}/cancel`, () =>
        HttpResponse.json({
          booking: {
            ...baseBookings[0],
            status: 'CANCELLED',
            cancelledAt: '2026-12-13T12:00:00.000Z',
            canCancel: false,
          },
        }),
      ),
    );

    const user = userEvent.setup();
    render(<App initialEntries={['/tickets']} />);

    await user.click(await screen.findByRole('button', { name: /cancel booking/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/seats will be released/i);

    await user.click(screen.getByRole('button', { name: /keep my tickets/i }));
    expect(screen.queryByRole('button', { name: /yes, cancel booking/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /cancel booking/i }));
    await user.click(screen.getByRole('button', { name: /yes, cancel booking/i }));

    expect(await screen.findByRole('tab', { name: /cancelled \(2\)/i })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('Neon Parade Live')).toBeInTheDocument();
  });

  it('shows cancellation closed notice when canCancel is false on an upcoming booking', async () => {
    server.use(
      http.get('/api/bookings/me', () =>
        HttpResponse.json({
          bookings: [{ ...baseBookings[0], canCancel: false }],
          truncated: false,
          limit: 500,
        }),
      ),
    );

    render(<App initialEntries={['/tickets']} />);
    expect(await screen.findByText(/cancellation closed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel booking/i })).not.toBeInTheDocument();
  });

  it('M14: shows QR assembling while loading bookings and Tear and refund (with coin) while cancelling', async () => {
    server.use(
      http.get('/api/bookings/me', async () => {
        await delay(100);
        return HttpResponse.json({ bookings: baseBookings, truncated: false, limit: 500 });
      }),
      http.post(`/api/bookings/${BOOKING_UP_ID}/cancel`, async () => {
        await delay(140);
        return HttpResponse.json({
          booking: {
            ...baseBookings[0],
            status: 'CANCELLED',
            cancelledAt: '2026-12-13T12:00:00.000Z',
            canCancel: false,
          },
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={['/tickets']} />);

    // Initial load -> QR assembling (once session restore finishes and bookings load)
    await waitFor(() => {
      expect(container.querySelector('[data-encore-loader="qr"]')).toBeInTheDocument();
    });
    await user.click(await screen.findByRole('button', { name: /cancel booking/i }));
    await user.click(screen.getByRole('button', { name: /yes, cancel booking/i }));

    // Cancelling -> Tear and refund with coin
    expect(container.querySelector('[data-encore-loader="tear"]')).toBeInTheDocument();
    expect(container.querySelector('.encore-coin')).toBeInTheDocument();

    expect(await screen.findByRole('tab', { name: /cancelled \(2\)/i })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});
