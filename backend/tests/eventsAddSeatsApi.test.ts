import type { Server } from 'node:http';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { hashAuthToken } from '../src/auth/tokenRevocationStore';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { EventQueryService } from '../src/events/eventQueryService';
import { MAX_ADD_SEATS_PER_REQUEST, MAX_TOTAL_SEATS } from '../src/events/eventSchemas';
import { EventsService } from '../src/events/eventsService';
import type { EventRepository } from '../src/repositories/eventRepository';
import { PrismaEventRepository } from '../src/repositories/prismaEventRepository';
import { PrismaTokenRevocationStore } from '../src/repositories/prismaTokenRevocationStore';
import { bootstrapServer } from '../src/server';
import type { Clock } from '../src/utils/clock';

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

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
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

const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000099';
const EXPECTED_EVENT_KEYS = [
  'category',
  'code',
  'createdAt',
  'id',
  'name',
  'priceInPaise',
  'seatsAvailable',
  'startsAt',
  'updatedAt',
  'venue',
];

const validCreatePayload = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  code: 'SEATS-2027',
  name: 'Seat Expansion Show',
  venue: 'NSCI Dome, Mumbai',
  category: 'concert',
  startsAt: '2027-06-15T18:00:00.000Z',
  priceInPaise: 250000,
  seatsAvailable: 100,
  ...overrides,
});

describe('M6 Add Seats HTTP & PostgreSQL Integration', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const eventRepository = new PrismaEventRepository(prisma);
  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);
  const jwtSecret = 'm6-add-seats-integration-jwt-secret';

  let currentNow = new Date('2026-12-12T10:00:00.000Z');
  const clock: Clock = {
    now: () => currentNow,
  };

  const tokenService = new JwtTokenService({
    secret: jwtSecret,
    expiresIn: '1h',
    clock,
  });

  const buildApp = (repo: EventRepository = eventRepository) => {
    const eventsService = new EventsService({
      eventRepository: repo,
      clock,
    });
    const eventQueryService = new EventQueryService({
      eventRepository: repo,
      clock,
    });

    return createApp({
      db: createDatabaseClient(prisma),
      clock,
      tokenVerifier: tokenService,
      tokenRevocationStore,
      eventsService,
      eventQueryService,
    });
  };

  let adminToken: string;
  let userToken: string;

  const createEvent = async (
    app: ReturnType<typeof buildApp>,
    overrides: Record<string, unknown> = {},
  ): Promise<EventJson> => {
    const res = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validCreatePayload(overrides));
    expect(res.status).toBe(201);
    return (res.body as EventSuccessBody).event;
  };

  beforeEach(async () => {
    currentNow = new Date('2026-12-12T10:00:00.000Z');
    await prisma.event.deleteMany();
    await prisma.revokedToken.deleteMany();

    adminToken = tokenService.sign({
      sub: '550e8400-e29b-41d4-a716-446655440001',
      role: 'ADMIN',
    });
    userToken = tokenService.sign({
      sub: '550e8400-e29b-41d4-a716-446655440002',
      role: 'USER',
    });
  });

  afterAll(async () => {
    await prisma.event.deleteMany();
    await prisma.revokedToken.deleteMany();
    await prisma.$disconnect();
  });

  describe('Group A — Success', () => {
    it('1 & 2 & 6 & 57: ADMIN adds 50 seats, gets 200 with exact contract, DB increases by 50, and other fields stay unchanged', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 50 });

      expect(res.status).toBe(200);
      const body = res.body as EventSuccessBody;
      expect(Object.keys(body).sort()).toEqual(['event']);
      expect(Object.keys(body.event).sort()).toEqual(EXPECTED_EVENT_KEYS);
      expect(body.event.seatsAvailable).toBe(150);
      expect(body.event.id).toBe(created.id);
      expect(body.event.code).toBe(created.code);
      expect(body.event.name).toBe(created.name);
      expect(body.event.venue).toBe(created.venue);
      expect(body.event.category).toBe(created.category);
      expect(body.event.startsAt).toBe(created.startsAt);
      expect(body.event.priceInPaise).toBe(created.priceInPaise);
      expect(body.event.createdAt).toBe(created.createdAt);

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(150);
    });

    it('3: adding to a sold-out event (0 seats) works and makes it bookable', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 10 });
      await eventRepository.decrementSeats(created.id, 10);

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 25 });

      expect(res.status).toBe(200);
      expect((res.body as EventSuccessBody).event.seatsAvailable).toBe(25);
      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(25);
    });

    it('4 & 5: adding the minimum (1) and per-request maximum works', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });

      const minRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 1 });
      expect(minRes.status).toBe(200);
      expect((minRes.body as EventSuccessBody).event.seatsAvailable).toBe(101);

      const maxRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: MAX_ADD_SEATS_PER_REQUEST });
      expect(maxRes.status).toBe(200);
      expect((maxRes.body as EventSuccessBody).event.seatsAvailable).toBe(
        101 + MAX_ADD_SEATS_PER_REQUEST,
      );
    });

    it('7: updatedAt changes while createdAt remains unchanged', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 50 });

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 25);
      });

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 10 });

      expect(res.status).toBe(200);
      const updated = (res.body as EventSuccessBody).event;
      expect(updated.createdAt).toBe(created.createdAt);
      expect(new Date(updated.updatedAt).getTime()).toBeGreaterThan(
        new Date(created.updatedAt).getTime(),
      );
    });

    it('8: adding seats to one event never changes another event', async () => {
      const app = buildApp();
      const eventA = await createEvent(app, { code: 'EVT-A', seatsAvailable: 100 });
      const eventB = await createEvent(app, { code: 'EVT-B', seatsAvailable: 200 });
      const beforeB = await prisma.event.findUnique({ where: { id: eventB.id } });

      const res = await request(app)
        .post(`/api/events/${eventA.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 50 });
      expect(res.status).toBe(200);

      const afterB = await prisma.event.findUnique({ where: { id: eventB.id } });
      expect(afterB).toEqual(beforeB);
    });

    it('9: response shows the committed database value, not a value computed from the request', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });
      await eventRepository.decrementSeats(created.id, 7);

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 10 });

      expect(res.status).toBe(200);
      expect((res.body as EventSuccessBody).event.seatsAvailable).toBe(103);
    });

    it('10: two sequential calls (10, then 20) add 30 in total', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 40 });

      const first = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 10 });
      expect(first.status).toBe(200);
      expect((first.body as EventSuccessBody).event.seatsAvailable).toBe(50);

      const second = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 20 });
      expect(second.status).toBe(200);
      expect((second.body as EventSuccessBody).event.seatsAvailable).toBe(70);

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(70);
    });
  });

  describe('Group B — Validation (each returns 400 and leaves seat count unchanged)', () => {
    it('11-18: rejects missing, zero, negative, decimal, string, null/bool/array/object, over-max, 1e21, and Infinity-like payloads', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });

      const invalidObjects: unknown[] = [
        {},
        { seats: 0 },
        { seats: -1 },
        { seats: -50 },
        { seats: 1.5 },
        { seats: '50' },
        { seats: ' 50 ' },
        { seats: null },
        { seats: true },
        { seats: false },
        { seats: [50] },
        { seats: { count: 50 } },
        { seats: MAX_ADD_SEATS_PER_REQUEST + 1 },
        { seats: 1e21 },
        { seats: Number.MAX_SAFE_INTEGER },
      ];

      for (const payload of invalidObjects) {
        const res = await request(app)
          .post(`/api/events/${created.id}/add-seats`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(payload as object);
        expect(res.status).toBe(400);
        const body = res.body as ErrorBody;
        expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(body.code).toBe('VALIDATION_ERROR');
      }

      const overflowRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send('{"seats":1e309}');
      expect(overflowRes.status).toBe(400);
      expect((overflowRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      for (const rawInvalidJson of ['{"seats":Infinity}', '{"seats":NaN}']) {
        const res = await request(app)
          .post(`/api/events/${created.id}/add-seats`)
          .set('Authorization', `Bearer ${adminToken}`)
          .set('Content-Type', 'application/json')
          .send(rawInvalidJson);
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('INVALID_JSON');
      }

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(100);
    });

    it('19: rejects empty body, malformed JSON, and array body with 400', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });

      const emptyNoBody = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(emptyNoBody.status).toBe(400);
      expect((emptyNoBody.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const emptyObj = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(emptyObj.status).toBe(400);
      expect((emptyObj.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const arrayBody = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send([50]);
      expect(arrayBody.status).toBe(400);
      expect((arrayBody.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const malformedJson = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send('{bad json');
      expect(malformedJson.status).toBe(400);
      expect((malformedJson.body as ErrorBody).code).toBe('INVALID_JSON');

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(100);
    });

    it('20 & 56: rejects unknown fields (eventId, id, seatsAvailable) and prevents targeting another event via body', async () => {
      const app = buildApp();
      const eventA = await createEvent(app, { code: 'TARGET-A', seatsAvailable: 100 });
      const eventB = await createEvent(app, { code: 'TARGET-B', seatsAvailable: 200 });

      for (const payload of [
        { seats: 10, eventId: eventB.id },
        { seats: 10, id: eventB.id },
        { seats: 10, seatsAvailable: 999 },
        { seats: 10, extraField: 'unexpected' },
      ]) {
        const res = await request(app)
          .post(`/api/events/${eventA.id}/add-seats`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(payload);
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }

      const dbA = await prisma.event.findUnique({ where: { id: eventA.id } });
      const dbB = await prisma.event.findUnique({ where: { id: eventB.id } });
      expect(dbA?.seatsAvailable).toBe(100);
      expect(dbB?.seatsAvailable).toBe(200);
    });

    it('21: 400 response lists failing field and does not echo raw input back', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });
      const sentinel = 'RAW_SECRET_INPUT_999';

      const badSeatsRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: sentinel });
      const badSeatsBody = badSeatsRes.body as ErrorBody;
      expect(badSeatsRes.status).toBe(400);
      expect(badSeatsBody.message).toContain('seats');
      expect(badSeatsBody.message).not.toContain(sentinel);

      const unknownFieldRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 10, unknownKey: sentinel });
      const unknownFieldBody = unknownFieldRes.body as ErrorBody;
      expect(unknownFieldRes.status).toBe(400);
      expect(unknownFieldBody.message).toContain('unknownKey');
      expect(unknownFieldBody.message).not.toContain(sentinel);
    });
  });

  describe('Group C — Event lookup', () => {
    it('22 & 25: unknown event ID returns 404 in unified error shape and creates nothing', async () => {
      const app = buildApp();
      const res = await request(app)
        .post(`/api/events/${UNKNOWN_UUID}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 50 });

      expect(res.status).toBe(404);
      const body = res.body as ErrorBody;
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Event not found',
      });
      expect(await prisma.event.count()).toBe(0);
    });

    it('23: malformed ID follows M4 rule (400 VALIDATION_ERROR without echoing raw ID)', async () => {
      const app = buildApp();
      const res = await request(app)
        .post('/api/events/BAD_RAW_UUID_XYZ/add-seats')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 50 });

      expect(res.status).toBe(400);
      const body = res.body as ErrorBody;
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).toContain('id');
      expect(body.message).not.toContain('BAD_RAW_UUID_XYZ');
    });

    it('24: event deleted earlier returns 404', async () => {
      const app = buildApp();
      const created = await createEvent(app);

      const delRes = await request(app)
        .delete(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delRes.status).toBe(204);

      const addRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 50 });
      expect(addRes.status).toBe(404);
      expect(addRes.body).toEqual({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Event not found',
      });
    });
  });

  describe('Group D — Capacity cap and started-event rules', () => {
    it('26: adding seats up to exactly MAX_TOTAL_SEATS succeeds', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: MAX_TOTAL_SEATS - 50 });

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 50 });

      expect(res.status).toBe(200);
      expect((res.body as EventSuccessBody).event.seatsAvailable).toBe(MAX_TOTAL_SEATS);
      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(MAX_TOTAL_SEATS);
    });

    it('27 & 30: adding 1 seat beyond MAX_TOTAL_SEATS fails with 409 SEAT_LIMIT_EXCEEDED, leaves DB unchanged, and reveals no internal numbers', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: MAX_TOTAL_SEATS });
      const beforeRow = await prisma.event.findUnique({ where: { id: created.id } });

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 1 });

      expect(res.status).toBe(409);
      const body = res.body as ErrorBody;
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 409,
        code: 'SEAT_LIMIT_EXCEEDED',
        message: 'Adding seats would exceed the maximum seat capacity',
      });
      expect(res.text).not.toContain(String(MAX_TOTAL_SEATS));
      expect(res.text).not.toContain('events_seats_available_range_check');
      expect(res.text).not.toContain('23514');

      const afterRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(afterRow).toEqual(beforeRow);
    });

    it('28 & 30: valid request that passes the cap together with existing seats fails without revealing numbers', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: MAX_TOTAL_SEATS - 4000 });

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 5000 });

      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).code).toBe('SEAT_LIMIT_EXCEEDED');
      expect(res.text).not.toContain('96000');
      expect(res.text).not.toContain('4000');
      expect(res.text).not.toContain('5000');

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(MAX_TOTAL_SEATS - 4000);
    });

    it('29: repository performs no read before update during add-seats execution (success and cap failure)', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: MAX_TOTAL_SEATS - 10 });

      const findUniqueSpy = jest.spyOn(prisma.event, 'findUnique');
      const findFirstSpy = jest.spyOn(prisma.event, 'findFirst');
      const findManySpy = jest.spyOn(prisma.event, 'findMany');
      const updateSpy = jest.spyOn(prisma.event, 'update');

      try {
        const okRes = await request(app)
          .post(`/api/events/${created.id}/add-seats`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ seats: 10 });
        expect(okRes.status).toBe(200);
        expect(findUniqueSpy).not.toHaveBeenCalled();
        expect(findFirstSpy).not.toHaveBeenCalled();
        expect(findManySpy).not.toHaveBeenCalled();
        expect(updateSpy).toHaveBeenCalledTimes(1);

        const capRes = await request(app)
          .post(`/api/events/${created.id}/add-seats`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ seats: 1 });
        expect(capRes.status).toBe(409);
        expect(findUniqueSpy).not.toHaveBeenCalled();
        expect(findFirstSpy).not.toHaveBeenCalled();
        expect(findManySpy).not.toHaveBeenCalled();
        expect(updateSpy).toHaveBeenCalledTimes(2);
      } finally {
        findUniqueSpy.mockRestore();
        findFirstSpy.mockRestore();
        findManySpy.mockRestore();
        updateSpy.mockRestore();
      }
    });

    it('30b: adding seats to an event that has started (startsAt === now) or finished (startsAt < now) returns 409 EVENT_ALREADY_STARTED', async () => {
      const app = buildApp();
      const created = await createEvent(app, {
        startsAt: '2027-06-15T18:00:00.000Z',
        seatsAvailable: 50,
      });

      currentNow = new Date('2027-06-15T18:00:00.000Z');
      const atStartToken = tokenService.sign({
        sub: '550e8400-e29b-41d4-a716-446655440001',
        role: 'ADMIN',
      });
      const atStartRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${atStartToken}`)
        .send({ seats: 10 });
      expect(atStartRes.status).toBe(409);
      expect(atStartRes.body).toEqual({
        statusCode: 409,
        code: 'EVENT_ALREADY_STARTED',
        message: 'Cannot add seats to an event that has already started',
      });

      currentNow = new Date('2027-06-15T19:00:00.000Z');
      const afterStartToken = tokenService.sign({
        sub: '550e8400-e29b-41d4-a716-446655440001',
        role: 'ADMIN',
      });
      const afterStartRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${afterStartToken}`)
        .send({ seats: 10 });
      expect(afterStartRes.status).toBe(409);
      expect((afterStartRes.body as ErrorBody).code).toBe('EVENT_ALREADY_STARTED');

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(50);
    });
  });

  describe('Group F — Authentication and authorization', () => {
    it('37: no token returns 401 UNAUTHORIZED', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 50 });

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .send({ seats: 25 });

      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    });

    it('38: invalid, expired, or revoked token returns 401 UNAUTHORIZED', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 50 });

      const badSigToken = new JwtTokenService({
        secret: 'wrong-secret',
        expiresIn: '1h',
        clock,
      }).sign({ sub: '550e8400-e29b-41d4-a716-446655440001', role: 'ADMIN' });

      for (const token of ['not-a-jwt', badSigToken]) {
        const res = await request(app)
          .post(`/api/events/${created.id}/add-seats`)
          .set('Authorization', `Bearer ${token}`)
          .send({ seats: 10 });
        expect(res.status).toBe(401);
        expect((res.body as ErrorBody).code).toBe('UNAUTHORIZED');
      }

      const revocableToken = tokenService.sign({
        sub: '550e8400-e29b-41d4-a716-446655440001',
        role: 'ADMIN',
      });
      await tokenRevocationStore.revoke(
        hashAuthToken(revocableToken),
        new Date(currentNow.getTime() + 3600_000),
      );
      const revokedRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${revocableToken}`)
        .send({ seats: 10 });
      expect(revokedRes.status).toBe(401);
      expect((revokedRes.body as ErrorBody).code).toBe('UNAUTHORIZED');

      currentNow = new Date('2026-12-12T11:00:01.000Z');
      const expiredRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 10 });
      expect(expiredRes.status).toBe(401);
      expect((expiredRes.body as ErrorBody).code).toBe('UNAUTHORIZED');
    });

    it('39 & 43: USER token returns 403 FORBIDDEN (without naming required role) following M3 middleware order', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 50 });
      const verifySpy = jest.spyOn(tokenService, 'verify');
      const addSeatsSpy = jest.spyOn(eventRepository, 'addSeats');

      try {
        const res = await request(app)
          .post(`/api/events/${created.id}/add-seats`)
          .set('Authorization', `Bearer ${userToken}`)
          .send({ seats: 10 });

        expect(res.status).toBe(403);
        const body = res.body as ErrorBody;
        expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(body).toEqual({
          statusCode: 403,
          code: 'FORBIDDEN',
          message: 'Forbidden',
        });
        expect(body.message).not.toMatch(/admin|user/i);
        expect(verifySpy).toHaveBeenCalledTimes(1);
        expect(addSeatsSpy).not.toHaveBeenCalled();
      } finally {
        verifySpy.mockRestore();
        addSeatsSpy.mockRestore();
      }
    });

    it('40: USER sending an invalid body or malformed ID gets 403, not 400', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 50 });

      const badBodyRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ seats: -5, extraField: true });
      expect(badBodyRes.status).toBe(403);
      expect((badBodyRes.body as ErrorBody).code).toBe('FORBIDDEN');

      const badIdRes = await request(app)
        .post('/api/events/not-a-uuid/add-seats')
        .set('Authorization', `Bearer ${userToken}`)
        .send({ seats: -5 });
      expect(badIdRes.status).toBe(403);
      expect((badIdRes.body as ErrorBody).code).toBe('FORBIDDEN');
    });

    it('41: USER or anonymous caller on unknown event ID gets 403 or 401, never 404', async () => {
      const app = buildApp();

      const anonRes = await request(app)
        .post(`/api/events/${UNKNOWN_UUID}/add-seats`)
        .send({ seats: 10 });
      expect(anonRes.status).toBe(401);

      const userRes = await request(app)
        .post(`/api/events/${UNKNOWN_UUID}/add-seats`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ seats: 10 });
      expect(userRes.status).toBe(403);
    });

    it('42: USER and anonymous attempts leave database seat count and updatedAt completely unchanged', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 50 });
      const beforeRow = await prisma.event.findUnique({ where: { id: created.id } });

      await request(app).post(`/api/events/${created.id}/add-seats`).send({ seats: 25 });
      await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ seats: 25 });

      const afterRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(afterRow).toEqual(beforeRow);
    });
  });

  describe('Group H (partial) & Group I — Contract, M4 rule, and safety', () => {
    it('53: PUT /api/events/:id still rejects seatsAvailable so add-seats is the only way to add seats', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 50 });

      const putRes = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ venue: 'Updated Venue', seatsAvailable: 200 });
      expect(putRes.status).toBe(400);
      expect((putRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      expect((putRes.body as ErrorBody).message).toContain('seatsAvailable');

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(50);
    });

    it('55: database failure returns generic 500 shape with no SQL, table, or stack details', async () => {
      const failingRepo: EventRepository = {
        create: async () => {
          throw new Error('not used');
        },
        findById: async () => null,
        find: async () => ({ events: [], truncated: false }),
        update: async () => null,
        delete: async () => false,
        addSeats: async () => {
          throw new Error('UPDATE "events" SET seats_available = 1 WHERE password=secret_leak');
        },
      };
      const app = buildApp(failingRepo);

      const res = await request(app)
        .post(`/api/events/${UNKNOWN_UUID}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 50 });

      expect(res.status).toBe(500);
      const body = res.body as ErrorBody;
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(res.text).not.toContain('events');
      expect(res.text).not.toContain('UPDATE');
      expect(res.text).not.toContain('secret_leak');
      expect(res.text).not.toContain('stack');
    });

    it('58: very large request bodies (>100kb) are rejected before parsing with 413 PAYLOAD_TOO_LARGE', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 50 });
      const oversizedPayload = `{"seats":50,"padding":"${'x'.repeat(110 * 1024)}"}`;

      const res = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send(oversizedPayload);

      expect(res.status).toBe(413);
      const body = res.body as ErrorBody;
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload too large',
      });
    });
  });

  describe('Group E — Concurrency (PostgreSQL atomic increment)', () => {
    it('31: 10 simultaneous requests of +5 each add exactly +50', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          request(app)
            .post(`/api/events/${created.id}/add-seats`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ seats: 5 }),
        ),
      );

      for (const res of responses) {
        expect(res.status).toBe(200);
      }

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(150);
    });

    it('32: 50 simultaneous requests of +1 each add exactly +50', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });

      const responses = await Promise.all(
        Array.from({ length: 50 }, () =>
          request(app)
            .post(`/api/events/${created.id}/add-seats`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ seats: 1 }),
        ),
      );

      for (const res of responses) {
        expect(res.status).toBe(200);
      }

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(150);
    });

    it('33: concurrent add-seats and repository seat decreases end at original + addition - decrease', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100 });

      const addPromises = Array.from({ length: 10 }, () =>
        request(app)
          .post(`/api/events/${created.id}/add-seats`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ seats: 5 }),
      );
      const decrementPromises = Array.from({ length: 10 }, () =>
        eventRepository.decrementSeats(created.id, 2),
      );

      const [addResults] = await Promise.all([
        Promise.all(addPromises),
        Promise.all(decrementPromises),
      ]);

      for (const res of addResults) {
        expect(res.status).toBe(200);
      }

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(130);
    });

    it('34: concurrent add-seats near the cap never exceeds MAX_TOTAL_SEATS and successes match remaining room', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: MAX_TOTAL_SEATS - 30 });

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          request(app)
            .post(`/api/events/${created.id}/add-seats`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ seats: 5 }),
        ),
      );

      const statuses = responses.map((res) => res.status);
      expect(statuses.filter((s) => s === 200)).toHaveLength(6);
      expect(statuses.filter((s) => s === 409)).toHaveLength(4);
      for (const res of responses.filter((r) => r.status === 409)) {
        expect((res.body as ErrorBody).code).toBe('SEAT_LIMIT_EXCEEDED');
      }

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(MAX_TOTAL_SEATS);
    });

    it('35: concurrent add-seats and PUT (venue change) preserve both updates', async () => {
      const app = buildApp();
      const created = await createEvent(app, { seatsAvailable: 100, venue: 'Initial Dome' });

      const [addRes, putRes] = await Promise.all([
        request(app)
          .post(`/api/events/${created.id}/add-seats`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ seats: 25 }),
        request(app)
          .put(`/api/events/${created.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ venue: 'Concurrent Dome' }),
      ]);

      expect(addRes.status).toBe(200);
      expect(putRes.status).toBe(200);

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(125);
      expect(dbRow?.venue).toBe('Concurrent Dome');
    });

    it('36: repeats tests 31 and 32 several times in a loop with zero lost updates', async () => {
      const app = buildApp();
      const eventA = await createEvent(app, { code: 'LOOP-A', seatsAvailable: 10 });
      const eventB = await createEvent(app, { code: 'LOOP-B', seatsAvailable: 10 });

      const iterations = 5;
      for (let round = 1; round <= iterations; round += 1) {
        const resTenByFive = await Promise.all(
          Array.from({ length: 10 }, () =>
            request(app)
              .post(`/api/events/${eventA.id}/add-seats`)
              .set('Authorization', `Bearer ${adminToken}`)
              .send({ seats: 5 }),
          ),
        );
        for (const res of resTenByFive) {
          expect(res.status).toBe(200);
        }
        const rowA = await prisma.event.findUnique({ where: { id: eventA.id } });
        expect(rowA?.seatsAvailable).toBe(10 + round * 50);

        const resFiftyByOne = await Promise.all(
          Array.from({ length: 50 }, () =>
            request(app)
              .post(`/api/events/${eventB.id}/add-seats`)
              .set('Authorization', `Bearer ${adminToken}`)
              .send({ seats: 1 }),
          ),
        );
        for (const res of resFiftyByOne) {
          expect(res.status).toBe(200);
        }
        const rowB = await prisma.event.findUnique({ where: { id: eventB.id } });
        expect(rowB?.seatsAvailable).toBe(10 + round * 50);
      }
    }, 30000);
  });

  describe('Group H — Interaction with earlier modules (M5 listing & search + bootstrap)', () => {
    it('51: newly added seats show up in GET /api/events and GET /api/events/search', async () => {
      const app = buildApp();
      const created = await createEvent(app, {
        name: 'Rock Arena Live',
        seatsAvailable: 10,
      });

      const addRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 40 });
      expect(addRes.status).toBe(200);

      const listRes = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      expect(listRes.status).toBe(200);
      const listItem = (listRes.body as EventListBody).events.find((e) => e.id === created.id);
      expect(listItem?.seatsAvailable).toBe(50);

      const searchRes = await request(app)
        .get('/api/events/search?name=Rock')
        .set('Authorization', `Bearer ${userToken}`);
      expect(searchRes.status).toBe(200);
      const searchItem = (searchRes.body as EventListBody).events.find((e) => e.id === created.id);
      expect(searchItem?.seatsAvailable).toBe(50);
    });

    it('52: sold-out event returns to the list and search as bookable after adding seats', async () => {
      const app = buildApp();
      const created = await createEvent(app, {
        name: 'Sold Out Revival',
        seatsAvailable: 5,
      });
      await eventRepository.decrementSeats(created.id, 5);

      const beforeListRes = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      expect(beforeListRes.status).toBe(200);
      expect(
        (beforeListRes.body as EventListBody).events.find((e) => e.id === created.id)
          ?.seatsAvailable,
      ).toBe(0);

      const addRes = await request(app)
        .post(`/api/events/${created.id}/add-seats`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seats: 20 });
      expect(addRes.status).toBe(200);

      const afterListRes = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      expect(afterListRes.status).toBe(200);
      expect(
        (afterListRes.body as EventListBody).events.find((e) => e.id === created.id)
          ?.seatsAvailable,
      ).toBe(20);

      const searchRes = await request(app)
        .get('/api/events/search?name=Revival')
        .set('Authorization', `Bearer ${userToken}`);
      expect(searchRes.status).toBe(200);
      expect(
        (searchRes.body as EventListBody).events.find((e) => e.id === created.id)?.seatsAvailable,
      ).toBe(20);
    });

    it('bootstrapServer mounts POST /api/events/:id/add-seats with ADMIN protection', async () => {
      let capturedApp: Express | undefined;
      const fakeServer = {
        close: (cb?: (err?: Error) => void) => {
          if (cb) {
            cb();
          }
          return fakeServer;
        },
      } as unknown as Server;

      const { shutdown } = await bootstrapServer({
        rawEnv: {
          NODE_ENV: 'test',
          PORT: '3000',
          DATABASE_URL: databaseUrl,
          JWT_SECRET: 'bootstrap-add-seats-secret',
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

        const bootSigner = new JwtTokenService({
          secret: 'bootstrap-add-seats-secret',
          expiresIn: '1h',
        });
        const bootAdmin = bootSigner.sign({
          sub: '550e8400-e29b-41d4-a716-446655440001',
          role: 'ADMIN',
        });
        const bootUser = bootSigner.sign({
          sub: '550e8400-e29b-41d4-a716-446655440002',
          role: 'USER',
        });

        const createRes = await request(capturedApp)
          .post('/api/events')
          .set('Authorization', `Bearer ${bootAdmin}`)
          .send(
            validCreatePayload({
              code: 'BOOT-ADD-2030',
              startsAt: '2030-06-15T18:00:00.000Z',
              seatsAvailable: 25,
            }),
          );
        expect(createRes.status).toBe(201);
        const createdId = (createRes.body as EventSuccessBody).event.id;

        const userRes = await request(capturedApp)
          .post(`/api/events/${createdId}/add-seats`)
          .set('Authorization', `Bearer ${bootUser}`)
          .send({ seats: 10 });
        expect(userRes.status).toBe(403);

        const adminRes = await request(capturedApp)
          .post(`/api/events/${createdId}/add-seats`)
          .set('Authorization', `Bearer ${bootAdmin}`)
          .send({ seats: 15 });
        expect(adminRes.status).toBe(200);
        expect((adminRes.body as EventSuccessBody).event.seatsAvailable).toBe(40);
      } finally {
        await shutdown();
      }
    });
  });
});
