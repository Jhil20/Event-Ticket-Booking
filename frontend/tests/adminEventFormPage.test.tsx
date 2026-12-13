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

const existingEvent: PublicEvent = {
  id: '40000000-0000-4000-8000-000000000001',
  code: 'SYMPH-27',
  name: 'Symphony Under Stars',
  venue: 'Riverfront Arena',
  category: 'concert',
  startsAt: '2027-04-15T18:00:00.000Z',
  priceInPaise: 320000,
  seatsAvailable: 120,
};

describe('AdminEventFormPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'admin-1', role: 'ADMIN' }));
  });

  it('validates fields, previews live Rows x Cols seat map, and creates an event via POST /api/events', async () => {
    let createdBody: Record<string, unknown> | null = null;
    const createdEvent: PublicEvent = {
      ...existingEvent,
      id: '40000000-0000-4000-8000-000000000099',
      code: 'JAZZ-2027',
      name: 'Jazz on the Terrace',
      venue: 'Skyline Rooftop',
      category: 'concert',
      priceInPaise: 150000,
      seatsAvailable: 80,
    };

    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [createdEvent], truncated: false, limit: 500 }),
      ),
      http.get(`/api/events/${createdEvent.id}/seats`, () =>
        HttpResponse.json({
          eventId: createdEvent.id,
          seatsAvailable: 80,
          takenSeats: [],
          mySeats: [],
        }),
      ),
      http.post('/api/events', async ({ request }) => {
        createdBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            event: {
              ...createdEvent,
              createdAt: '2026-12-13T10:00:00.000Z',
              updatedAt: '2026-12-13T10:00:00.000Z',
            },
          },
          { status: 201 },
        );
      }),
    );

    const user = userEvent.setup();
    const { container } = render(<App initialEntries={['/admin/new']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /add event/i }),
    ).toBeInTheDocument();

    // Submit empty form to trigger validation
    await user.click(screen.getByRole('button', { name: /^add event$/i }));
    expect(await screen.findByText(/enter the event code/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/event code/i), 'jazz-2027');
    await user.type(screen.getByLabelText(/event name/i), 'Jazz on the Terrace');
    await user.type(screen.getByLabelText(/venue/i), 'Skyline Rooftop');
    await user.type(screen.getByLabelText(/ticket price/i), '1500');

    const rowsInput = screen.getByLabelText(/rows \(1 to 26\)/i);
    const colsInput = screen.getByLabelText(/seats per row \(1 to 40\)/i);
    await user.clear(rowsInput);
    await user.type(rowsInput, '8');
    await user.clear(colsInput);
    await user.type(colsInput, '10');

    expect(screen.getByText('80')).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();

    await user.click(screen.getByRole('button', { name: /^add event$/i }));

    await waitFor(() => {
      expect(createdBody).not.toBeNull();
    });
    expect(createdBody).toMatchObject({
      code: 'JAZZ-2027',
      name: 'Jazz on the Terrace',
      venue: 'Skyline Rooftop',
      category: 'concert',
      priceInPaise: 150000,
      seatsAvailable: 80,
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: /jazz on the terrace/i }),
    ).toBeInTheDocument();
  }, 30_000);

  it('prefills existing event in edit mode and submits PUT /api/events/:id without seatsAvailable', async () => {
    let updatedBody: Record<string, unknown> | null = null;

    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [existingEvent], truncated: false, limit: 500 }),
      ),
      http.get(`/api/events/${existingEvent.id}/seats`, () =>
        HttpResponse.json({
          eventId: existingEvent.id,
          seatsAvailable: 120,
          takenSeats: [],
          mySeats: [],
        }),
      ),
      http.put(`/api/events/${existingEvent.id}`, async ({ request }) => {
        updatedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          event: {
            ...existingEvent,
            name: 'Symphony Under Stars — VIP',
            createdAt: '2026-12-13T10:00:00.000Z',
            updatedAt: '2026-12-13T10:05:00.000Z',
          },
        });
      }),
    );

    const user = userEvent.setup();
    render(<App initialEntries={[`/admin/events/${existingEvent.id}/edit`]} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /edit event/i }),
    ).toBeInTheDocument();

    const nameInput = screen.getByLabelText(/event name/i);
    expect(nameInput).toHaveValue('Symphony Under Stars');

    await user.clear(nameInput);
    await user.type(nameInput, 'Symphony Under Stars — VIP');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => {
      expect(updatedBody).not.toBeNull();
    });
    expect(updatedBody).not.toHaveProperty('seatsAvailable');
    expect(updatedBody).toMatchObject({
      code: 'SYMPH-27',
      name: 'Symphony Under Stars — VIP',
    });
  });

  it('blocks non-admin USER from accessing /admin/new', async () => {
    saveStoredToken(createTestJwt({ sub: 'user-1', role: 'USER' }));
    render(<App initialEntries={['/admin/new']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /access denied|unauthorized/i }),
    ).toBeInTheDocument();
  });
});
