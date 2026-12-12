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

interface BookingCreateBody {
  booking: {
    id: string;
    tickets: number;
  };
}

interface EventSuccessBody {
  event: {
    id: string;
    venue: string;
    seatsAvailable: number;
  };
}

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

describe('M8 Group G — Concurrency & seat conservation invariants', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for concurrency tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const eventRepository = new PrismaEventRepository(prisma);
  const bookingRepository = new PrismaBookingRepository(prisma);
  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);
  const jwtSecret = 'm8-concurrency-jwt-secret';

  let currentNow = new Date('2026-12-12T10:00:00.000Z');
  const clock: Clock = { now: () => currentNow };

  const tokenService = new JwtTokenService({
    secret: jwtSecret,
    expiresIn: '1h',
    clock,
  });

  const buildApp = () =>
    createApp({
      db: createDatabaseClient(prisma),
      clock,
      tokenVerifier: tokenService,
      tokenRevocationStore,
      eventsService: new EventsService({ eventRepository, clock }),
      eventQueryService: new EventQueryService({ eventRepository, clock }),
      bookingsService: new BookingsService({
        bookingRepository,
        bookingOperationsRepository: bookingRepository,
        clock,
      }),
    });

  const createTestUser = async (
    role: 'USER' | 'ADMIN' = 'USER',
    prefix = 'conc',
  ): Promise<{ id: string; token: string }> => {
    const created = await prisma.user.create({
      data: {
        email: `${prefix}-${Math.random().toString(36).slice(2)}@example.com`,
        passwordHash: '$2b$10$dummyhashvalueforintegrationtests123456789012345678',
        role,
      },
    });
    return {
      id: created.id,
      token: tokenService.sign({ sub: created.id, role: created.role }),
    };
  };

  const createTestEvent = async (
    app: ReturnType<typeof buildApp>,
    adminToken: string,
    overrides: Record<string, unknown> = {},
  ) => {
    const res = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: `CONC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
        name: 'Concurrency Concert',
        venue: 'Original Hall',
        category: 'concert',
        startsAt: '2027-06-15T18:00:00.000Z',
        priceInPaise: 100000,
        seatsAvailable: 50,
        ...overrides,
      });
    expect(res.status).toBe(201);
    return (res.body as EventSuccessBody).event;
  };

  const createBooking = async (
    app: ReturnType<typeof buildApp>,
    userToken: string,
    eventId: string,
    tickets: number,
  ) => {
    const res = await request(app)
      .post(`/api/events/${eventId}/book`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ tickets });
    expect(res.status).toBe(201);
    return (res.body as BookingCreateBody).booking;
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

    const confirmedBookings = await prisma.booking.findMany({
      where: { eventId, status: 'CONFIRMED' },
    });
    const confirmedTickets = confirmedBookings.reduce((sum, row) => sum + row.tickets, 0);
    expect(confirmedTickets + eventRow.seatsAvailable).toBe(startingSeats + addedSeats);
  };

  let adminUser: { id: string; token: string };
  let standardUser: { id: string; token: string };

  beforeEach(async () => {
    currentNow = new Date('2026-12-12T10:00:00.000Z');
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await prisma.revokedToken.deleteMany();

    adminUser = await createTestUser('ADMIN', 'conc-admin');
    standardUser = await createTestUser('USER', 'conc-user');
  });

  afterAll(async () => {
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await prisma.revokedToken.deleteMany();
    await prisma.$disconnect();
  });

  it('51, 52, 53, 60: 10 simultaneous cancels, 2 tokens of same user, and 3-ticket double cancel return seats exactly once', async () => {
    const app = buildApp();

    // 51: 10 simultaneous cancels of one 4-ticket booking -> 1 x 200, 9 x 409
    const event51 = await createTestEvent(app, adminUser.token, { seatsAvailable: 20 });
    const booking51 = await createBooking(app, standardUser.token, event51.id, 4);
    const res51 = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post(`/api/bookings/${booking51.id}/cancel`)
          .set('Authorization', `Bearer ${standardUser.token}`),
      ),
    );
    expect(res51.filter((r) => r.status === 200)).toHaveLength(1);
    const rejects51 = res51.filter((r) => r.status === 409);
    expect(rejects51).toHaveLength(9);
    for (const r of rejects51) {
      expect((r.body as ErrorBody).code).toBe('ALREADY_CANCELLED');
    }
    expect((await prisma.event.findUnique({ where: { id: event51.id } }))?.seatsAvailable).toBe(20);
    await assertSeatConservation(event51.id, 20);

    // 52 & 53: 3-ticket booking cancelled simultaneously with two distinct tokens -> returns 3 (never 6)
    const event52 = await createTestEvent(app, adminUser.token, { seatsAvailable: 10 });
    const booking52 = await createBooking(app, standardUser.token, event52.id, 3);
    const tokenA = tokenService.sign({ sub: standardUser.id, role: 'USER' });
    const tokenB = tokenService.sign({ sub: standardUser.id, role: 'USER' });
    expect(tokenA).not.toBe(tokenB);

    const [rA, rB] = await Promise.all([
      request(app)
        .post(`/api/bookings/${booking52.id}/cancel`)
        .set('Authorization', `Bearer ${tokenA}`),
      request(app)
        .post(`/api/bookings/${booking52.id}/cancel`)
        .set('Authorization', `Bearer ${tokenB}`),
    ]);
    expect([rA.status, rB.status].sort()).toEqual([200, 409]);
    expect((await prisma.event.findUnique({ where: { id: event52.id } }))?.seatsAvailable).toBe(10);
    await assertSeatConservation(event52.id, 10);
  });

  it('54, 55, 56, 60: concurrent cancel with M7 book, M6 add-seats, and M4 PUT venue preserves exact seats and venue', async () => {
    const app = buildApp();
    const otherUser = await createTestUser('USER', 'conc-other');

    // 54: concurrent cancel(3) + book(2)
    const event54 = await createTestEvent(app, adminUser.token, { seatsAvailable: 15 });
    const booking54 = await createBooking(app, standardUser.token, event54.id, 3);
    const [c54, b54] = await Promise.all([
      request(app)
        .post(`/api/bookings/${booking54.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`),
      request(app)
        .post(`/api/events/${event54.id}/book`)
        .set('Authorization', `Bearer ${otherUser.token}`)
        .send({ tickets: 2 }),
    ]);
    expect(c54.status).toBe(200);
    expect(b54.status).toBe(201);
    expect((await prisma.event.findUnique({ where: { id: event54.id } }))?.seatsAvailable).toBe(13);
    await assertSeatConservation(event54.id, 15);

    // 55: concurrent cancels (+3 x 3) + add-seats (+5 x 2)
    const event55 = await createTestEvent(app, adminUser.token, { seatsAvailable: 30 });
    const bookings55 = await Promise.all([
      createBooking(app, standardUser.token, event55.id, 3),
      createBooking(app, standardUser.token, event55.id, 3),
      createBooking(app, otherUser.token, event55.id, 3),
    ]);
    const cancelCalls55 = bookings55.map((bk, idx) =>
      request(app)
        .post(`/api/bookings/${bk.id}/cancel`)
        .set('Authorization', `Bearer ${idx < 2 ? standardUser.token : otherUser.token}`),
    );
    const addCalls55 = Array.from({ length: 2 }, () =>
      request(app)
        .post(`/api/events/${event55.id}/add-seats`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ seats: 5 }),
    );
    const res55 = await Promise.all([...cancelCalls55, ...addCalls55]);
    for (const r of res55) {
      expect(r.status).toBe(200);
    }
    expect((await prisma.event.findUnique({ where: { id: event55.id } }))?.seatsAvailable).toBe(40);
    await assertSeatConservation(event55.id, 30, 10);

    // 56: concurrent cancel(4) + PUT changing venue
    const event56 = await createTestEvent(app, adminUser.token, {
      venue: 'Before Hall',
      seatsAvailable: 20,
    });
    const booking56 = await createBooking(app, standardUser.token, event56.id, 4);
    const [c56, p56] = await Promise.all([
      request(app)
        .post(`/api/bookings/${booking56.id}/cancel`)
        .set('Authorization', `Bearer ${standardUser.token}`),
      request(app)
        .put(`/api/events/${event56.id}`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ venue: 'After Concurrent Hall' }),
    ]);
    expect(c56.status).toBe(200);
    expect(p56.status).toBe(200);
    const db56 = await prisma.event.findUnique({ where: { id: event56.id } });
    expect(db56?.seatsAvailable).toBe(20);
    expect(db56?.venue).toBe('After Concurrent Hall');
    await assertSeatConservation(event56.id, 20);
  });

  it('57, 60: concurrent cancels across exact event start moment using injected Clock never succeed after start', async () => {
    const app = buildApp();
    const startTime = new Date('2026-12-12T10:30:00.000Z');
    currentNow = new Date('2026-12-12T10:29:59.999Z');
    const freshAdminToken = tokenService.sign({ sub: adminUser.id, role: 'ADMIN' });
    const freshUserToken = tokenService.sign({ sub: standardUser.id, role: 'USER' });

    const event = await createTestEvent(app, freshAdminToken, {
      startsAt: startTime.toISOString(),
      seatsAvailable: 20,
    });
    const bookings = await Promise.all(
      Array.from({ length: 10 }, () => createBooking(app, freshUserToken, event.id, 1)),
    );

    const cancelCalls = bookings.map((bk, idx) => {
      if (idx === 4) {
        currentNow = startTime;
      }
      return request(app)
        .post(`/api/bookings/${bk.id}/cancel`)
        .set('Authorization', `Bearer ${freshUserToken}`);
    });

    const results = await Promise.all(cancelCalls);
    const successes = results.filter((r) => r.status === 200);
    const startedRejects = results.filter((r) => r.status === 409);

    expect(successes.length + startedRejects.length).toBe(10);
    expect(startedRejects.length).toBeGreaterThanOrEqual(6);
    for (const r of startedRejects) {
      expect((r.body as ErrorBody).code).toBe('EVENT_ALREADY_STARTED');
    }

    const cancelledRows = await prisma.booking.findMany({
      where: { eventId: event.id, status: 'CANCELLED' },
    });
    for (const row of cancelledRows) {
      expect(row.cancelledAt).not.toBeNull();
      if (row.cancelledAt) {
        expect(row.cancelledAt.getTime()).toBeLessThan(startTime.getTime());
      }
    }
    await assertSeatConservation(event.id, 20);
  });

  it('58, 60: 20 bookings cancelled simultaneously by their owners all succeed once and restore exact total tickets', async () => {
    const app = buildApp();
    const owners = await Promise.all(
      Array.from({ length: 20 }, (_, i) => createTestUser('USER', `owner-${i}`)),
    );
    const event = await createTestEvent(app, adminUser.token, { seatsAvailable: 100 });

    const bookings = await Promise.all(
      owners.map((u, idx) => createBooking(app, u.token, event.id, (idx % 4) + 1)),
    );
    const totalBookedTickets = bookings.reduce((sum, b) => sum + b.tickets, 0);

    const cancelResults = await Promise.all(
      bookings.map((b, idx) => {
        const owner = owners[idx];
        if (!owner) {
          throw new Error('Expected owner for booking');
        }
        return request(app)
          .post(`/api/bookings/${b.id}/cancel`)
          .set('Authorization', `Bearer ${owner.token}`);
      }),
    );

    expect(cancelResults.filter((r) => r.status === 200)).toHaveLength(20);
    expect(await prisma.booking.count({ where: { eventId: event.id, status: 'CANCELLED' } })).toBe(
      20,
    );
    expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(100);
    expect(totalBookedTickets).toBeGreaterThan(20);
    await assertSeatConservation(event.id, 100);
  }, 30000);

  it('59, 60: repeats tests 51-53 across 5 rounds with exact conservation invariants', async () => {
    const app = buildApp();

    for (let round = 0; round < 5; round += 1) {
      // Test 51 loop
      const e51 = await createTestEvent(app, adminUser.token, {
        code: `LP51-${round}`,
        seatsAvailable: 12,
      });
      const b51 = await createBooking(app, standardUser.token, e51.id, 4);
      const r51 = await Promise.all(
        Array.from({ length: 10 }, () =>
          request(app)
            .post(`/api/bookings/${b51.id}/cancel`)
            .set('Authorization', `Bearer ${standardUser.token}`),
        ),
      );
      expect(r51.filter((r) => r.status === 200)).toHaveLength(1);
      expect(r51.filter((r) => r.status === 409)).toHaveLength(9);
      await assertSeatConservation(e51.id, 12);

      // Test 52 & 53 loop (2 different tokens, 3 tickets)
      const e52 = await createTestEvent(app, adminUser.token, {
        code: `LP52-${round}`,
        seatsAvailable: 10,
      });
      const b52 = await createBooking(app, standardUser.token, e52.id, 3);
      const t1 = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      const t2 = tokenService.sign({ sub: standardUser.id, role: 'USER' });
      const [c1, c2] = await Promise.all([
        request(app).post(`/api/bookings/${b52.id}/cancel`).set('Authorization', `Bearer ${t1}`),
        request(app).post(`/api/bookings/${b52.id}/cancel`).set('Authorization', `Bearer ${t2}`),
      ]);
      expect([c1.status, c2.status].sort()).toEqual([200, 409]);
      expect((await prisma.event.findUnique({ where: { id: e52.id } }))?.seatsAvailable).toBe(10);
      await assertSeatConservation(e52.id, 10);
    }
  }, 30000);
});
