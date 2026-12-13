import type { Server } from 'node:http';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { hashAuthToken } from '../src/auth/tokenRevocationStore';
import { MAX_BOOKING_QUERY_LIMIT, MAX_TICKETS_PER_BOOKING } from '../src/bookings/bookingConstants';
import { BookingsService } from '../src/bookings/bookingsService';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { EventQueryService } from '../src/events/eventQueryService';
import { EventsService } from '../src/events/eventsService';
import type {
  BookingOperationsRepository,
  BookingRepository,
} from '../src/repositories/bookingRepository';
import { PrismaBookingRepository } from '../src/repositories/prismaBookingRepository';
import { PrismaEventRepository } from '../src/repositories/prismaEventRepository';
import { PrismaTokenRevocationStore } from '../src/repositories/prismaTokenRevocationStore';
import { bootstrapServer } from '../src/server';
import type { Clock } from '../src/utils/clock';

interface EventListBody {
  events: Array<{
    id: string;
    seatsAvailable: number;
  }>;
  truncated: boolean;
  limit: number;
}

interface MyBookingEventJson {
  id: string;
  code: string;
  name: string;
  venue: string;
  startsAt: string;
}

interface MyBookingJson {
  id: string;
  tickets: number;
  seats: string[];
  totalInPaise: number;
  status: 'CONFIRMED' | 'CANCELLED';
  bookedAt: string;
  cancelledAt: string | null;
  canCancel: boolean;
  event: MyBookingEventJson;
}

interface MyBookingsListBody {
  bookings: MyBookingJson[];
  truncated: boolean;
  limit: number;
}

interface EventSuccessBody {
  event: {
    id: string;
    code: string;
    name: string;
    venue: string;
    category: 'concert' | 'conference' | 'sports' | 'theatre';
    startsAt: string;
    priceInPaise: number;
    seatsAvailable: number;
    createdAt: string;
    updatedAt: string;
  };
}

interface BookingCreateBody {
  booking: {
    id: string;
    userId: string;
    eventId: string;
    tickets: number;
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

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000099';
const EXPECTED_MY_BOOKING_KEYS = [
  'bookedAt',
  'canCancel',
  'cancelledAt',
  'event',
  'id',
  'seats',
  'status',
  'tickets',
  'totalInPaise',
];

const EXPECTED_MY_BOOKING_EVENT_KEYS = ['code', 'id', 'name', 'startsAt', 'venue'];

const validEventPayload = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  code: `EVT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
  name: 'Summer Music Festival',
  venue: 'NSCI Dome, Mumbai',
  category: 'concert',
  startsAt: '2027-06-15T18:00:00.000Z',
  priceInPaise: 250000,
  seatsAvailable: 100,
  ...overrides,
});

describe('M8 My Bookings & Cancel HTTP & PostgreSQL Integration', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const eventRepository = new PrismaEventRepository(prisma);
  const bookingRepository = new PrismaBookingRepository(prisma);
  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);
  const jwtSecret = 'm8-bookings-integration-jwt-secret';

  let currentNow = new Date('2026-12-12T10:00:00.000Z');
  const clock: Clock = {
    now: () => currentNow,
  };

  const tokenService = new JwtTokenService({
    secret: jwtSecret,
    expiresIn: '1h',
    clock,
  });

  const buildApp = (
    bookingRepo: BookingRepository = bookingRepository,
    bookingOpsRepo: BookingOperationsRepository = bookingRepository,
  ) => {
    const eventsService = new EventsService({
      eventRepository,
      clock,
    });
    const eventQueryService = new EventQueryService({
      eventRepository,
      clock,
    });
    const bookingsService = new BookingsService({
      bookingRepository: bookingRepo,
      bookingOperationsRepository: bookingOpsRepo,
      clock,
    });

    return createApp({
      db: createDatabaseClient(prisma),
      clock,
      tokenVerifier: tokenService,
      tokenRevocationStore,
      eventsService,
      eventQueryService,
      bookingsService,
    });
  };

  const createTestUser = async (
    role: 'USER' | 'ADMIN' = 'USER',
    emailPrefix = 'user',
  ): Promise<{ id: string; email: string; token: string }> => {
    const email = `${emailPrefix}-${Math.random().toString(36).slice(2)}@example.com`;
    const created = await prisma.user.create({
      data: {
        email,
        passwordHash: '$2b$10$dummyhashvalueforintegrationtests123456789012345678',
        role,
      },
    });
    const token = tokenService.sign({ sub: created.id, role: created.role });
    return { id: created.id, email: created.email, token };
  };

  const createTestEvent = async (
    app: ReturnType<typeof buildApp>,
    adminToken: string,
    overrides: Record<string, unknown> = {},
  ) => {
    const res = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validEventPayload(overrides));
    expect(res.status).toBe(201);
    return (res.body as EventSuccessBody).event;
  };

  const createBooking = async (
    app: ReturnType<typeof buildApp>,
    userToken: string,
    eventId: string,
    tickets = 2,
  ) => {
    const res = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ tickets });
    expect(res.status).toBe(201);
    return (res.body as BookingCreateBody).booking;
  };

  let adminUser: { id: string; email: string; token: string };
  let standardUser: { id: string; email: string; token: string };
  let secondUser: { id: string; email: string; token: string };

  beforeEach(async () => {
    currentNow = new Date('2026-12-12T10:00:00.000Z');
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await prisma.revokedToken.deleteMany();

    adminUser = await createTestUser('ADMIN', 'm8-admin');
    standardUser = await createTestUser('USER', 'm8-user1');
    secondUser = await createTestUser('USER', 'm8-user2');
  });

  afterAll(async () => {
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await prisma.revokedToken.deleteMany();
    await prisma.$disconnect();
  });

  describe('Group A — List: success (GET /api/bookings/me)', () => {
    it('1, 2, 3, 4: returns empty list for zero bookings, returns strictly caller bookings for USER and ADMIN, never includes others', async () => {
      const app = buildApp();

      // 2: empty list -> 200 with empty bookings array
      const emptyRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.body).toEqual({
        bookings: [],
        truncated: false,
        limit: MAX_BOOKING_QUERY_LIMIT,
      });

      const eventA = await createTestEvent(app, adminUser.token, {
        code: 'LIST-A',
        priceInPaise: 120000,
      });
      const eventB = await createTestEvent(app, adminUser.token, {
        code: 'LIST-B',
        priceInPaise: 150000,
      });

      const u1b1 = await createBooking(app, standardUser.token, eventA.id, 2);
      const u1b2 = await createBooking(app, standardUser.token, eventB.id, 3);
      const u2b1 = await createBooking(app, secondUser.token, eventA.id, 1);
      const adminBooking = await createBooking(app, adminUser.token, eventB.id, 4);

      // 1 & 3: standardUser sees only their 2 bookings
      const u1Res = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(u1Res.status).toBe(200);
      const u1Body = u1Res.body as MyBookingsListBody;
      expect(u1Body.bookings.map((b) => b.id).sort()).toEqual([u1b1.id, u1b2.id].sort());
      expect(u1Body.bookings.map((b) => b.id)).not.toContain(u2b1.id);
      expect(u1Body.bookings.map((b) => b.id)).not.toContain(adminBooking.id);

      // 4: ADMIN sees only their own booking, not everyone's
      const adminRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${adminUser.token}`);
      expect(adminRes.status).toBe(200);
      const adminBody = adminRes.body as MyBookingsListBody;
      expect(adminBody.bookings.map((b) => b.id)).toEqual([adminBooking.id]);
    });

    it('5, 6, 13: orders newest booking first with deterministic id tie-breaker, read-only across repeated calls', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 50 });

      currentNow = new Date('2026-12-12T10:01:00.000Z');
      const oldest = await createBooking(app, standardUser.token, event.id, 1);

      currentNow = new Date('2026-12-12T10:02:00.000Z');
      const middleSameTimeA = await createBooking(app, standardUser.token, event.id, 1);
      const middleSameTimeB = await createBooking(app, standardUser.token, event.id, 1);

      currentNow = new Date('2026-12-12T10:03:00.000Z');
      const newest = await createBooking(app, standardUser.token, event.id, 1);

      const expectedTieOrder = [middleSameTimeA.id, middleSameTimeB.id].sort((a, b) =>
        b.localeCompare(a),
      );
      const expectedOrder = [newest.id, ...expectedTieOrder, oldest.id];

      const beforeBookingsSnapshot = await prisma.booking.findMany({ orderBy: { id: 'asc' } });
      const beforeEventsSnapshot = await prisma.event.findMany({ orderBy: { id: 'asc' } });

      const firstRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);
      const secondRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);

      expect(firstRes.status).toBe(200);
      expect(secondRes.status).toBe(200);
      expect((firstRes.body as MyBookingsListBody).bookings.map((b) => b.id)).toEqual(
        expectedOrder,
      );
      expect(secondRes.body).toEqual(firstRes.body);

      expect(await prisma.booking.findMany({ orderBy: { id: 'asc' } })).toEqual(
        beforeBookingsSnapshot,
      );
      expect(await prisma.event.findMany({ orderBy: { id: 'asc' } })).toEqual(beforeEventsSnapshot);
    });

    it('7, 8, 9, 10, 11, 12, 89: includes cancelled bookings, keeps price snapshot while reflecting live event edits, exact contract, UTC strings, no leaks', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, {
        code: 'SNAP-2027',
        name: 'Original Show Name',
        venue: 'Original Hall',
        startsAt: '2027-07-01T19:00:00.000Z',
        priceInPaise: 100000,
        seatsAvailable: 20,
      });

      currentNow = new Date('2026-12-12T10:05:00.000Z');
      const confirmedBooking = await createBooking(app, standardUser.token, event.id, 2);

      currentNow = new Date('2026-12-12T10:06:00.000Z');
      const cancelledBooking = await createBooking(app, standardUser.token, event.id, 3);
      const cancelTime = new Date('2026-12-12T10:07:00.000Z');
      await bookingRepository.cancelBooking({
        bookingId: cancelledBooking.id,
        userId: standardUser.id,
        cancelledAt: cancelTime,
      });

      // Another user's booking must never appear or leak their email/passwordHash
      await createBooking(app, secondUser.token, event.id, 1);

      // Admin edits event price, name, and venue afterwards via M4 PUT
      const putRes = await request(app)
        .put(`/api/events/${event.id}`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({
          name: 'Updated Show Name',
          venue: 'Updated Grand Dome',
          priceInPaise: 175000,
        });
      expect(putRes.status).toBe(200);

      const listRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(listRes.status).toBe(200);
      const body = listRes.body as MyBookingsListBody;

      expect(Object.keys(body).sort()).toEqual(['bookings', 'limit', 'truncated']);
      expect(body.truncated).toBe(false);
      expect(body.limit).toBe(MAX_BOOKING_QUERY_LIMIT);
      expect(body.bookings).toHaveLength(2);

      const listedCancelled = body.bookings[0];
      const listedConfirmed = body.bookings[1];
      expect(listedCancelled?.id).toBe(cancelledBooking.id);
      expect(listedConfirmed?.id).toBe(confirmedBooking.id);

      for (const item of body.bookings) {
        expect(Object.keys(item).sort()).toEqual(EXPECTED_MY_BOOKING_KEYS);
        expect(Object.keys(item.event).sort()).toEqual(EXPECTED_MY_BOOKING_EVENT_KEYS);
        expect(Number.isInteger(item.totalInPaise)).toBe(true);
        expect(item.bookedAt.endsWith('Z')).toBe(true);
        expect(item.event.startsAt.endsWith('Z')).toBe(true);
        expect(item.event).toEqual({
          id: event.id,
          code: 'SNAP-2027',
          name: 'Updated Show Name',
          venue: 'Updated Grand Dome',
          startsAt: '2027-07-01T19:00:00.000Z',
        });
      }

      // Price snapshot unchanged despite priceInPaise increasing from 100_000 to 175_000
      expect(listedConfirmed?.totalInPaise).toBe(200000);
      expect(listedConfirmed?.status).toBe('CONFIRMED');
      expect(listedConfirmed?.cancelledAt).toBeNull();

      expect(listedCancelled?.totalInPaise).toBe(300000);
      expect(listedCancelled?.status).toBe('CANCELLED');
      expect(listedCancelled?.cancelledAt).toBe(cancelTime.toISOString());

      // 89: No emails, password hashes, or other user details
      expect(listRes.text).not.toContain(secondUser.email);
      expect(listRes.text).not.toContain(standardUser.email);
      expect(listRes.text).not.toContain('passwordHash');
      expect(listRes.text).not.toContain(secondUser.id);
      expect(listRes.text).not.toContain(standardUser.id);
    });

    it('85 (list): database failure on GET /api/bookings/me returns generic 500 with no SQL or stack leaks', async () => {
      const failingOpsRepo: BookingOperationsRepository = {
        findByUserId: async () => {
          throw new Error('SELECT * FROM "bookings" WHERE secret_col = 1');
        },
        cancelBooking: async () => {
          throw new Error('unused');
        },
      };
      const app = buildApp(bookingRepository, failingOpsRepo);

      const res = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);

      expect(res.status).toBe(500);
      const body = res.body as ErrorBody;
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(res.text).not.toContain('bookings');
      expect(res.text).not.toContain('SELECT');
      expect(res.text).not.toContain('secret_col');
      expect(res.text).not.toContain('stack');
    });
  });

  describe('Group B — List: canCancel', () => {
    it('14, 15, 16, 17, 18, 19: computes canCancel strictly from status and Clock boundary without mutating DB', async () => {
      const app = buildApp();
      const eventStart = new Date('2026-12-12T10:30:00.000Z');
      currentNow = new Date('2026-12-12T10:00:00.000Z');
      const freshAdminToken = tokenService.sign({ sub: adminUser.id, role: 'ADMIN' });
      const freshUserToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });

      const event = await createTestEvent(app, freshAdminToken, {
        startsAt: eventStart.toISOString(),
        seatsAvailable: 20,
      });

      const confirmedBooking = await createBooking(app, freshUserToken, event.id, 2);
      const cancelledBooking = await createBooking(app, freshUserToken, event.id, 1);
      await bookingRepository.cancelBooking({
        bookingId: cancelledBooking.id,
        userId: standardUser.id,
        cancelledAt: new Date('2026-12-12T10:05:00.000Z'),
      });

      // 14 & 15 & 18: 1ms before event starts -> confirmed has canCancel true, cancelled has false
      currentNow = new Date(eventStart.getTime() - 1);
      const beforeStartRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${freshUserToken}`);
      expect(beforeStartRes.status).toBe(200);
      const beforeMap = new Map(
        (beforeStartRes.body as MyBookingsListBody).bookings.map((b) => [b.id, b.canCancel]),
      );
      expect(beforeMap.get(confirmedBooking.id)).toBe(true);
      expect(beforeMap.get(cancelledBooking.id)).toBe(false);

      // 17: exactly at event start -> canCancel false
      currentNow = new Date(eventStart.getTime());
      const exactStartRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${freshUserToken}`);
      expect(exactStartRes.status).toBe(200);
      const exactMap = new Map(
        (exactStartRes.body as MyBookingsListBody).bookings.map((b) => [b.id, b.canCancel]),
      );
      expect(exactMap.get(confirmedBooking.id)).toBe(false);
      expect(exactMap.get(cancelledBooking.id)).toBe(false);

      // 16 & 19: after event start -> canCancel false, DB untouched
      const dbBefore = await prisma.booking.findMany({ orderBy: { id: 'asc' } });
      currentNow = new Date(eventStart.getTime() + 60_000);
      const afterStartRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${freshUserToken}`);
      expect(afterStartRes.status).toBe(200);
      const afterMap = new Map(
        (afterStartRes.body as MyBookingsListBody).bookings.map((b) => [b.id, b.canCancel]),
      );
      expect(afterMap.get(confirmedBooking.id)).toBe(false);
      expect(afterMap.get(cancelledBooking.id)).toBe(false);
      expect(await prisma.booking.findMany({ orderBy: { id: 'asc' } })).toEqual(dbBefore);
    });
  });

  describe('Group C — Cancel: success (POST /api/bookings/:id/cancel)', () => {
    it('20, 21, 22, 23, 24, 25, 26, 29, 30: owner cancels booking, gets 200 with exact contract & Clock cancelledAt, restores exact seats without touching other bookings/events', async () => {
      const app = buildApp();
      const eventA = await createTestEvent(app, adminUser.token, {
        code: 'CANCEL-A',
        priceInPaise: 125000,
        seatsAvailable: 20,
      });
      const eventB = await createTestEvent(app, adminUser.token, {
        code: 'CANCEL-B',
        seatsAvailable: 50,
      });
      const eventBBefore = await prisma.event.findUnique({ where: { id: eventB.id } });
      const eventABefore = await prisma.event.findUnique({ where: { id: eventA.id } });

      currentNow = new Date('2026-12-12T10:10:00.000Z');
      const targetBooking = await createBooking(app, standardUser.token, eventA.id, 4);
      const siblingBooking = await createBooking(app, standardUser.token, eventA.id, 2);

      const cancelNow = new Date('2026-12-12T10:45:12.345Z');
      currentNow = cancelNow;
      const freshUserToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });

      const cancelRes = await request(app)
        .post(`/api/bookings/${targetBooking.id}/cancel`)
        .set('Authorization', `Bearer ${freshUserToken}`);

      expect(cancelRes.status).toBe(200);
      const body = cancelRes.body as { booking: MyBookingJson };
      expect(Object.keys(body)).toEqual(['booking']);
      expect(Object.keys(body.booking).sort()).toEqual(EXPECTED_MY_BOOKING_KEYS);
      expect(Object.keys(body.booking.event).sort()).toEqual(EXPECTED_MY_BOOKING_EVENT_KEYS);
      expect(body.booking).toEqual({
        id: targetBooking.id,
        tickets: 4,
        seats: [],
        totalInPaise: 500000,
        status: 'CANCELLED',
        bookedAt: '2026-12-12T10:10:00.000Z',
        cancelledAt: cancelNow.toISOString(),
        canCancel: false,
        event: {
          id: eventA.id,
          code: 'CANCEL-A',
          name: eventA.name,
          venue: eventA.venue,
          startsAt: eventA.startsAt,
        },
      });

      // 21 & 22 & 30: DB status, cancelledAt, and price snapshot
      const dbTarget = await prisma.booking.findUnique({ where: { id: targetBooking.id } });
      expect(dbTarget?.status).toBe('CANCELLED');
      expect(dbTarget?.cancelledAt).toEqual(cancelNow);
      expect(dbTarget?.totalInPaise).toBe(500000);

      // 23 & 24: Event A seats restored (+4) while other fields remain unchanged
      const eventAAfter = await prisma.event.findUnique({ where: { id: eventA.id } });
      expect(eventAAfter?.seatsAvailable).toBe(18);
      expect(eventAAfter?.id).toBe(eventABefore?.id);
      expect(eventAAfter?.code).toBe(eventABefore?.code);
      expect(eventAAfter?.name).toBe(eventABefore?.name);
      expect(eventAAfter?.venue).toBe(eventABefore?.venue);
      expect(eventAAfter?.category).toBe(eventABefore?.category);
      expect(eventAAfter?.startsAt).toEqual(eventABefore?.startsAt);
      expect(eventAAfter?.priceInPaise).toBe(eventABefore?.priceInPaise);
      expect(eventAAfter?.createdAt).toEqual(eventABefore?.createdAt);

      // 25: sibling booking on same user and event is untouched
      const dbSibling = await prisma.booking.findUnique({ where: { id: siblingBooking.id } });
      expect(dbSibling?.status).toBe('CONFIRMED');
      expect(dbSibling?.cancelledAt).toBeNull();

      // 26: unrelated Event B untouched
      expect(await prisma.event.findUnique({ where: { id: eventB.id } })).toEqual(eventBBefore);

      // 29: appears in GET /api/bookings/me as CANCELLED with canCancel: false
      const listRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${freshUserToken}`);
      expect(listRes.status).toBe(200);
      const listed = (listRes.body as MyBookingsListBody).bookings.find(
        (b) => b.id === targetBooking.id,
      );
      expect(listed?.status).toBe('CANCELLED');
      expect(listed?.canCancel).toBe(false);
      expect(listed?.cancelledAt).toBe(cancelNow.toISOString());
    });

    it('27, 28: cancelling max-ticket booking works and freed seats can be booked again', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, {
        seatsAvailable: MAX_TICKETS_PER_BOOKING,
      });

      const maxBooking = await createBooking(
        app,
        standardUser.token,
        event.id,
        MAX_TICKETS_PER_BOOKING,
      );
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(0);

      const cancelRes = await request(app)
        .post(`/api/bookings/${maxBooking.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(cancelRes.status).toBe(200);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(
        MAX_TICKETS_PER_BOOKING,
      );

      const rebookRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${secondUser.token}`)
        .send({ tickets: MAX_TICKETS_PER_BOOKING });
      expect(rebookRes.status).toBe(201);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(0);
    });

    it('31, 32: seats returned are exact after M6 add-seats and M4 PUT edits in between', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, {
        name: 'Initial Concert',
        venue: 'Initial Hall',
        priceInPaise: 100000,
        seatsAvailable: 10,
      });

      const booking = await createBooking(app, standardUser.token, event.id, 3);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(7);

      // M6 add-seats (+20 -> 27)
      const addRes = await request(app)
        .post(`/api/events/${event.id}/add-seats`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ seats: 20 });
      expect(addRes.status).toBe(200);

      // M4 PUT edits metadata and price
      const putRes = await request(app)
        .put(`/api/events/${event.id}`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({
          name: 'Edited Concert',
          venue: 'Edited Arena',
          priceInPaise: 200000,
        });
      expect(putRes.status).toBe(200);

      const cancelRes = await request(app)
        .post(`/api/bookings/${booking.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(cancelRes.status).toBe(200);
      const cancelledBody = (cancelRes.body as { booking: MyBookingJson }).booking;
      expect(cancelledBody.totalInPaise).toBe(300000);
      expect(cancelledBody.event.name).toBe('Edited Concert');
      expect(cancelledBody.event.venue).toBe('Edited Arena');
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(30);
    });
  });

  describe('Group D — Cancel: ownership', () => {
    it('33, 34, 35, 36: another USER or ADMIN gets identical 404 as unknown ID, leaving booking CONFIRMED and seats unchanged; ADMIN can cancel own booking', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 20 });

      const userBooking = await createBooking(app, standardUser.token, event.id, 3);
      const userCancelledBooking = await createBooking(app, standardUser.token, event.id, 2);
      await request(app)
        .post(`/api/bookings/${userCancelledBooking.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`);

      const adminOwnBooking = await createBooking(app, adminUser.token, event.id, 1);

      const seatsBefore = (await prisma.event.findUnique({ where: { id: event.id } }))
        ?.seatsAvailable;
      expect(seatsBefore).toBe(16);

      // Unknown UUID
      const unknownRes = await request(app)
        .post(`/api/bookings/${UNKNOWN_UUID}/cancel`)
        .set('Authorization', `Bearer ${secondUser.token}`);
      expect(unknownRes.status).toBe(404);
      expect(unknownRes.body).toEqual({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Booking not found',
      });

      // 33: Another USER cancelling standardUser's CONFIRMED booking
      const otherUserConfirmedRes = await request(app)
        .post(`/api/bookings/${userBooking.id}/cancel`)
        .set('Authorization', `Bearer ${secondUser.token}`);
      expect(otherUserConfirmedRes.status).toBe(404);
      expect(otherUserConfirmedRes.body).toEqual(unknownRes.body);

      // 36: Another USER cancelling standardUser's already-CANCELLED booking -> still identical 404
      const otherUserCancelledRes = await request(app)
        .post(`/api/bookings/${userCancelledBooking.id}/cancel`)
        .set('Authorization', `Bearer ${secondUser.token}`);
      expect(otherUserCancelledRes.status).toBe(404);
      expect(otherUserCancelledRes.body).toEqual(unknownRes.body);

      // 34: ADMIN cancelling standardUser's booking -> rejected with identical 404
      const adminOtherRes = await request(app)
        .post(`/api/bookings/${userBooking.id}/cancel`)
        .set('Authorization', `Bearer ${adminUser.token}`);
      expect(adminOtherRes.status).toBe(404);
      expect(adminOtherRes.body).toEqual(unknownRes.body);

      // 35: standardUser's booking remains CONFIRMED and seats unchanged
      const dbBooking = await prisma.booking.findUnique({ where: { id: userBooking.id } });
      expect(dbBooking?.status).toBe('CONFIRMED');
      expect(dbBooking?.cancelledAt).toBeNull();
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(16);

      // 34b: ADMIN cancelling ADMIN's own booking succeeds (200)
      const adminOwnCancel = await request(app)
        .post(`/api/bookings/${adminOwnBooking.id}/cancel`)
        .set('Authorization', `Bearer ${adminUser.token}`);
      expect(adminOwnCancel.status).toBe(200);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(17);
    });

    it('37: userId in body or query string is rejected with 400 and cannot cancel for someone else', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 20 });
      const target = await createBooking(app, standardUser.token, event.id, 3);

      const bodySpoof = await request(app)
        .post(`/api/bookings/${target.id}/cancel`)
        .set('Authorization', `Bearer ${secondUser.token}`)
        .send({ userId: standardUser.id });
      expect(bodySpoof.status).toBe(400);
      expect((bodySpoof.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      expect((bodySpoof.body as ErrorBody).message).toContain('userId');

      const querySpoofCancel = await request(app)
        .post(`/api/bookings/${target.id}/cancel?userId=${standardUser.id}`)
        .set('Authorization', `Bearer ${secondUser.token}`);
      expect(querySpoofCancel.status).toBe(400);
      expect((querySpoofCancel.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const querySpoofList = await request(app)
        .get(`/api/bookings/me?userId=${standardUser.id}`)
        .set('Authorization', `Bearer ${secondUser.token}`);
      expect(querySpoofList.status).toBe(400);
      expect((querySpoofList.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const dbTarget = await prisma.booking.findUnique({ where: { id: target.id } });
      expect(dbTarget?.status).toBe('CONFIRMED');
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(17);
    });
  });

  describe('Group E — Cancel: rules & Group K (85, 86, 89)', () => {
    it('38, 39, 46: cancelling twice returns 200 then 409 ALREADY_CANCELLED and returns seats only once', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 20 });
      const booking = await createBooking(app, standardUser.token, event.id, 4);

      const firstCancelNow = new Date('2026-12-12T10:15:00.000Z');
      currentNow = firstCancelNow;
      const token1 = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      const token2 = tokenService.sign({ sub: standardUser.id, role: 'USER' });

      const first = await request(app)
        .post(`/api/bookings/${booking.id}/cancel`)
        .set('Authorization', `Bearer ${token1}`);
      expect(first.status).toBe(200);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(20);

      currentNow = new Date('2026-12-12T10:20:00.000Z');
      const second = await request(app)
        .post(`/api/bookings/${booking.id}/cancel`)
        .set('Authorization', `Bearer ${token2}`);
      expect(second.status).toBe(409);
      expect(second.body).toEqual({
        statusCode: 409,
        code: 'ALREADY_CANCELLED',
        message: 'Booking is already cancelled',
      });
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(20);

      const dbBooking = await prisma.booking.findUnique({ where: { id: booking.id } });
      expect(dbBooking?.cancelledAt).toEqual(firstCancelNow);
    });

    it('40, 41, 42: enforces exact start-time boundary (<= now rejected 409, +1ms succeeds 200)', async () => {
      const app = buildApp();
      const eventStart = new Date('2026-12-12T10:30:00.000Z');
      currentNow = new Date('2026-12-12T10:00:00.000Z');
      const freshAdminToken = tokenService.sign({ sub: adminUser.id, role: 'ADMIN' });
      const freshUserToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });

      const event = await createTestEvent(app, freshAdminToken, {
        startsAt: eventStart.toISOString(),
        seatsAvailable: 20,
      });

      const bookingExact = await createBooking(app, freshUserToken, event.id, 3);
      const bookingPast = await createBooking(app, freshUserToken, event.id, 2);
      const booking1Ms = await createBooking(app, freshUserToken, event.id, 1);

      // 42: 1ms before event start -> 200 OK
      currentNow = new Date(eventStart.getTime() - 1);
      const res1Ms = await request(app)
        .post(`/api/bookings/${booking1Ms.id}/cancel`)
        .set('Authorization', `Bearer ${freshUserToken}`);
      expect(res1Ms.status).toBe(200);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(15);

      // 41: exactly at event start (===) -> 409 EVENT_ALREADY_STARTED
      currentNow = new Date(eventStart.getTime());
      const resExact = await request(app)
        .post(`/api/bookings/${bookingExact.id}/cancel`)
        .set('Authorization', `Bearer ${freshUserToken}`);
      expect(resExact.status).toBe(409);
      expect(resExact.body).toEqual({
        statusCode: 409,
        code: 'EVENT_ALREADY_STARTED',
        message: 'Cannot cancel a booking for an event that has already started',
      });

      // 40: past start -> 409 EVENT_ALREADY_STARTED
      currentNow = new Date(eventStart.getTime() + 60_000);
      const resPast = await request(app)
        .post(`/api/bookings/${bookingPast.id}/cancel`)
        .set('Authorization', `Bearer ${freshUserToken}`);
      expect(resPast.status).toBe(409);
      expect(resPast.body).toEqual({
        statusCode: 409,
        code: 'EVENT_ALREADY_STARTED',
        message: 'Cannot cancel a booking for an event that has already started',
      });

      expect((await prisma.booking.findUnique({ where: { id: bookingExact.id } }))?.status).toBe(
        'CONFIRMED',
      );
      expect((await prisma.booking.findUnique({ where: { id: bookingPast.id } }))?.status).toBe(
        'CONFIRMED',
      );
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(15);
    });

    it('43, 44, 45: unknown UUID returns 404; malformed, numeric, huge, or negative IDs return 400 without echoing raw ID', async () => {
      const app = buildApp();

      const unknownRes = await request(app)
        .post(`/api/bookings/${UNKNOWN_UUID}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(unknownRes.status).toBe(404);
      expect(unknownRes.body).toEqual({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Booking not found',
      });

      for (const badId of [
        'BAD_RAW_BOOKING_ID',
        'not-a-uuid',
        '-1',
        '0',
        '123',
        '99999999999999999999999999',
        '00000000-0000-0000-0000-00000000000g',
      ]) {
        const res = await request(app)
          .post(`/api/bookings/${badId}/cancel`)
          .set('Authorization', `Bearer ${standardUser.token}`);
        expect(res.status).toBe(400);
        const body = res.body as ErrorBody;
        expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(body.code).toBe('VALIDATION_ERROR');
        expect(body.message).toContain('Invalid booking ID format');
        expect(res.text).not.toContain('BAD_RAW_BOOKING_ID');
      }
    });

    it('85 (cancel), 86, 89 (cancel): handles cancel body rules, rejects >100kb before parsing, hides DB errors, and leaks no user data', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 20 });
      const b1 = await createBooking(app, standardUser.token, event.id, 2);
      const b2 = await createBooking(app, standardUser.token, event.id, 2);
      await createBooking(app, secondUser.token, event.id, 1);

      // 86: empty {} succeeds (200)
      const emptyObjRes = await request(app)
        .post(`/api/bookings/${b1.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({});
      expect(emptyObjRes.status).toBe(200);
      expect(emptyObjRes.text).not.toContain(standardUser.email);
      expect(emptyObjRes.text).not.toContain(secondUser.email);
      expect(emptyObjRes.text).not.toContain('passwordHash');
      expect(emptyObjRes.text).not.toContain(standardUser.id);
      expect(emptyObjRes.text).not.toContain(secondUser.id);

      // 86: non-empty body keys & non-object bodies rejected (400 VALIDATION_ERROR)
      for (const badBody of [{ tickets: 1 }, { reason: 'changed mind' }, [1]]) {
        const res = await request(app)
          .post(`/api/bookings/${b2.id}/cancel`)
          .set('Authorization', `Bearer ${standardUser.token}`)
          .send(badBody);
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }

      // 86: malformed JSON -> 400 INVALID_JSON
      const malformedRes = await request(app)
        .post(`/api/bookings/${b2.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .set('Content-Type', 'application/json')
        .send('{bad');
      expect(malformedRes.status).toBe(400);
      expect((malformedRes.body as ErrorBody).code).toBe('INVALID_JSON');

      // 86: >100kb payload rejected before parsing with 413 PAYLOAD_TOO_LARGE
      const oversizedPayload = `{"padding":"${'x'.repeat(110 * 1024)}"}`;
      const oversizedRes = await request(app)
        .post(`/api/bookings/${b2.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .set('Content-Type', 'application/json')
        .send(oversizedPayload);
      expect(oversizedRes.status).toBe(413);
      expect(oversizedRes.body).toEqual({
        statusCode: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload too large',
      });
      expect((await prisma.booking.findUnique({ where: { id: b2.id } }))?.status).toBe('CONFIRMED');

      // 85 (cancel): DB failure returns generic 500 with no SQL/table/stack details
      const failingOpsRepo: BookingOperationsRepository = {
        findByUserId: async () => ({ bookings: [], truncated: false }),
        cancelBooking: async () => {
          throw new Error('UPDATE "bookings" SET "status" = CANCELLED password_leak');
        },
      };
      const failingApp = buildApp(bookingRepository, failingOpsRepo);
      const errRes = await request(failingApp)
        .post(`/api/bookings/${b2.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(errRes.status).toBe(500);
      expect(errRes.body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(errRes.text).not.toContain('bookings');
      expect(errRes.text).not.toContain('UPDATE');
      expect(errRes.text).not.toContain('password_leak');
      expect(errRes.text).not.toContain('stack');
    });
  });

  describe('Group F — Atomicity (HTTP rejected cancels leave zero partial state)', () => {
    it('50: any rejected cancel (400, 401, 404, 409, 413, 500) leaves bookings and events identical to pre-call snapshot', async () => {
      const app = buildApp();
      const eventStart = new Date('2026-12-12T11:00:00.000Z');
      const event = await createTestEvent(app, adminUser.token, {
        startsAt: eventStart.toISOString(),
        seatsAvailable: 20,
      });
      const booking = await createBooking(app, standardUser.token, event.id, 3);

      const snapshotBefore = {
        bookings: await prisma.booking.findMany({ orderBy: { id: 'asc' } }),
        events: await prisma.event.findMany({ orderBy: { id: 'asc' } }),
      };

      // 400 malformed ID & extra body & query
      await request(app)
        .post('/api/bookings/bad-id/cancel')
        .set('Authorization', `Bearer ${standardUser.token}`);
      await request(app)
        .post(`/api/bookings/${booking.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ extra: 'bad' });
      await request(app)
        .post(`/api/bookings/${booking.id}/cancel?userId=${standardUser.id}`)
        .set('Authorization', `Bearer ${standardUser.token}`);

      // 401 missing token
      await request(app).post(`/api/bookings/${booking.id}/cancel`);

      // 404 non-owner & unknown ID
      await request(app)
        .post(`/api/bookings/${booking.id}/cancel`)
        .set('Authorization', `Bearer ${secondUser.token}`);
      await request(app)
        .post(`/api/bookings/${UNKNOWN_UUID}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`);

      // 413 oversized payload
      await request(app)
        .post(`/api/bookings/${booking.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .set('Content-Type', 'application/json')
        .send(`{"padding":"${'x'.repeat(110 * 1024)}"}`);

      // 409 started event
      currentNow = eventStart;
      const startedToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      await request(app)
        .post(`/api/bookings/${booking.id}/cancel`)
        .set('Authorization', `Bearer ${startedToken}`);

      expect({
        bookings: await prisma.booking.findMany({ orderBy: { id: 'asc' } }),
        events: await prisma.event.findMany({ orderBy: { id: 'asc' } }),
      }).toEqual(snapshotBefore);
    });
  });

  describe('Group H — Authentication & routing precedence', () => {
    it('61, 62, 63, 64: rejects missing, invalid, wrong-secret, expired, and revoked tokens with 401 before validation or lookup on both endpoints', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 10 });
      const booking = await createBooking(app, standardUser.token, event.id, 2);

      // 61: no token
      const listNoToken = await request(app).get('/api/bookings/me');
      expect(listNoToken.status).toBe(401);
      expect(listNoToken.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });

      const cancelNoToken = await request(app).post(`/api/bookings/${booking.id}/cancel`);
      expect(cancelNoToken.status).toBe(401);
      expect(cancelNoToken.body).toEqual(listNoToken.body);

      // 63: invalid ID with no token -> 401, not 400
      const badIdNoToken = await request(app).post('/api/bookings/not-a-uuid/cancel');
      expect(badIdNoToken.status).toBe(401);

      // 64: unknown UUID with no token -> 401, not 404
      const unknownIdNoToken = await request(app).post(`/api/bookings/${UNKNOWN_UUID}/cancel`);
      expect(unknownIdNoToken.status).toBe(401);

      // 62: malformed JWT, wrong secret, revoked token, expired token
      const badSig = new JwtTokenService({
        secret: 'wrong-secret',
        expiresIn: '1h',
        clock,
      }).sign({ sub: standardUser.id, role: 'USER' });

      const revocable = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      await tokenRevocationStore.revoke(
        hashAuthToken(revocable),
        new Date(currentNow.getTime() + 3600_000),
      );

      for (const badToken of ['bad.jwt.value', badSig, revocable]) {
        const lRes = await request(app)
          .get('/api/bookings/me')
          .set('Authorization', `Bearer ${badToken}`);
        expect(lRes.status).toBe(401);
        expect(lRes.body).toEqual(listNoToken.body);

        const cRes = await request(app)
          .post(`/api/bookings/${booking.id}/cancel`)
          .set('Authorization', `Bearer ${badToken}`);
        expect(cRes.status).toBe(401);
        expect(cRes.body).toEqual(listNoToken.body);
      }

      // Expired token via Clock
      currentNow = new Date('2026-12-12T11:00:01.000Z');
      const lExpired = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(lExpired.status).toBe(401);

      const cExpired = await request(app)
        .post(`/api/bookings/${booking.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(cExpired.status).toBe(401);

      expect((await prisma.booking.findUnique({ where: { id: booking.id } }))?.status).toBe(
        'CONFIRMED',
      );
    });

    it('65: token for a deleted user follows M3 Decision 1 (authenticate does not query users)', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 10 });
      const existingBooking = await createBooking(app, standardUser.token, event.id, 2);

      const doomedUser = await createTestUser('USER', 'doomed-m8');
      await prisma.user.delete({ where: { id: doomedUser.id } });

      // authenticate passes per M3 Decision 1 -> malformed ID returns 400
      const badIdRes = await request(app)
        .post('/api/bookings/bad-id/cancel')
        .set('Authorization', `Bearer ${doomedUser.token}`);
      expect(badIdRes.status).toBe(400);

      // Valid UUID returns 404 (deleted user owns no bookings)
      const cancelOtherRes = await request(app)
        .post(`/api/bookings/${existingBooking.id}/cancel`)
        .set('Authorization', `Bearer ${doomedUser.token}`);
      expect(cancelOtherRes.status).toBe(404);

      // GET /api/bookings/me returns empty 200
      const listRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${doomedUser.token}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body).toEqual({
        bookings: [],
        truncated: false,
        limit: MAX_BOOKING_QUERY_LIMIT,
      });
    });

    it('66, 67: /api/bookings/me is not captured as :id, and unsupported HTTP methods return M1 404 error shape', async () => {
      const app = buildApp();

      const meRes = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(meRes.status).toBe(200);

      const unsupportedRequests = [
        request(app).post('/api/bookings/me').set('Authorization', `Bearer ${standardUser.token}`),
        request(app).put('/api/bookings/me').set('Authorization', `Bearer ${standardUser.token}`),
        request(app)
          .delete('/api/bookings/me')
          .set('Authorization', `Bearer ${standardUser.token}`),
        request(app)
          .get(`/api/bookings/${UNKNOWN_UUID}/cancel`)
          .set('Authorization', `Bearer ${standardUser.token}`),
        request(app)
          .put(`/api/bookings/${UNKNOWN_UUID}/cancel`)
          .set('Authorization', `Bearer ${standardUser.token}`),
        request(app)
          .delete(`/api/bookings/${UNKNOWN_UUID}/cancel`)
          .set('Authorization', `Bearer ${standardUser.token}`),
        request(app).get('/api/bookings').set('Authorization', `Bearer ${standardUser.token}`),
        request(app)
          .post('/api/bookings/cancel')
          .set('Authorization', `Bearer ${standardUser.token}`),
      ];

      const responses = await Promise.all(unsupportedRequests);
      for (const res of responses) {
        expect(res.status).toBe(404);
        const body = res.body as ErrorBody;
        expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(body).toEqual({
          statusCode: 404,
          code: 'NOT_FOUND',
          message: 'Route not found',
        });
      }
    });
  });

  describe('Group J — Interaction with earlier modules & bootstrapServer', () => {
    it('79, 80, 81, 82, 83: updates M5 list/search seats, reopens sold-out events, preserves M4 delete 409 on cancelled-only event, supports book->cancel->rebook and M7 seat conservation', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, {
        name: 'Cross Module Concert',
        seatsAvailable: 5,
      });

      // Book all 5 -> sold out
      const firstBooking = await createBooking(app, standardUser.token, event.id, 5);

      const listSoldOut = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(listSoldOut.status).toBe(200);
      expect(
        (listSoldOut.body as EventListBody).events.find((e) => e.id === event.id)?.seatsAvailable,
      ).toBe(0);

      const soldOutBook = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${secondUser.token}`)
        .send({ tickets: 1 });
      expect(soldOutBook.status).toBe(409);
      expect((soldOutBook.body as ErrorBody).code).toBe('SOLD_OUT');

      // Cancel booking -> M5 list and search reflect restored 5 seats (79)
      const cancelRes = await request(app)
        .post(`/api/bookings/${firstBooking.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(cancelRes.status).toBe(200);

      const listAfterCancel = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(
        (listAfterCancel.body as EventListBody).events.find((e) => e.id === event.id)
          ?.seatsAvailable,
      ).toBe(5);

      const searchAfterCancel = await request(app)
        .get('/api/events/search?name=Cross%20Module')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(
        (searchAfterCancel.body as EventListBody).events.find((e) => e.id === event.id)
          ?.seatsAvailable,
      ).toBe(5);

      // 81: Event with ONLY CANCELLED bookings still cannot be deleted (M4/M7 ON DELETE RESTRICT)
      const delRes = await request(app)
        .delete(`/api/events/${event.id}`)
        .set('Authorization', `Bearer ${adminUser.token}`);
      expect(delRes.status).toBe(409);
      expect(delRes.body).toEqual({
        statusCode: 409,
        code: 'EVENT_HAS_BOOKINGS',
        message: 'Cannot delete an event with existing bookings',
      });
      expect(await prisma.event.findUnique({ where: { id: event.id } })).not.toBeNull();
      expect(await prisma.booking.findUnique({ where: { id: firstBooking.id } })).not.toBeNull();

      // 80 & 82: Sold-out event becomes bookable again and same user can book, cancel, and rebook
      const secondBooking = await createBooking(app, standardUser.token, event.id, 3);
      const addRes = await request(app)
        .post(`/api/events/${event.id}/add-seats`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ seats: 4 });
      expect(addRes.status).toBe(200);

      // 82: GET /api/bookings/me contains both CANCELLED and CONFIRMED bookings
      const myList = await request(app)
        .get('/api/bookings/me')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(myList.status).toBe(200);
      const myStatuses = new Map(
        (myList.body as MyBookingsListBody).bookings.map((b) => [b.id, b.status]),
      );
      expect(myStatuses.get(firstBooking.id)).toBe('CANCELLED');
      expect(myStatuses.get(secondBooking.id)).toBe('CONFIRMED');

      // 83: M7 conservation invariant holds after book + cancel + rebook + add-seats
      const dbEvent = await prisma.event.findUnique({ where: { id: event.id } });
      const confirmedRows = await prisma.booking.findMany({
        where: { eventId: event.id, status: 'CONFIRMED' },
      });
      const confirmedTickets = confirmedRows.reduce((sum, r) => sum + r.tickets, 0);
      expect(dbEvent?.seatsAvailable).toBe(6);
      expect(confirmedTickets + (dbEvent?.seatsAvailable ?? 0)).toBe(5 + 4);
    });

    it('bootstrapServer mounts GET /api/bookings/me and POST /api/bookings/:id/cancel cleanly', async () => {
      let capturedApp: Express | undefined;
      const fakeServer = {
        close: (cb?: (err?: Error) => void) => {
          if (cb) cb();
          return fakeServer;
        },
      } as unknown as Server;

      const { shutdown } = await bootstrapServer({
        rawEnv: {
          NODE_ENV: 'test',
          PORT: '3000',
          DATABASE_URL: databaseUrl,
          JWT_SECRET: 'bootstrap-m8-secret',
          JWT_EXPIRES_IN: '1h',
        },
        listen: (expressApp) => {
          capturedApp = expressApp;
          return fakeServer;
        },
      });

      try {
        expect(capturedApp).toBeDefined();
        if (!capturedApp) return;

        const signer = new JwtTokenService({
          secret: 'bootstrap-m8-secret',
          expiresIn: '1h',
        });
        const bootAdminToken = signer.sign({ sub: adminUser.id, role: 'ADMIN' });
        const bootUserToken = signer.sign({ sub: standardUser.id, role: 'USER' });

        const createEventRes = await request(capturedApp)
          .post('/api/events')
          .set('Authorization', `Bearer ${bootAdminToken}`)
          .send(validEventPayload({ code: 'BOOT-M8-2030', seatsAvailable: 10 }));
        expect(createEventRes.status).toBe(201);
        const eventId = (createEventRes.body as EventSuccessBody).event.id;

        const bookRes = await request(capturedApp)
          .post(`/api/events/${eventId}/book`)
          .set('Authorization', `Bearer ${bootUserToken}`)
          .send({ tickets: 2 });
        expect(bookRes.status).toBe(201);
        const bookingId = (bookRes.body as BookingCreateBody).booking.id;

        const listBeforeRes = await request(capturedApp)
          .get('/api/bookings/me')
          .set('Authorization', `Bearer ${bootUserToken}`);
        expect(listBeforeRes.status).toBe(200);
        expect((listBeforeRes.body as MyBookingsListBody).bookings[0]?.canCancel).toBe(true);

        const cancelRes = await request(capturedApp)
          .post(`/api/bookings/${bookingId}/cancel`)
          .set('Authorization', `Bearer ${bootUserToken}`);
        expect(cancelRes.status).toBe(200);
        expect((cancelRes.body as { booking: MyBookingJson }).booking.status).toBe('CANCELLED');
        expect((cancelRes.body as { booking: MyBookingJson }).booking.canCancel).toBe(false);
      } finally {
        await shutdown();
      }
    });
  });
});
