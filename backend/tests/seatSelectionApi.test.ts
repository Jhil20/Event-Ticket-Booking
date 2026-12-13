import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { BookingsService } from '../src/bookings/bookingsService';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { EventQueryService } from '../src/events/eventQueryService';
import { EventsService } from '../src/events/eventsService';
import { PrismaBookingRepository } from '../src/repositories/prismaBookingRepository';
import { PrismaEventRepository } from '../src/repositories/prismaEventRepository';
import { PrismaTokenRevocationStore } from '../src/repositories/prismaTokenRevocationStore';
import type { Clock } from '../src/utils/clock';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

interface EventSeatsBody {
  eventId: string;
  seatsAvailable: number;
  takenSeats: string[];
  mySeats: string[];
}

interface BookingCreateBody {
  booking: {
    id: string;
    userId: string;
    eventId: string;
    tickets: number;
    seats: string[];
    totalInPaise: number;
    status: 'CONFIRMED' | 'CANCELLED';
    bookedAt: string;
    createdAt: string;
    event: {
      name: string;
      startsAt: string;
    };
  };
}

interface MyBookingBody {
  booking: {
    id: string;
    tickets: number;
    seats: string[];
    status: 'CONFIRMED' | 'CANCELLED';
    cancelledAt: string | null;
    canCancel: boolean;
  };
}

interface MyBookingsListBody {
  bookings: Array<{
    id: string;
    tickets: number;
    seats: string[];
    status: 'CONFIRMED' | 'CANCELLED';
    canCancel: boolean;
  }>;
}

interface EventCreateBody {
  event: {
    id: string;
    seatsAvailable: number;
  };
}

const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000099';

const validEventPayload = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  code: `SEAT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
  name: 'Seat Map Concert',
  venue: 'Encore Hall, Mumbai',
  category: 'concert',
  startsAt: '2027-07-01T18:00:00.000Z',
  priceInPaise: 150000,
  seatsAvailable: 20,
  ...overrides,
});

describe('M11 Backend Seat Selection HTTP & PostgreSQL Integration', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const eventRepository = new PrismaEventRepository(prisma);
  const bookingRepository = new PrismaBookingRepository(prisma);
  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);
  const jwtSecret = 'm11-seat-selection-integration-secret';

  const fixedNow = new Date('2026-12-13T10:00:00.000Z');
  const clock: Clock = { now: () => fixedNow };

  const tokenService = new JwtTokenService({
    secret: jwtSecret,
    expiresIn: '1h',
    clock,
  });

  const createTestApp = (): Express => {
    const eventsService = new EventsService({ eventRepository, clock });
    const eventQueryService = new EventQueryService({ eventRepository, clock });
    const bookingsService = new BookingsService({ bookingRepository, clock });

    return createApp({
      db: createDatabaseClient(prisma),
      clock,
      eventsService,
      eventQueryService,
      bookingsService,
      tokenVerifier: tokenService,
      tokenRevocationStore,
    });
  };

  let app: Express;
  let adminToken: string;
  let userAToken: string;
  let userBToken: string;
  let createdEventIds: string[] = [];
  let createdUserIds: string[] = [];

  beforeAll(async () => {
    app = createTestApp();

    const admin = await prisma.user.create({
      data: {
        email: `m11-admin-${Date.now()}@example.com`,
        passwordHash: 'hashed-pw',
        role: 'ADMIN',
      },
    });
    const userA = await prisma.user.create({
      data: {
        email: `m11-user-a-${Date.now()}@example.com`,
        passwordHash: 'hashed-pw',
        role: 'USER',
      },
    });
    const userB = await prisma.user.create({
      data: {
        email: `m11-user-b-${Date.now()}@example.com`,
        passwordHash: 'hashed-pw',
        role: 'USER',
      },
    });

    createdUserIds = [admin.id, userA.id, userB.id];
    adminToken = tokenService.sign({ sub: admin.id, role: 'ADMIN' });
    userAToken = tokenService.sign({ sub: userA.id, role: 'USER' });
    userBToken = tokenService.sign({ sub: userB.id, role: 'USER' });
  });

  afterEach(async () => {
    if (createdEventIds.length > 0) {
      await prisma.booking.deleteMany({ where: { eventId: { in: createdEventIds } } });
      await prisma.event.deleteMany({ where: { id: { in: createdEventIds } } });
      createdEventIds = [];
    }
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  const createEvent = async (overrides: Record<string, unknown> = {}): Promise<string> => {
    const res = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validEventPayload(overrides));
    expect(res.status).toBe(201);
    const body = res.body as EventCreateBody;
    createdEventIds.push(body.event.id);
    return body.event.id;
  };

  it('GET /api/events/:id/seats enforces auth, UUID validation, and 404 for unknown event', async () => {
    const unauth = await request(app).get(`/api/events/${UNKNOWN_UUID}/seats`);
    expect(unauth.status).toBe(401);

    const invalid = await request(app)
      .get('/api/events/not-a-uuid/seats')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(invalid.status).toBe(400);

    const missing = await request(app)
      .get(`/api/events/${UNKNOWN_UUID}/seats`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(missing.status).toBe(404);
  });

  it('returns empty seats initially, then splits mySeats and takenSeats per caller', async () => {
    const eventId = await createEvent({ seatsAvailable: 10 });

    const initial = await request(app)
      .get(`/api/events/${eventId}/seats`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(initial.status).toBe(200);
    expect(initial.body as EventSeatsBody).toEqual({
      eventId,
      seatsAvailable: 10,
      takenSeats: [],
      mySeats: [],
    });

    const bookA = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ tickets: 2, seats: ['a1', 'A2'] });
    expect(bookA.status).toBe(201);
    expect((bookA.body as BookingCreateBody).booking.seats).toEqual(['A1', 'A2']);

    const bookB = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ tickets: 1, seats: ['B4'] });
    expect(bookB.status).toBe(201);
    expect((bookB.body as BookingCreateBody).booking.seats).toEqual(['B4']);

    const viewA = await request(app)
      .get(`/api/events/${eventId}/seats`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(viewA.status).toBe(200);
    expect(viewA.body as EventSeatsBody).toEqual({
      eventId,
      seatsAvailable: 7,
      takenSeats: ['B4'],
      mySeats: ['A1', 'A2'],
    });

    const viewB = await request(app)
      .get(`/api/events/${eventId}/seats`)
      .set('Authorization', `Bearer ${userBToken}`);
    expect(viewB.status).toBe(200);
    expect(viewB.body as EventSeatsBody).toEqual({
      eventId,
      seatsAvailable: 7,
      takenSeats: ['A1', 'A2'],
      mySeats: ['B4'],
    });
  });

  it('rejects duplicate, mismatched, or invalid seat labels with 400', async () => {
    const eventId = await createEvent({ seatsAvailable: 10 });

    const mismatch = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ tickets: 2, seats: ['A1'] });
    expect(mismatch.status).toBe(400);

    const dup = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ tickets: 2, seats: ['a1', 'A1'] });
    expect(dup.status).toBe(400);

    const invalidLabel = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ tickets: 1, seats: ['A0'] });
    expect(invalidLabel.status).toBe(400);
  });

  it('rejects already-taken seat with 409 SEAT_ALREADY_TAKEN and rolls back seat count', async () => {
    const eventId = await createEvent({ seatsAvailable: 10 });

    const first = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ tickets: 2, seats: ['A1', 'A2'] });
    expect(first.status).toBe(201);

    const conflict = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ tickets: 2, seats: ['A2', 'A3'] });
    expect(conflict.status).toBe(409);
    expect((conflict.body as ErrorBody).code).toBe('SEAT_ALREADY_TAKEN');

    const seatsRes = await request(app)
      .get(`/api/events/${eventId}/seats`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(seatsRes.body as EventSeatsBody).toEqual({
      eventId,
      seatsAvailable: 8,
      takenSeats: [],
      mySeats: ['A1', 'A2'],
    });
  });

  it('enforces uniqueness under concurrent booking race for the same seat', async () => {
    const eventId = await createEvent({ seatsAvailable: 10 });

    const [resA, resB] = await Promise.all([
      request(app)
        .post(`/api/events/${eventId}/book`)
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ tickets: 1, seats: ['C3'] }),
      request(app)
        .post(`/api/events/${eventId}/book`)
        .set('Authorization', `Bearer ${userBToken}`)
        .send({ tickets: 1, seats: ['C3'] }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const failedRes = resA.status === 409 ? resA : resB;
    expect((failedRes.body as ErrorBody).code).toBe('SEAT_ALREADY_TAKEN');

    const eventRow = await prisma.event.findUnique({ where: { id: eventId } });
    expect(eventRow?.seatsAvailable).toBe(9);
  });

  it('releases booking_seats on cancel so exact seats can be re-booked while keeping history', async () => {
    const eventId = await createEvent({ seatsAvailable: 10 });

    const booked = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ tickets: 2, seats: ['D1', 'D2'] });
    expect(booked.status).toBe(201);
    const bookingId = (booked.body as BookingCreateBody).booking.id;

    const cancelled = await request(app)
      .post(`/api/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({});
    expect(cancelled.status).toBe(200);
    expect((cancelled.body as MyBookingBody).booking.seats).toEqual(['D1', 'D2']);
    expect((cancelled.body as MyBookingBody).booking.status).toBe('CANCELLED');

    const listA = await request(app)
      .get('/api/bookings/me')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(listA.status).toBe(200);
    const cancelledRecord = (listA.body as MyBookingsListBody).bookings.find(
      (b) => b.id === bookingId,
    );
    expect(cancelledRecord?.seats).toEqual(['D1', 'D2']);

    const seatsAfterCancel = await request(app)
      .get(`/api/events/${eventId}/seats`)
      .set('Authorization', `Bearer ${userBToken}`);
    expect(seatsAfterCancel.body as EventSeatsBody).toEqual({
      eventId,
      seatsAvailable: 10,
      takenSeats: [],
      mySeats: [],
    });

    const rebooked = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ tickets: 2, seats: ['D1', 'D2'] });
    expect(rebooked.status).toBe(201);
    expect((rebooked.body as BookingCreateBody).booking.seats).toEqual(['D1', 'D2']);
  });
});
