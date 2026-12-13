import type { Server } from 'node:http';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { hashAuthToken } from '../src/auth/tokenRevocationStore';
import { MAX_TICKETS_PER_BOOKING } from '../src/bookings/bookingSchemas';
import { BookingsService } from '../src/bookings/bookingsService';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { EventQueryService } from '../src/events/eventQueryService';
import { MAX_PRICE_IN_PAISE } from '../src/events/eventSchemas';
import { EventsService } from '../src/events/eventsService';
import type { BookingRepository } from '../src/repositories/bookingRepository';
import { PrismaBookingRepository } from '../src/repositories/prismaBookingRepository';
import { PrismaEventRepository } from '../src/repositories/prismaEventRepository';
import { PrismaTokenRevocationStore } from '../src/repositories/prismaTokenRevocationStore';
import { bootstrapServer } from '../src/server';
import type { Clock } from '../src/utils/clock';

interface BookingJson {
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
}

interface BookingSuccessBody {
  booking: BookingJson;
}

interface EventJson {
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
}

interface EventSuccessBody {
  event: EventJson;
}

interface PublicEventJson {
  id: string;
  code: string;
  name: string;
  venue: string;
  category: 'concert' | 'conference' | 'sports' | 'theatre';
  startsAt: string;
  priceInPaise: number;
  seatsAvailable: number;
}

interface EventListBody {
  events: PublicEventJson[];
  truncated: boolean;
  limit: number;
}

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000099';
const EXPECTED_BOOKING_KEYS = [
  'bookedAt',
  'createdAt',
  'event',
  'eventId',
  'id',
  'seats',
  'status',
  'tickets',
  'totalInPaise',
  'userId',
];

const validEventPayload = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  code: `BOOK-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
  name: 'Summer Music Festival',
  venue: 'NSCI Dome, Mumbai',
  category: 'concert',
  startsAt: '2027-06-15T18:00:00.000Z',
  priceInPaise: 250000,
  seatsAvailable: 100,
  ...overrides,
});

describe('M7 Book Tickets HTTP & PostgreSQL Integration', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const eventRepository = new PrismaEventRepository(prisma);
  const bookingRepository = new PrismaBookingRepository(prisma);
  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);
  const jwtSecret = 'm7-bookings-integration-jwt-secret';

  let currentNow = new Date('2026-12-12T10:00:00.000Z');
  const clock: Clock = {
    now: () => currentNow,
  };

  const tokenService = new JwtTokenService({
    secret: jwtSecret,
    expiresIn: '1h',
    clock,
  });

  const buildApp = (bookingRepo: BookingRepository = bookingRepository) => {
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
    app: Express,
    adminToken: string,
    overrides: Record<string, unknown> = {},
  ): Promise<EventJson> => {
    const res = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validEventPayload(overrides));
    expect(res.status).toBe(201);
    return (res.body as EventSuccessBody).event;
  };

  const assertSeatConservation = async (
    eventId: string,
    startingSeats: number,
    addedSeats = 0,
  ): Promise<void> => {
    const eventRow = await prisma.event.findUnique({ where: { id: eventId } });
    expect(eventRow).not.toBeNull();
    if (!eventRow) return;
    expect(eventRow.seatsAvailable).toBeGreaterThanOrEqual(0);

    const bookings = await prisma.booking.findMany({
      where: { eventId, status: 'CONFIRMED' },
    });
    const confirmedTickets = bookings.reduce((sum, row) => sum + row.tickets, 0);
    expect(confirmedTickets + eventRow.seatsAvailable).toBe(startingSeats + addedSeats);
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

    adminUser = await createTestUser('ADMIN', 'admin');
    standardUser = await createTestUser('USER', 'buyer1');
    secondUser = await createTestUser('USER', 'buyer2');
  });

  afterAll(async () => {
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await prisma.revokedToken.deleteMany();
    await prisma.$disconnect();
  });

  describe('Group A — Success (201 Created)', () => {
    it('1, 2, 3, 4, 5, 6, 14, 15: logged-in USER books 2 tickets, decreases seats, persists CONFIRMED row with Clock bookedAt & exact contract', async () => {
      const fixedNow = new Date('2026-12-12T10:15:30.250Z');
      currentNow = fixedNow;
      const app = buildApp();
      const freshUserToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      const freshAdminToken = tokenService.sign({ sub: adminUser.id, role: 'ADMIN' });

      const event = await createTestEvent(app, freshAdminToken, {
        name: 'Exact Contract Show',
        startsAt: '2027-07-01T19:30:00.000Z',
        priceInPaise: 149900,
        seatsAvailable: 25,
      });

      const res = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${freshUserToken}`)
        .send({ tickets: 2 });

      expect(res.status).toBe(201);
      const body = res.body as BookingSuccessBody;
      expect(Object.keys(body)).toEqual(['booking']);
      expect(Object.keys(body.booking).sort()).toEqual(EXPECTED_BOOKING_KEYS);
      expect(Object.keys(body.booking.event).sort()).toEqual(['name', 'startsAt']);

      expect(body.booking.userId).toBe(standardUser.id);
      expect(body.booking.eventId).toBe(event.id);
      expect(body.booking.tickets).toBe(2);
      expect(body.booking.totalInPaise).toBe(299800);
      expect(Number.isInteger(body.booking.totalInPaise)).toBe(true);
      expect(body.booking.status).toBe('CONFIRMED');
      expect(body.booking.bookedAt).toBe(fixedNow.toISOString());
      expect(body.booking.event).toEqual({
        name: 'Exact Contract Show',
        startsAt: '2027-07-01T19:30:00.000Z',
      });

      const dbEvent = await prisma.event.findUnique({ where: { id: event.id } });
      expect(dbEvent?.seatsAvailable).toBe(23);

      const dbBookings = await prisma.booking.findMany({ where: { eventId: event.id } });
      expect(dbBookings).toHaveLength(1);
      const dbBooking = dbBookings[0];
      expect(dbBooking?.id).toBe(body.booking.id);
      expect(dbBooking?.userId).toBe(standardUser.id);
      expect(dbBooking?.eventId).toBe(event.id);
      expect(dbBooking?.tickets).toBe(2);
      expect(dbBooking?.totalInPaise).toBe(299800);
      expect(dbBooking?.status).toBe('CONFIRMED');
      expect(dbBooking?.bookedAt).toEqual(fixedNow);
      expect(dbBooking?.createdAt.toISOString()).toBe(body.booking.createdAt);
    });

    it('7, 8, 9: booking minimum (1), maximum (10), and exact last seats leaving 0 succeeds', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 14 });

      const minRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 1 });
      expect(minRes.status).toBe(201);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(13);

      const maxRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: MAX_TICKETS_PER_BOOKING });
      expect(maxRes.status).toBe(201);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(3);

      const lastRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${secondUser.token}`)
        .send({ tickets: 3 });
      expect(lastRes.status).toBe(201);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(0);
    });

    it('10, 11, 12, 13: ADMIN can book, same user can book twice, different users succeed, and unrelated event is untouched', async () => {
      const app = buildApp();
      const eventA = await createTestEvent(app, adminUser.token, {
        code: 'EVT-A',
        seatsAvailable: 20,
      });
      const eventB = await createTestEvent(app, adminUser.token, {
        code: 'EVT-B',
        seatsAvailable: 50,
      });
      const beforeB = await prisma.event.findUnique({ where: { id: eventB.id } });

      const firstSameUser = await request(app)
        .post(`/api/events/${eventA.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });
      const secondSameUser = await request(app)
        .post(`/api/events/${eventA.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 3 });
      const otherUserRes = await request(app)
        .post(`/api/events/${eventA.id}/book`)
        .set('Authorization', `Bearer ${secondUser.token}`)
        .send({ tickets: 4 });
      const adminRes = await request(app)
        .post(`/api/events/${eventA.id}/book`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ tickets: 1 });

      expect(firstSameUser.status).toBe(201);
      expect(secondSameUser.status).toBe(201);
      expect(otherUserRes.status).toBe(201);
      expect(adminRes.status).toBe(201);
      expect((adminRes.body as BookingSuccessBody).booking.userId).toBe(adminUser.id);
      expect((firstSameUser.body as BookingSuccessBody).booking.id).not.toBe(
        (secondSameUser.body as BookingSuccessBody).booking.id,
      );

      expect((await prisma.event.findUnique({ where: { id: eventA.id } }))?.seatsAvailable).toBe(
        10,
      );
      expect(await prisma.booking.count({ where: { eventId: eventA.id } })).toBe(4);
      expect(await prisma.event.findUnique({ where: { id: eventB.id } })).toEqual(beforeB);
    });
  });

  describe('Group B — Price snapshot', () => {
    it('16, 17, 18, 19, 20: keeps price snapshot across PUT updates, supports free events and max price x max tickets without float or overflow', async () => {
      const app = buildApp();
      const paidEvent = await createTestEvent(app, adminUser.token, {
        code: 'PRICE-1',
        priceInPaise: 100000,
        seatsAvailable: 20,
      });

      const beforeUpdateBooking = await request(app)
        .post(`/api/events/${paidEvent.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });
      expect(beforeUpdateBooking.status).toBe(201);
      const firstId = (beforeUpdateBooking.body as BookingSuccessBody).booking.id;
      expect((beforeUpdateBooking.body as BookingSuccessBody).booking.totalInPaise).toBe(200000);

      const putRes = await request(app)
        .put(`/api/events/${paidEvent.id}`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ priceInPaise: 150000 });
      expect(putRes.status).toBe(200);

      const afterUpdateBooking = await request(app)
        .post(`/api/events/${paidEvent.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });
      expect(afterUpdateBooking.status).toBe(201);
      expect((afterUpdateBooking.body as BookingSuccessBody).booking.totalInPaise).toBe(300000);

      const originalDb = await prisma.booking.findUnique({ where: { id: firstId } });
      expect(originalDb?.totalInPaise).toBe(200000);

      // 18: Free event
      const freeEvent = await createTestEvent(app, adminUser.token, {
        code: 'FREE-1',
        priceInPaise: 0,
        seatsAvailable: 10,
      });
      const freeRes = await request(app)
        .post(`/api/events/${freeEvent.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 3 });
      expect(freeRes.status).toBe(201);
      expect((freeRes.body as BookingSuccessBody).booking.totalInPaise).toBe(0);
      expect(Number.isInteger((freeRes.body as BookingSuccessBody).booking.totalInPaise)).toBe(
        true,
      );

      // 19 & 20: Max price x max tickets (10_000_000 * 10 = 100_000_000)
      const maxEvent = await createTestEvent(app, adminUser.token, {
        code: 'MAX-PRICE',
        priceInPaise: MAX_PRICE_IN_PAISE,
        seatsAvailable: 10,
      });
      const maxRes = await request(app)
        .post(`/api/events/${maxEvent.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: MAX_TICKETS_PER_BOOKING });
      expect(maxRes.status).toBe(201);
      const maxTotal = (maxRes.body as BookingSuccessBody).booking.totalInPaise;
      expect(maxTotal).toBe(100_000_000);
      expect(Number.isInteger(maxTotal)).toBe(true);

      const maxDb = await prisma.booking.findUnique({
        where: { id: (maxRes.body as BookingSuccessBody).booking.id },
      });
      expect(maxDb?.totalInPaise).toBe(100_000_000);
      expect(Number.isInteger(maxDb?.totalInPaise)).toBe(true);
    });
  });

  describe('Group C — Validation (400, seats unchanged, zero bookings)', () => {
    it('21-31: rejects invalid tickets, empty/malformed/array bodies, unknown fields including userId/status/totalInPaise/bookedAt, and never echoes raw input', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 50 });

      const invalidPayloads: unknown[] = [
        {},
        { tickets: 0 },
        { tickets: -1 },
        { tickets: -10 },
        { tickets: 1.5 },
        { tickets: '2' },
        { tickets: ' 2 ' },
        { tickets: null },
        { tickets: true },
        { tickets: false },
        { tickets: [2] },
        { tickets: { count: 2 } },
        { tickets: MAX_TICKETS_PER_BOOKING + 1 },
        { tickets: 1e21 },
        { tickets: Number.MAX_SAFE_INTEGER },
        { tickets: 2, userId: secondUser.id },
        { tickets: 2, eventId: event.id },
        { tickets: 2, status: 'CANCELLED' },
        { tickets: 2, totalInPaise: 1 },
        { tickets: 2, bookedAt: '2026-12-12T10:00:00.000Z' },
        { tickets: 2, extraField: 'nope' },
      ];

      for (const payload of invalidPayloads) {
        const res = await request(app)
          .post(`/api/events/${event.id}/book`)
          .set('Authorization', `Bearer ${standardUser.token}`)
          .send(payload as object);
        expect(res.status).toBe(400);
        const body = res.body as ErrorBody;
        expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(body.code).toBe('VALIDATION_ERROR');
      }

      // 28: 1e309 parses to Infinity in JS JSON.parse -> VALIDATION_ERROR; Infinity/NaN -> INVALID_JSON
      const overflowRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .set('Content-Type', 'application/json')
        .send('{"tickets":1e309}');
      expect(overflowRes.status).toBe(400);
      expect((overflowRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      for (const rawInvalidJson of ['{"tickets":Infinity}', '{"tickets":NaN}', '{bad']) {
        const res = await request(app)
          .post(`/api/events/${event.id}/book`)
          .set('Authorization', `Bearer ${standardUser.token}`)
          .set('Content-Type', 'application/json')
          .send(rawInvalidJson);
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('INVALID_JSON');
      }

      // 29: empty body and array body
      const emptyRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(emptyRes.status).toBe(400);
      expect((emptyRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const arrayRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send([2]);
      expect(arrayRes.status).toBe(400);
      expect((arrayRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      // 31: lists failing field and does not echo raw input
      const sentinelRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 'RAW_TICKET_SENTINEL_123', unknownSecretKey: 'RAW_EXTRA_SENTINEL' });
      expect(sentinelRes.status).toBe(400);
      const sentinelBody = sentinelRes.body as ErrorBody;
      expect(sentinelBody.message).toContain('tickets');
      expect(sentinelBody.message).toContain('unknownSecretKey');
      expect(sentinelRes.text).not.toContain('RAW_TICKET_SENTINEL_123');
      expect(sentinelRes.text).not.toContain('RAW_EXTRA_SENTINEL');

      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(50);
      expect(await prisma.booking.count()).toBe(0);
    });
  });

  describe('Group D — Seat rules', () => {
    it('32, 33, 34, 35: differentiates INSUFFICIENT_SEATS vs SOLD_OUT without revealing seats count or other users bookings', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 3 });

      const tooManyRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 5 });
      expect(tooManyRes.status).toBe(409);
      expect(Object.keys(tooManyRes.body as Record<string, unknown>).sort()).toEqual([
        'code',
        'message',
        'statusCode',
      ]);
      expect(tooManyRes.body).toEqual({
        statusCode: 409,
        code: 'INSUFFICIENT_SEATS',
        message: 'Not enough seats available for this booking',
      });
      expect(tooManyRes.text).not.toContain('3');
      expect(tooManyRes.text).not.toContain(standardUser.id);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(3);
      expect(await prisma.booking.count()).toBe(0);

      // Exact seats succeeds, leaving 0
      const exactRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 3 });
      expect(exactRes.status).toBe(201);
      const firstBookingId = (exactRes.body as BookingSuccessBody).booking.id;

      // Subsequent request on 0 seats returns SOLD_OUT without leaking first user's booking
      const soldOutRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${secondUser.token}`)
        .send({ tickets: 1 });
      expect(soldOutRes.status).toBe(409);
      expect(soldOutRes.body).toEqual({
        statusCode: 409,
        code: 'SOLD_OUT',
        message: 'Event is sold out',
      });
      expect(soldOutRes.text).not.toContain(standardUser.id);
      expect(soldOutRes.text).not.toContain(firstBookingId);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(0);
      expect(await prisma.booking.count()).toBe(1);
    });
  });

  describe('Group E — Event state & Group F — HTTP Atomicity', () => {
    it('36-43, 47: handles unknown/malformed/deleted/started/exact-now/now+1ms/past events and leaves DB unchanged on every rejection', async () => {
      const app = buildApp();
      const upcoming = await createTestEvent(app, adminUser.token, {
        code: 'STATE-LIVE',
        startsAt: '2026-12-12T10:30:00.000Z',
        seatsAvailable: 100,
      });
      const toDelete = await createTestEvent(app, adminUser.token, {
        code: 'STATE-DEL',
        startsAt: '2027-01-01T10:00:00.000Z',
        seatsAvailable: 20,
      });

      const delRes = await request(app)
        .delete(`/api/events/${toDelete.id}`)
        .set('Authorization', `Bearer ${adminUser.token}`);
      expect(delRes.status).toBe(204);

      const snapshotBefore = await prisma.event.findMany();

      // 36: unknown UUID -> 404
      const unknownRes = await request(app)
        .post(`/api/events/${UNKNOWN_UUID}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });
      expect(unknownRes.status).toBe(404);
      expect(unknownRes.body).toEqual({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Event not found',
      });

      // 37: malformed ID -> 400 (M4 rule)
      const malformedRes = await request(app)
        .post('/api/events/BAD_RAW_ID_XYZ/book')
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });
      expect(malformedRes.status).toBe(400);
      expect((malformedRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      expect((malformedRes.body as ErrorBody).message).toContain('id');
      expect(malformedRes.text).not.toContain('BAD_RAW_ID_XYZ');

      // 38: deleted event -> 404
      const deletedRes = await request(app)
        .post(`/api/events/${toDelete.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });
      expect(deletedRes.status).toBe(404);

      // 41: startsAt = now + 1ms succeeds
      currentNow = new Date('2026-12-12T10:29:59.999Z');
      const oneMsToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      const oneMsRes = await request(app)
        .post(`/api/events/${upcoming.id}/book`)
        .set('Authorization', `Bearer ${oneMsToken}`)
        .send({ tickets: 1 });
      expect(oneMsRes.status).toBe(201);

      const snapshotAfterOneMs = await prisma.event.findMany();

      // 40: startsAt === now -> 409 EVENT_ALREADY_STARTED
      currentNow = new Date('2026-12-12T10:30:00.000Z');
      const atStartToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      const atStartRes = await request(app)
        .post(`/api/events/${upcoming.id}/book`)
        .set('Authorization', `Bearer ${atStartToken}`)
        .send({ tickets: 1 });
      expect(atStartRes.status).toBe(409);
      expect(atStartRes.body).toEqual({
        statusCode: 409,
        code: 'EVENT_ALREADY_STARTED',
        message: 'Cannot book tickets for an event that has already started',
      });

      // 39 & 42: 1 second ago / past event with 99 seats remaining -> 409 EVENT_ALREADY_STARTED
      currentNow = new Date('2026-12-12T10:30:01.000Z');
      const pastToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      const pastRes = await request(app)
        .post(`/api/events/${upcoming.id}/book`)
        .set('Authorization', `Bearer ${pastToken}`)
        .send({ tickets: 2 });
      expect(pastRes.status).toBe(409);
      expect((pastRes.body as ErrorBody).code).toBe('EVENT_ALREADY_STARTED');

      // 43 & 47: seats and bookings completely unchanged by rejections
      expect(snapshotBefore).toHaveLength(1);
      expect(await prisma.event.findMany()).toEqual(snapshotAfterOneMs);
      expect(await prisma.booking.count()).toBe(1);
    });
  });

  describe('Group G — Concurrency (PostgreSQL integration)', () => {
    it('48 & 57: 5 seats left, 10 simultaneous requests for 1 ticket each -> 5 succeed, 5 fail, seats end at 0', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 5 });

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          request(app)
            .post(`/api/events/${event.id}/book`)
            .set('Authorization', `Bearer ${standardUser.token}`)
            .send({ tickets: 1 }),
        ),
      );

      expect(responses.filter((r) => r.status === 201)).toHaveLength(5);
      expect(responses.filter((r) => r.status === 409)).toHaveLength(5);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(0);
      await assertSeatConservation(event.id, 5);
    });

    it('49 & 57: 5 seats left, 10 simultaneous requests for 2 tickets each -> 2 succeed, seats end at 1, never negative', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 5 });

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          request(app)
            .post(`/api/events/${event.id}/book`)
            .set('Authorization', `Bearer ${standardUser.token}`)
            .send({ tickets: 2 }),
        ),
      );

      expect(responses.filter((r) => r.status === 201)).toHaveLength(2);
      expect(responses.filter((r) => r.status === 409)).toHaveLength(8);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(1);
      await assertSeatConservation(event.id, 5);
    });

    it('50 & 57: 1 seat left, 20 simultaneous requests by different users -> exactly 1 booking exists', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 1 });
      const users = await Promise.all(
        Array.from({ length: 20 }, (_, i) => createTestUser('USER', `race-u-${i}`)),
      );

      const responses = await Promise.all(
        users.map((u) =>
          request(app)
            .post(`/api/events/${event.id}/book`)
            .set('Authorization', `Bearer ${u.token}`)
            .send({ tickets: 1 }),
        ),
      );

      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      expect(responses.filter((r) => r.status === 409)).toHaveLength(19);
      expect(await prisma.booking.count({ where: { eventId: event.id } })).toBe(1);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(0);
      await assertSeatConservation(event.id, 1);
    });

    it('51 & 57: same user sending 5 simultaneous requests for last 5 seats never exceeds seats', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 5 });

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app)
            .post(`/api/events/${event.id}/book`)
            .set('Authorization', `Bearer ${standardUser.token}`)
            .send({ tickets: 5 }),
        ),
      );

      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      expect(responses.filter((r) => r.status === 409)).toHaveLength(4);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(0);
      await assertSeatConservation(event.id, 5);
    });

    it('52 & 57: concurrent bookings and add-seats (M6) end at original + added - booked', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 20 });

      const bookRequests = Array.from({ length: 5 }, () =>
        request(app)
          .post(`/api/events/${event.id}/book`)
          .set('Authorization', `Bearer ${standardUser.token}`)
          .send({ tickets: 2 }),
      );
      const addRequests = Array.from({ length: 4 }, () =>
        request(app)
          .post(`/api/events/${event.id}/add-seats`)
          .set('Authorization', `Bearer ${adminUser.token}`)
          .send({ seats: 5 }),
      );

      const [bookResults, addResults] = await Promise.all([
        Promise.all(bookRequests),
        Promise.all(addRequests),
      ]);

      for (const r of [...bookResults, ...addResults]) {
        expect([200, 201]).toContain(r.status);
      }
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(30);
      await assertSeatConservation(event.id, 20, 20);
    });

    it('53 & 57: concurrent booking and PUT changing venue (M4) preserve both changes', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, {
        venue: 'Original Hall',
        seatsAvailable: 25,
      });

      const [bookRes, putRes] = await Promise.all([
        request(app)
          .post(`/api/events/${event.id}/book`)
          .set('Authorization', `Bearer ${standardUser.token}`)
          .send({ tickets: 3 }),
        request(app)
          .put(`/api/events/${event.id}`)
          .set('Authorization', `Bearer ${adminUser.token}`)
          .send({ venue: 'Concurrent Updated Hall' }),
      ]);

      expect(bookRes.status).toBe(201);
      expect(putRes.status).toBe(200);

      const dbEvent = await prisma.event.findUnique({ where: { id: event.id } });
      expect(dbEvent?.seatsAvailable).toBe(22);
      expect(dbEvent?.venue).toBe('Concurrent Updated Hall');
      await assertSeatConservation(event.id, 25);
    });

    it('54 & 57: concurrent booking and event DELETE yields either (201 + 409) or (404 + 204), never an orphan booking', async () => {
      const app = buildApp();

      for (let attempt = 0; attempt < 6; attempt += 1) {
        const event = await createTestEvent(app, adminUser.token, {
          code: `RACE-DEL-${attempt}`,
          seatsAvailable: 10,
        });

        const [bookRes, delRes] = await Promise.all([
          request(app)
            .post(`/api/events/${event.id}/book`)
            .set('Authorization', `Bearer ${standardUser.token}`)
            .send({ tickets: 2 }),
          request(app)
            .delete(`/api/events/${event.id}`)
            .set('Authorization', `Bearer ${adminUser.token}`),
        ]);

        const bookings = await prisma.booking.findMany({ where: { eventId: event.id } });
        const dbEvent = await prisma.event.findUnique({ where: { id: event.id } });

        if (bookRes.status === 201) {
          expect(delRes.status).toBe(409);
          expect((delRes.body as ErrorBody).code).toBe('EVENT_HAS_BOOKINGS');
          expect(dbEvent).not.toBeNull();
          expect(bookings).toHaveLength(1);
          await assertSeatConservation(event.id, 10);
        } else {
          expect(bookRes.status).toBe(404);
          expect(delRes.status).toBe(204);
          expect(dbEvent).toBeNull();
          expect(bookings).toHaveLength(0);
        }
      }
    });

    it('55 & 57: concurrent bookings across the exact event start moment using injected Clock never create a post-start booking', async () => {
      const app = buildApp();
      const startTime = new Date('2026-12-12T10:30:00.000Z');
      currentNow = new Date('2026-12-12T10:29:59.999Z');
      const freshAdminToken = tokenService.sign({ sub: adminUser.id, role: 'ADMIN' });
      const freshUserToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });

      const event = await createTestEvent(app, freshAdminToken, {
        startsAt: startTime.toISOString(),
        seatsAvailable: 20,
      });

      const bookingCalls = Array.from({ length: 10 }, (_, idx) => {
        if (idx === 4) {
          currentNow = startTime;
        }
        return request(app)
          .post(`/api/events/${event.id}/book`)
          .set('Authorization', `Bearer ${freshUserToken}`)
          .send({ tickets: 1 });
      });

      const results = await Promise.all(bookingCalls);
      const successes = results.filter((r) => r.status === 201);
      const startedRejects = results.filter((r) => r.status === 409);

      expect(successes.length + startedRejects.length).toBe(10);
      expect(startedRejects.length).toBeGreaterThanOrEqual(6);
      for (const rejected of startedRejects) {
        expect((rejected.body as ErrorBody).code).toBe('EVENT_ALREADY_STARTED');
      }

      const persisted = await prisma.booking.findMany({ where: { eventId: event.id } });
      for (const row of persisted) {
        expect(row.bookedAt.getTime()).toBeLessThan(startTime.getTime());
      }
      await assertSeatConservation(event.id, 20);
    });

    it('56 & 57: repeats tests 48-50 across 5 rounds with exact conservation invariants', async () => {
      const app = buildApp();
      const users20 = await Promise.all(
        Array.from({ length: 20 }, (_, i) => createTestUser('USER', `loop-u-${i}`)),
      );

      for (let round = 0; round < 5; round += 1) {
        const e48 = await createTestEvent(app, adminUser.token, {
          code: `LOOP48-${round}`,
          seatsAvailable: 5,
        });
        const r48 = await Promise.all(
          Array.from({ length: 10 }, () =>
            request(app)
              .post(`/api/events/${e48.id}/book`)
              .set('Authorization', `Bearer ${standardUser.token}`)
              .send({ tickets: 1 }),
          ),
        );
        expect(r48.filter((r) => r.status === 201)).toHaveLength(5);
        await assertSeatConservation(e48.id, 5);

        const e49 = await createTestEvent(app, adminUser.token, {
          code: `LOOP49-${round}`,
          seatsAvailable: 5,
        });
        const r49 = await Promise.all(
          Array.from({ length: 10 }, () =>
            request(app)
              .post(`/api/events/${e49.id}/book`)
              .set('Authorization', `Bearer ${standardUser.token}`)
              .send({ tickets: 2 }),
          ),
        );
        expect(r49.filter((r) => r.status === 201)).toHaveLength(2);
        await assertSeatConservation(e49.id, 5);

        const e50 = await createTestEvent(app, adminUser.token, {
          code: `LOOP50-${round}`,
          seatsAvailable: 1,
        });
        const r50 = await Promise.all(
          users20.map((u) =>
            request(app)
              .post(`/api/events/${e50.id}/book`)
              .set('Authorization', `Bearer ${u.token}`)
              .send({ tickets: 1 }),
          ),
        );
        expect(r50.filter((r) => r.status === 201)).toHaveLength(1);
        await assertSeatConservation(e50.id, 1);
      }
    }, 30000);
  });

  describe('Group H — Authentication', () => {
    it('58, 59, 60, 61, 62: rejects missing/invalid/expired/revoked tokens before validation/404 and rejects userId in body', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 20 });

      // 58 & 60 & 61: no token
      const noTokenRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .send({ tickets: 2 });
      expect(noTokenRes.status).toBe(401);

      const invalidBodyNoToken = await request(app)
        .post(`/api/events/${event.id}/book`)
        .send({ tickets: 0 });
      expect(invalidBodyNoToken.status).toBe(401);

      const unknownIdNoToken = await request(app)
        .post(`/api/events/${UNKNOWN_UUID}/book`)
        .send({ tickets: 2 });
      expect(unknownIdNoToken.status).toBe(401);

      // 59: bad signature, revoked, expired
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
        const res = await request(app)
          .post(`/api/events/${event.id}/book`)
          .set('Authorization', `Bearer ${badToken}`)
          .send({ tickets: 2 });
        expect(res.status).toBe(401);
        expect((res.body as ErrorBody).code).toBe('UNAUTHORIZED');
      }

      // 62: userId in body rejected
      const impersonateRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2, userId: secondUser.id });
      expect(impersonateRes.status).toBe(400);
      expect((impersonateRes.body as ErrorBody).message).toContain('userId');
      expect(await prisma.booking.count({ where: { userId: secondUser.id } })).toBe(0);

      // Expired token
      currentNow = new Date('2026-12-12T11:00:01.000Z');
      const expiredRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });
      expect(expiredRes.status).toBe(401);
    });

    it('63: token for a deleted user follows the M3 rule (authenticate does not check users; DB FK rolls back and returns 401)', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 10 });
      const doomedUser = await createTestUser('USER', 'doomed');

      await prisma.user.delete({ where: { id: doomedUser.id } });

      // M3 Decision 1: authenticate does not query users -> invalid body hits validation (400), not 401
      const invalidBodyRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${doomedUser.token}`)
        .send({ tickets: 0 });
      expect(invalidBodyRes.status).toBe(400);

      // Valid booking hits bookings_user_id_fkey -> rolls back seats cleanly and returns 401 UNAUTHORIZED
      const bookRes = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${doomedUser.token}`)
        .send({ tickets: 3 });
      expect(bookRes.status).toBe(401);
      expect(bookRes.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });

      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(10);
      expect(await prisma.booking.count()).toBe(0);
    });
  });

  describe('Group J — Interaction with earlier modules & bootstrapServer', () => {
    it('73, 74, 75, 77: interacts with M5 listing/search, M6 add-seats, and M4 unbooked delete', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, {
        name: 'Interactive Concert',
        seatsAvailable: 10,
      });
      const unbookedEvent = await createTestEvent(app, adminUser.token, {
        name: 'Unbooked Concert',
        seatsAvailable: 10,
      });

      // 73: booking reduces M5 list/search seatsAvailable
      const book4 = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 4 });
      expect(book4.status).toBe(201);

      const listAfter4 = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(listAfter4.status).toBe(200);
      expect(
        (listAfter4.body as EventListBody).events.find((e) => e.id === event.id)?.seatsAvailable,
      ).toBe(6);

      const searchAfter4 = await request(app)
        .get('/api/events/search?name=Interactive')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(searchAfter4.status).toBe(200);
      expect(
        (searchAfter4.body as EventListBody).events.find((e) => e.id === event.id)?.seatsAvailable,
      ).toBe(6);

      // 74: sold-out event remains in M5 list/search with 0 seats
      const book6 = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 6 });
      expect(book6.status).toBe(201);

      const listSoldOut = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${standardUser.token}`);
      expect(
        (listSoldOut.body as EventListBody).events.find((e) => e.id === event.id)?.seatsAvailable,
      ).toBe(0);

      // 75: add-seats (M6) makes sold-out event bookable again
      const addRes = await request(app)
        .post(`/api/events/${event.id}/add-seats`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ seats: 5 });
      expect(addRes.status).toBe(200);

      const bookAfterAdd = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });
      expect(bookAfterAdd.status).toBe(201);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(3);

      // 77: unbooked event can still be deleted
      const delUnbooked = await request(app)
        .delete(`/api/events/${unbookedEvent.id}`)
        .set('Authorization', `Bearer ${adminUser.token}`);
      expect(delUnbooked.status).toBe(204);
    });

    it('bootstrapServer mounts POST /api/events/:id/book for USER and ADMIN', async () => {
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
          JWT_SECRET: 'bootstrap-booking-secret',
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
          secret: 'bootstrap-booking-secret',
          expiresIn: '1h',
        });
        const bootAdminToken = signer.sign({ sub: adminUser.id, role: 'ADMIN' });
        const bootUserToken = signer.sign({ sub: standardUser.id, role: 'USER' });

        const createRes = await request(capturedApp)
          .post('/api/events')
          .set('Authorization', `Bearer ${bootAdminToken}`)
          .send(validEventPayload({ code: 'BOOT-BOOK-2030', seatsAvailable: 20 }));
        expect(createRes.status).toBe(201);
        const createdId = (createRes.body as EventSuccessBody).event.id;

        const userBookRes = await request(capturedApp)
          .post(`/api/events/${createdId}/book`)
          .set('Authorization', `Bearer ${bootUserToken}`)
          .send({ tickets: 2 });
        expect(userBookRes.status).toBe(201);

        const adminBookRes = await request(capturedApp)
          .post(`/api/events/${createdId}/book`)
          .set('Authorization', `Bearer ${bootAdminToken}`)
          .send({ tickets: 1 });
        expect(adminBookRes.status).toBe(201);
      } finally {
        await shutdown();
      }
    });
  });

  describe('Group K — Contract and safety', () => {
    it('79: database failure returns generic 500 shape with no SQL, table, or stack details', async () => {
      const failingRepo: BookingRepository = {
        bookTickets: async () => {
          throw new Error('INSERT INTO "bookings" VALUES (secret_password_col)');
        },
      };
      const app = buildApp(failingRepo);

      const res = await request(app)
        .post(`/api/events/${UNKNOWN_UUID}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .send({ tickets: 2 });

      expect(res.status).toBe(500);
      const body = res.body as ErrorBody;
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(res.text).not.toContain('bookings');
      expect(res.text).not.toContain('INSERT');
      expect(res.text).not.toContain('secret_password_col');
      expect(res.text).not.toContain('stack');
    });

    it('80: very large request bodies (>100kb) are rejected before parsing with 413 PAYLOAD_TOO_LARGE', async () => {
      const app = buildApp();
      const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 10 });
      const oversizedPayload = `{"tickets":2,"padding":"${'x'.repeat(110 * 1024)}"}`;

      const res = await request(app)
        .post(`/api/events/${event.id}/book`)
        .set('Authorization', `Bearer ${standardUser.token}`)
        .set('Content-Type', 'application/json')
        .send(oversizedPayload);

      expect(res.status).toBe(413);
      expect(res.body).toEqual({
        statusCode: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload too large',
      });
    });
  });
});
