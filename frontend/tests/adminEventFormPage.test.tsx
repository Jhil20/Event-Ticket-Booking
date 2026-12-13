import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe, toHaveNoViolations } from 'jest-axe';
import { delay, http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { saveStoredToken } from '../src/auth/tokenStorage';
import type { PublicEvent } from '../src/api/eventsApi';
import { resetGeneratedEventCodesForTest } from '../src/utils/eventCode';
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

describe('AdminEventFormPage (M13 auto-code, custom picker & edit seat map)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveStoredToken(createTestJwt({ sub: 'admin-1', role: 'ADMIN' }));
    resetGeneratedEventCodesForTest();
  });

  it('prefills a non-editable unique ENC-XXXXXX code on Add event, uses custom date-time picker, and submits POST /api/events', async () => {
    let createdBody: Record<string, unknown> | null = null;
    const createdEvent: PublicEvent = {
      ...existingEvent,
      id: '40000000-0000-4000-8000-000000000099',
      code: 'ENC-JAZZ27',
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
              code: String(createdBody['code'] ?? createdEvent.code),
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

    const codeInput = screen.getByLabelText(/event code/i) as HTMLInputElement;
    const generatedCode = codeInput.value;
    expect(generatedCode).toMatch(/^ENC-[A-Z0-9]{6}$/);
    expect(codeInput).toHaveAttribute('readonly');

    // Attempted typing does not change the non-editable event code
    await user.type(codeInput, 'TAMPER');
    expect(codeInput.value).toBe(generatedCode);

    // Submit without name/venue/price to trigger validation
    await user.click(screen.getByRole('button', { name: /^add event$/i }));
    expect(await screen.findByText(/enter the event name/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/event name/i), 'Jazz on the Terrace');
    await user.type(screen.getByLabelText(/venue/i), 'Skyline Rooftop');
    await user.type(screen.getByLabelText(/ticket price/i), '1500');

    // Custom date & time picker renders instead of native datetime-local
    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
    const dtTrigger = screen.getByRole('button', { name: /date and time/i });
    await user.click(dtTrigger);
    expect(screen.getByRole('dialog', { name: /choose date and time/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^done$/i }));

    const rowsInput = screen.getByLabelText(/rows \(1 to 26\)/i);
    const colsInput = screen.getByLabelText(/seats per row \(1 to 40\)/i);
    await user.clear(rowsInput);
    await user.type(rowsInput, '8');
    await user.clear(colsInput);
    await user.type(colsInput, '10');

    expect(screen.getByText('80')).toBeInTheDocument();
    expect(screen.getByText(/8 rows of 10 seats/i)).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();

    await user.click(screen.getByRole('button', { name: /^add event$/i }));

    await waitFor(() => {
      expect(createdBody).not.toBeNull();
    });
    expect(createdBody).toMatchObject({
      code: generatedCode,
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

  it('generates distinct ENC-XXXXXX codes on consecutive Add event visits', async () => {
    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [], truncated: false, limit: 500 }),
      ),
    );

    const firstRender = render(<App initialEntries={['/admin/new']} />);
    await screen.findByRole('heading', { level: 1, name: /add event/i });
    const firstCode = (screen.getByLabelText(/event code/i) as HTMLInputElement).value;
    firstRender.unmount();

    render(<App initialEntries={['/admin/new']} />);
    await screen.findByRole('heading', { level: 1, name: /add event/i });
    const secondCode = (screen.getByLabelText(/event code/i) as HTMLInputElement).value;

    expect(firstCode).toMatch(/^ENC-[A-Z0-9]{6}$/);
    expect(secondCode).toMatch(/^ENC-[A-Z0-9]{6}$/);
    expect(secondCode).not.toBe(firstCode);
  });

  it('prefills edit mode, shows read-only seat map preview from /api/events/:id/seats, and submits PUT without seatsAvailable', async () => {
    let updatedBody: Record<string, unknown> | null = null;

    server.use(
      http.get('/api/events', () =>
        HttpResponse.json({ events: [existingEvent], truncated: false, limit: 500 }),
      ),
      http.get(`/api/events/${existingEvent.id}/seats`, () =>
        HttpResponse.json({
          eventId: existingEvent.id,
          seatsAvailable: 118,
          takenSeats: ['A1', 'A2'],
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
    const { container } = render(
      <App initialEntries={[`/admin/events/${existingEvent.id}/edit`]} />,
    );

    expect(
      await screen.findByRole('heading', { level: 1, name: /edit event/i }),
    ).toBeInTheDocument();

    const codeInput = screen.getByLabelText(/event code/i) as HTMLInputElement;
    expect(codeInput).toHaveValue('SYMPH-27');
    expect(codeInput).toHaveAttribute('readonly');

    const nameInput = screen.getByLabelText(/event name/i);
    expect(nameInput).toHaveValue('Symphony Under Stars');

    // Read-only seat map preview appears on Edit event page
    expect(await screen.findByRole('group', { name: /seat map/i })).toBeInTheDocument();
    expect(screen.getByText(/seats booked/i)).toBeInTheDocument();
    expect(screen.getByText(/^free$/i)).toBeInTheDocument();
    expect(screen.getByText(/^booked$/i)).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();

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
  }, 30_000);

  it('blocks non-admin USER from accessing /admin/new', async () => {
    saveStoredToken(createTestJwt({ sub: 'user-1', role: 'USER' }));
    render(<App initialEntries={['/admin/new']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /access denied|unauthorized/i }),
    ).toBeInTheDocument();
  });

  it('M14: shows Perforated progress on edit load and Button ticket on Save changes (never Ticket printer)', async () => {
    server.use(
      http.get('/api/events', async () => {
        await delay(90);
        return HttpResponse.json({ events: [existingEvent], truncated: false, limit: 500 });
      }),
      http.get(`/api/events/${existingEvent.id}/seats`, () =>
        HttpResponse.json({
          eventId: existingEvent.id,
          seatsAvailable: 120,
          takenSeats: [],
          mySeats: [],
        }),
      ),
      http.put(`/api/events/${existingEvent.id}`, async () => {
        await delay(120);
        return HttpResponse.json({
          event: {
            ...existingEvent,
            name: 'Updated Name',
            createdAt: '2026-12-13T10:00:00.000Z',
            updatedAt: '2026-12-13T10:05:00.000Z',
          },
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = render(
      <App initialEntries={[`/admin/events/${existingEvent.id}/edit`]} />,
    );

    await waitFor(() => {
      expect(container.querySelector('[data-encore-loader="bar"]')).toHaveTextContent(
        /loading event/i,
      );
    });
    expect(container.querySelector('[data-encore-loader="print"]')).not.toBeInTheDocument();

    const saveBtn = await screen.findByRole('button', { name: /save changes/i });
    await user.click(saveBtn);

    expect(screen.getByRole('button', { name: /saving/i })).toHaveClass(
      'encore-btn-ticket',
      'is-busy',
    );
  });
});
