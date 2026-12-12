import type { Server } from 'node:http';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { hashAuthToken } from '../src/auth/tokenRevocationStore';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import {
  EVENT_CATEGORIES,
  MAX_EVENT_CODE_LENGTH,
  MAX_EVENT_NAME_LENGTH,
  MAX_EVENT_VENUE_LENGTH,
  MAX_PRICE_IN_PAISE,
  MAX_SEATS_AVAILABLE,
} from '../src/events/eventSchemas';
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

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

const validPayload = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  code: 'SUMMER-2027',
  name: 'Summer Rock Concert',
  venue: 'NSCI Dome, Mumbai',
  category: 'concert',
  startsAt: '2027-06-15T18:00:00.000Z',
  priceInPaise: 250000,
  seatsAvailable: 100,
  ...overrides,
});

describe('M4 Events Management HTTP & PostgreSQL Integration', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const eventRepository = new PrismaEventRepository(prisma);
  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);
  const jwtSecret = 'm4-events-integration-jwt-secret';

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
    return createApp({
      db: createDatabaseClient(prisma),
      clock,
      tokenVerifier: tokenService,
      tokenRevocationStore,
      eventsService,
    });
  };

  let adminToken: string;
  let userToken: string;

  beforeEach(async () => {
    currentNow = new Date('2026-12-12T10:00:00.000Z');
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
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
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await prisma.revokedToken.deleteMany();
    await prisma.$disconnect();
  });

  describe('Group A — POST /api/events: success', () => {
    it('1 & 6: valid event as ADMIN returns 201 with the exact full event contract', async () => {
      const app = buildApp();
      const response = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload());
      const body = response.body as EventSuccessBody;

      expect(response.status).toBe(201);
      expect(Object.keys(body)).toEqual(['event']);
      expect(Object.keys(body.event).sort()).toEqual(EXPECTED_EVENT_KEYS);
      expect(body.event.id).toMatch(UUID_REGEX);
      expect(body.event.code).toBe('SUMMER-2027');
      expect(body.event.name).toBe('Summer Rock Concert');
      expect(body.event.venue).toBe('NSCI Dome, Mumbai');
      expect(body.event.category).toBe('concert');
      expect(body.event.startsAt).toBe('2027-06-15T18:00:00.000Z');
      expect(body.event.priceInPaise).toBe(250000);
      expect(body.event.seatsAvailable).toBe(100);
      expect(new Date(body.event.createdAt).toISOString()).toBe(body.event.createdAt);
      expect(new Date(body.event.updatedAt).toISOString()).toBe(body.event.updatedAt);

      const dbRow = await prisma.event.findUnique({ where: { id: body.event.id } });
      expect(dbRow).not.toBeNull();
      expect(dbRow?.code).toBe('SUMMER-2027');
    });

    it('2 & 3: code is stored upper-case and trimmed; name and venue are stored trimmed', async () => {
      const app = buildApp();
      const response = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(
          validPayload({
            code: '  rock-fest-2027  ',
            name: '  Rock Festival  ',
            venue: '  Main Arena  ',
          }),
        );
      const body = response.body as EventSuccessBody;

      expect(response.status).toBe(201);
      expect(body.event.code).toBe('ROCK-FEST-2027');
      expect(body.event.name).toBe('Rock Festival');
      expect(body.event.venue).toBe('Main Arena');

      const dbRow = await prisma.event.findUnique({ where: { id: body.event.id } });
      expect(dbRow?.code).toBe('ROCK-FEST-2027');
      expect(dbRow?.name).toBe('Rock Festival');
      expect(dbRow?.venue).toBe('Main Arena');
    });

    it('4: priceInPaise is returned as an integer paise value (including 0 and max), never a float', async () => {
      const app = buildApp();

      const freeRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'FREE-1', priceInPaise: 0 }));
      const freeBody = freeRes.body as EventSuccessBody;
      expect(freeRes.status).toBe(201);
      expect(freeBody.event.priceInPaise).toBe(0);
      expect(Number.isInteger(freeBody.event.priceInPaise)).toBe(true);

      const paidRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'PAID-1', priceInPaise: MAX_PRICE_IN_PAISE }));
      const paidBody = paidRes.body as EventSuccessBody;
      expect(paidRes.status).toBe(201);
      expect(paidBody.event.priceInPaise).toBe(MAX_PRICE_IN_PAISE);
      expect(Number.isInteger(paidBody.event.priceInPaise)).toBe(true);
    });

    it('5: startsAt with non-UTC offset is stored and returned as an ISO UTC string', async () => {
      const app = buildApp();
      const response = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ startsAt: '2027-06-15T23:30:00+05:30' }));
      const body = response.body as EventSuccessBody;

      expect(response.status).toBe(201);
      expect(body.event.startsAt).toBe('2027-06-15T18:00:00.000Z');
      expect(body.event.startsAt.endsWith('Z')).toBe(true);

      const dbRow = await prisma.event.findUnique({ where: { id: body.event.id } });
      expect(dbRow?.startsAt.toISOString()).toBe('2027-06-15T18:00:00.000Z');
    });

    it('accepts all four allowed categories', async () => {
      const app = buildApp();
      for (const category of EVENT_CATEGORIES) {
        const res = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ code: `CAT-${category.toUpperCase()}`, category }));
        expect(res.status).toBe(201);
      }
    });
  });

  describe('Group B — POST /api/events: validation (400 and creates nothing)', () => {
    const requiredFields = [
      'code',
      'name',
      'venue',
      'category',
      'startsAt',
      'priceInPaise',
      'seatsAvailable',
    ] as const;

    it.each(requiredFields)(
      '7: missing required field "%s" returns 400 and creates nothing',
      async (field) => {
        const app = buildApp();
        const payload = validPayload();
        delete payload[field];

        const res = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(payload);
        const body = res.body as ErrorBody;

        expect(res.status).toBe(400);
        expect(body.code).toBe('VALIDATION_ERROR');
        expect(body.message).toContain(field);
        expect(await prisma.event.count()).toBe(0);
      },
    );

    it('8: empty or whitespace-only name, venue, and code return 400 and create nothing', async () => {
      const app = buildApp();
      for (const blank of ['', '   ', '\t\n']) {
        for (const field of ['code', 'name', 'venue'] as const) {
          const res = await request(app)
            .post('/api/events')
            .set('Authorization', `Bearer ${adminToken}`)
            .send(validPayload({ [field]: blank }));
          expect(res.status).toBe(400);
          expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
        }
      }
      expect(await prisma.event.count()).toBe(0);
    });

    it('9: code with illegal characters or over max length returns 400 (max length boundary passes)', async () => {
      const app = buildApp();
      for (const badCode of [
        'EV 01',
        'EV_01',
        'EV@01',
        'EV/1',
        'ÉV-1',
        'A'.repeat(MAX_EVENT_CODE_LENGTH + 1),
      ]) {
        const res = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ code: badCode }));
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }
      expect(await prisma.event.count()).toBe(0);

      const boundaryRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'A'.repeat(MAX_EVENT_CODE_LENGTH) }));
      expect(boundaryRes.status).toBe(201);
    });

    it('10: name and venue over max length return 400 (max length boundaries pass)', async () => {
      const app = buildApp();

      const badName = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ name: 'N'.repeat(MAX_EVENT_NAME_LENGTH + 1) }));
      expect(badName.status).toBe(400);

      const badVenue = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ venue: 'V'.repeat(MAX_EVENT_VENUE_LENGTH + 1) }));
      expect(badVenue.status).toBe(400);

      expect(await prisma.event.count()).toBe(0);

      const okBoundary = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(
          validPayload({
            name: 'N'.repeat(MAX_EVENT_NAME_LENGTH),
            venue: 'V'.repeat(MAX_EVENT_VENUE_LENGTH),
          }),
        );
      expect(okBoundary.status).toBe(201);
    });

    it('11: category not in allowed list returns 400 and creates nothing', async () => {
      const app = buildApp();
      for (const badCategory of ['music', 'CONCERT', 'workshop', '']) {
        const res = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ category: badCategory }));
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }
      expect(await prisma.event.count()).toBe(0);
    });

    it('12: priceInPaise negative, decimal, string "100", null, boolean, and above max return 400', async () => {
      const app = buildApp();
      for (const badPrice of [-1, 99.5, '100', null, true, MAX_PRICE_IN_PAISE + 1]) {
        const res = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ priceInPaise: badPrice }));
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }
      expect(await prisma.event.count()).toBe(0);
    });

    it('13: seatsAvailable negative, zero, decimal, string "10", null, boolean, and above max return 400', async () => {
      const app = buildApp();
      for (const badSeats of [-1, 0, 10.5, '10', null, false, MAX_SEATS_AVAILABLE + 1]) {
        const res = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ seatsAvailable: badSeats }));
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }
      expect(await prisma.event.count()).toBe(0);

      const minOk = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'SEAT-MIN', seatsAvailable: 1 }));
      expect(minOk.status).toBe(201);

      const maxOk = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'SEAT-MAX', seatsAvailable: MAX_SEATS_AVAILABLE }));
      expect(maxOk.status).toBe(201);
    });

    it('14: startsAt not a date, invalid calendar, without timezone, or in the past returns 400', async () => {
      const app = buildApp();
      const pastIso = new Date(currentNow.getTime() - 1000).toISOString();

      for (const badStart of [
        'not-a-date',
        '2027-02-30T10:00:00Z',
        '2027-06-15',
        '2027-06-15T18:00:00',
        '2027-06-15T18:00:00+25:00',
        pastIso,
      ]) {
        const res = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ startsAt: badStart }));
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }
      expect(await prisma.event.count()).toBe(0);
    });

    it('15: startsAt exactly equal to now is rejected using injected Clock (1ms in future succeeds)', async () => {
      const app = buildApp();
      const exactNowRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ startsAt: currentNow.toISOString() }));

      expect(exactNowRes.status).toBe(400);
      expect((exactNowRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      expect((exactNowRes.body as ErrorBody).message).toContain('startsAt');
      expect(await prisma.event.count()).toBe(0);

      const oneMsLater = new Date(currentNow.getTime() + 1).toISOString();
      const validFutureRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ startsAt: oneMsLater }));
      expect(validFutureRes.status).toBe(201);
    });

    it('16: unknown fields including id, createdAt, updatedAt are rejected with 400', async () => {
      const app = buildApp();
      for (const extra of [
        { id: '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab' },
        { createdAt: '2026-12-12T10:00:00.000Z' },
        { updatedAt: '2026-12-12T10:00:00.000Z' },
        { extraField: 'unexpected' },
      ]) {
        const res = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload(extra));
        const body = res.body as ErrorBody;
        expect(res.status).toBe(400);
        expect(body.code).toBe('VALIDATION_ERROR');
        expect(body.message).toContain(Object.keys(extra)[0]);
      }
      expect(await prisma.event.count()).toBe(0);
    });

    it('17: wrong types (array or object) for any field return 400 and create nothing', async () => {
      const app = buildApp();
      for (const field of requiredFields) {
        for (const wrongVal of [[], {}]) {
          const res = await request(app)
            .post('/api/events')
            .set('Authorization', `Bearer ${adminToken}`)
            .send(validPayload({ [field]: wrongVal }));
          expect(res.status).toBe(400);
          expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
        }
      }
      expect(await prisma.event.count()).toBe(0);
    });

    it('18: empty body, root array, and malformed JSON return 400 and create nothing', async () => {
      const app = buildApp();

      const emptyObjRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(emptyObjRes.status).toBe(400);
      expect((emptyObjRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const noBodyRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(noBodyRes.status).toBe(400);
      expect((noBodyRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const arrayBodyRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(['unexpected']);
      expect(arrayBodyRes.status).toBe(400);
      expect((arrayBodyRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const malformedRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send('{bad-json');
      expect(malformedRes.status).toBe(400);
      expect((malformedRes.body as ErrorBody).code).toBe('INVALID_JSON');

      expect(await prisma.event.count()).toBe(0);
    });

    it('19: 400 response lists failing fields without echoing raw input back', async () => {
      const app = buildApp();
      const sentinels = [
        'RAW_CODE_SENTINEL',
        'RAW_CAT_SENTINEL',
        'RAW_DATE_SENTINEL',
        'RAW_PRICE_SENTINEL',
        'RAW_SEATS_SENTINEL',
      ];

      const res = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          code: 'BAD_' + sentinels[0],
          name: '   ',
          venue: 'Valid Venue',
          category: sentinels[1],
          startsAt: sentinels[2],
          priceInPaise: sentinels[3],
          seatsAvailable: sentinels[4],
        });
      const body = res.body as ErrorBody;

      expect(res.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      for (const expectedField of [
        'code',
        'name',
        'category',
        'startsAt',
        'priceInPaise',
        'seatsAvailable',
      ]) {
        expect(body.message).toContain(expectedField);
      }
      for (const s of sentinels) {
        expect(res.text).not.toContain(s);
      }
      expect(await prisma.event.count()).toBe(0);
    });
  });

  describe('Group C — POST /api/events: unique code', () => {
    it('20, 21, 22, 23, 25: duplicate code (same case, different case, surrounding spaces) returns 409 EVENT_CODE_EXISTS with no DB details or table mutation', async () => {
      const app = buildApp();
      const firstRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'UNIQUE-2027' }));
      expect(firstRes.status).toBe(201);
      const originalRow = await prisma.event.findUnique({ where: { code: 'UNIQUE-2027' } });

      for (const dupCode of ['UNIQUE-2027', 'unique-2027', 'Unique-2027', '  unique-2027  ']) {
        const dupRes = await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ code: dupCode, name: 'Different Event' }));
        const body = dupRes.body as ErrorBody;

        expect(dupRes.status).toBe(409);
        expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(body.statusCode).toBe(409);
        expect(body.code).toBe('EVENT_CODE_EXISTS');
        expect(dupRes.text).not.toContain('Prisma');
        expect(dupRes.text).not.toContain('P2002');
        expect(dupRes.text).not.toContain('events_code_key');
      }

      expect(await prisma.event.count()).toBe(1);
      expect(await prisma.event.findUnique({ where: { code: 'UNIQUE-2027' } })).toEqual(
        originalRow,
      );
    });

    it('24: two simultaneous POSTs with one code produce one 201 and one 409 and one DB row', async () => {
      const app = buildApp();
      const [r1, r2] = await Promise.all([
        request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ code: 'RACE-2027' })),
        request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(validPayload({ code: '  race-2027  ' })),
      ]);

      expect([r1.status, r2.status].sort()).toEqual([201, 409]);
      const conflictRes = r1.status === 409 ? r1 : r2;
      expect((conflictRes.body as ErrorBody).code).toBe('EVENT_CODE_EXISTS');
      expect(await prisma.event.count({ where: { code: 'RACE-2027' } })).toBe(1);
    });
  });

  describe('Group D — PUT /api/events/:id: success', () => {
    it('26, 27, 30, 31: valid partial update returns 200, updates updatedAt while preserving createdAt, id, and omitted fields', async () => {
      const app = buildApp();
      const createRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload());
      const created = (createRes.body as EventSuccessBody).event;

      await new Promise((resolve) => setTimeout(resolve, 15));

      const putRes = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ venue: '  Jio World Centre  ', priceInPaise: 300000 });
      const updated = (putRes.body as EventSuccessBody).event;

      expect(putRes.status).toBe(200);
      expect(Object.keys(updated).sort()).toEqual(EXPECTED_EVENT_KEYS);
      expect(updated.id).toBe(created.id);
      expect(updated.code).toBe(created.code);
      expect(updated.name).toBe(created.name);
      expect(updated.category).toBe(created.category);
      expect(updated.startsAt).toBe(created.startsAt);
      expect(updated.seatsAvailable).toBe(created.seatsAvailable);
      expect(updated.venue).toBe('Jio World Centre');
      expect(updated.priceInPaise).toBe(300000);
      expect(updated.createdAt).toBe(created.createdAt);
      expect(new Date(updated.updatedAt).getTime()).toBeGreaterThan(
        new Date(created.updatedAt).getTime(),
      );
    });

    it('28 & 29: updating while keeping own code succeeds, and changing code to a free code succeeds', async () => {
      const app = buildApp();
      const createRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'OWN-CODE-1' }));
      const created = (createRes.body as EventSuccessBody).event;

      const sameCodeRes = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ code: '  own-code-1  ', name: 'Renamed Event' });
      expect(sameCodeRes.status).toBe(200);
      expect((sameCodeRes.body as EventSuccessBody).event.code).toBe('OWN-CODE-1');
      expect((sameCodeRes.body as EventSuccessBody).event.name).toBe('Renamed Event');

      const freeCodeRes = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ code: '  free-new-code  ' });
      expect(freeCodeRes.status).toBe(200);
      expect((freeCodeRes.body as EventSuccessBody).event.code).toBe('FREE-NEW-CODE');
    });
  });

  describe('Group E — PUT /api/events/:id: failures', () => {
    it('32 & 33: unknown ID returns 404 and malformed ID returns 400', async () => {
      const app = buildApp();

      const notFoundRes = await request(app)
        .put(`/api/events/${UNKNOWN_UUID}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ venue: 'Somewhere' });
      expect(notFoundRes.status).toBe(404);
      expect((notFoundRes.body as ErrorBody).code).toBe('NOT_FOUND');

      const badIdRes = await request(app)
        .put('/api/events/not-a-uuid')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ venue: 'Somewhere' });
      expect(badIdRes.status).toBe(400);
      expect((badIdRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');
    });

    it('34: changing code to another event code returns 409 in any case and leaves event unchanged', async () => {
      const app = buildApp();
      const resA = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'CODE-A' }));
      await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'CODE-B' }));
      const eventA = (resA.body as EventSuccessBody).event;
      const beforeRow = await prisma.event.findUnique({ where: { id: eventA.id } });

      const conflictRes = await request(app)
        .put(`/api/events/${eventA.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ code: '  code-b ', venue: 'Should Not Apply' });
      expect(conflictRes.status).toBe(409);
      expect((conflictRes.body as ErrorBody).code).toBe('EVENT_CODE_EXISTS');
      expect(await prisma.event.findUnique({ where: { id: eventA.id } })).toEqual(beforeRow);
    });

    it('35, 36, 37, 40: validation failures, empty body, unknown fields, and partial invalid fields return 400 and leave event unchanged', async () => {
      const app = buildApp();
      const createRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload());
      const created = (createRes.body as EventSuccessBody).event;
      const beforeRow = await prisma.event.findUnique({ where: { id: created.id } });

      const invalidBodies: Array<Record<string, unknown>> = [
        {},
        { code: '   ' },
        { code: 'BAD_CODE' },
        { code: 'A'.repeat(MAX_EVENT_CODE_LENGTH + 1) },
        { name: '   ' },
        { name: 'N'.repeat(MAX_EVENT_NAME_LENGTH + 1) },
        { venue: '' },
        { venue: 'V'.repeat(MAX_EVENT_VENUE_LENGTH + 1) },
        { category: 'music' },
        { priceInPaise: -1 },
        { priceInPaise: 12.5 },
        { priceInPaise: '100' },
        { priceInPaise: null },
        { priceInPaise: MAX_PRICE_IN_PAISE + 1 },
        { startsAt: 'not-a-date' },
        { startsAt: '2027-02-30T10:00:00Z' },
        { startsAt: '2027-06-15' },
        { startsAt: '2027-06-15T18:00:00' },
        { code: [] },
        { code: {} },
        { name: [] },
        { name: {} },
        { venue: [] },
        { venue: {} },
        { category: [] },
        { category: {} },
        { startsAt: [] },
        { startsAt: {} },
        { priceInPaise: [] },
        { priceInPaise: {} },
        { id: UNKNOWN_UUID },
        { createdAt: '2026-12-12T10:00:00.000Z' },
        { updatedAt: '2026-12-12T10:00:00.000Z' },
        { extraField: 'nope' },
        { venue: 'Valid Change Should Not Apply', priceInPaise: -5 },
      ];

      for (const body of invalidBodies) {
        const res = await request(app)
          .put(`/api/events/${created.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(body);
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }

      const sentinelPut = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ category: 'RAW_PUT_SENTINEL', priceInPaise: 'RAW_PRICE_PUT_SENTINEL' });
      expect(sentinelPut.status).toBe(400);
      expect((sentinelPut.body as ErrorBody).message).toContain('category');
      expect((sentinelPut.body as ErrorBody).message).toContain('priceInPaise');
      expect(sentinelPut.text).not.toContain('RAW_PUT_SENTINEL');
      expect(sentinelPut.text).not.toContain('RAW_PRICE_PUT_SENTINEL');

      const noBodyRes = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(noBodyRes.status).toBe(400);

      const malformedRes = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send('{bad-json');
      expect(malformedRes.status).toBe(400);
      expect((malformedRes.body as ErrorBody).code).toBe('INVALID_JSON');

      expect(await prisma.event.findUnique({ where: { id: created.id } })).toEqual(beforeRow);
    });

    it('38 & 40: moving startsAt to past/now returns 400 and editing an already-started event returns 409 without mutating DB', async () => {
      const app = buildApp();
      const createRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ startsAt: '2026-12-12T11:00:00.000Z' }));
      const created = (createRes.body as EventSuccessBody).event;
      const beforeRow = await prisma.event.findUnique({ where: { id: created.id } });

      // Move startsAt to exact now / past -> 400 without applying venue change
      const pastPut = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ venue: 'Should Not Apply', startsAt: currentNow.toISOString() });
      expect(pastPut.status).toBe(400);
      expect((pastPut.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      expect(await prisma.event.findUnique({ where: { id: created.id } })).toEqual(beforeRow);

      // Advance clock past event start time (re-sign token at new clock time)
      currentNow = new Date('2026-12-12T11:00:00.000Z');
      const freshAdminToken = tokenService.sign({
        sub: '550e8400-e29b-41d4-a716-446655440001',
        role: 'ADMIN',
      });

      const startedPut = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${freshAdminToken}`)
        .send({ venue: 'Too Late Edit' });
      expect(startedPut.status).toBe(409);
      expect((startedPut.body as ErrorBody).code).toBe('EVENT_ALREADY_STARTED');
      expect(await prisma.event.findUnique({ where: { id: created.id } })).toEqual(beforeRow);
    });

    it('39: two simultaneous PUTs changing two events to the same free code produce one 200 and one 409', async () => {
      const app = buildApp();
      const resA = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'SIM-A' }));
      const resB = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'SIM-B' }));
      const idA = (resA.body as EventSuccessBody).event.id;
      const idB = (resB.body as EventSuccessBody).event.id;

      const [putA, putB] = await Promise.all([
        request(app)
          .put(`/api/events/${idA}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ code: 'SHARED-FREE' }),
        request(app)
          .put(`/api/events/${idB}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ code: '  shared-free ' }),
      ]);

      expect([putA.status, putB.status].sort()).toEqual([200, 409]);
      expect(await prisma.event.count({ where: { code: 'SHARED-FREE' } })).toBe(1);
    });
  });

  describe('Group F — DELETE /api/events/:id', () => {
    it('41, 42, 43, 44, 45, 46: ADMIN deletes event (204 empty), removes only that event, allows code reuse, and handles missing/malformed IDs', async () => {
      const app = buildApp();
      const res1 = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'DEL-1' }));
      const res2 = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'KEEP-2' }));
      const event1 = (res1.body as EventSuccessBody).event;
      const event2 = (res2.body as EventSuccessBody).event;

      const delRes = await request(app)
        .delete(`/api/events/${event1.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delRes.status).toBe(204);
      expect(delRes.text).toBe('');

      expect(await prisma.event.findUnique({ where: { id: event1.id } })).toBeNull();
      const keptRow = await prisma.event.findUnique({ where: { id: event2.id } });
      expect(keptRow?.code).toBe('KEEP-2');

      const delAgain = await request(app)
        .delete(`/api/events/${event1.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delAgain.status).toBe(404);
      expect((delAgain.body as ErrorBody).code).toBe('NOT_FOUND');

      const delUnknown = await request(app)
        .delete(`/api/events/${UNKNOWN_UUID}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delUnknown.status).toBe(404);

      const delMalformed = await request(app)
        .delete('/api/events/not-a-uuid')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delMalformed.status).toBe(400);
      expect((delMalformed.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      // Code reuse after deletion
      const reuseRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'DEL-1' }));
      expect(reuseRes.status).toBe(201);
      expect((reuseRes.body as EventSuccessBody).event.id).not.toBe(event1.id);
    });

    it('47 (M7 #76): deleting an event that has bookings returns 409 EVENT_HAS_BOOKINGS and removes nothing', async () => {
      const app = buildApp();
      const createRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'HAS-BOOKINGS' }));
      expect(createRes.status).toBe(201);
      const event = (createRes.body as EventSuccessBody).event;

      const booker = await prisma.user.create({
        data: {
          email: 'm4-test47-booker@example.com',
          passwordHash: '$2b$10$dummyhashvalueforintegrationtests123456789012345678',
          role: 'USER',
        },
      });
      const booking = await prisma.booking.create({
        data: {
          userId: booker.id,
          eventId: event.id,
          tickets: 2,
          totalInPaise: 500000,
          status: 'CONFIRMED',
          bookedAt: currentNow,
        },
      });

      const delRes = await request(app)
        .delete(`/api/events/${event.id}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(delRes.status).toBe(409);
      expect(delRes.body).toEqual({
        statusCode: 409,
        code: 'EVENT_HAS_BOOKINGS',
        message: 'Cannot delete an event with existing bookings',
      });
      expect(await prisma.event.findUnique({ where: { id: event.id } })).not.toBeNull();
      expect(await prisma.booking.findUnique({ where: { id: booking.id } })).not.toBeNull();
    });
  });

  describe('Group G — Authentication and authorization (POST, PUT, DELETE)', () => {
    it('48, 49, 50, 51, 52, 53: enforces 401 before 403 before 400/404 and leaves DB unchanged', async () => {
      const app = buildApp();
      const seedRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ code: 'AUTH-TEST' }));
      const eventId = (seedRes.body as EventSuccessBody).event.id;
      const beforeSnapshot = await prisma.event.findMany();

      const revokedToken = tokenService.sign({
        sub: '550e8400-e29b-41d4-a716-446655440001',
        role: 'ADMIN',
      });
      await tokenRevocationStore.revoke(
        hashAuthToken(revokedToken),
        new Date(currentNow.getTime() + 3600_000),
      );

      const expiredToken = new JwtTokenService({
        secret: jwtSecret,
        expiresIn: '1s',
        clock: { now: () => new Date('2026-12-12T09:00:00.000Z') },
      }).sign({
        sub: '550e8400-e29b-41d4-a716-446655440001',
        role: 'ADMIN',
      });

      // 48 & 49: No token, invalid token, expired token, revoked token -> 401 on all 3 endpoints
      for (const badHeader of [
        undefined,
        'Bearer invalid.jwt.token',
        `Bearer ${expiredToken}`,
        `Bearer ${revokedToken}`,
      ]) {
        const postReq = request(app)
          .post('/api/events')
          .send(validPayload({ code: 'UNAUTH' }));
        const putReq = request(app).put(`/api/events/${UNKNOWN_UUID}`).send({ venue: 'X' });
        const delReq = request(app).delete(`/api/events/${UNKNOWN_UUID}`);

        if (badHeader) {
          postReq.set('Authorization', badHeader);
          putReq.set('Authorization', badHeader);
          delReq.set('Authorization', badHeader);
        }

        const [p1, p2, p3] = await Promise.all([postReq, putReq, delReq]);
        expect(p1.status).toBe(401);
        expect(p2.status).toBe(401);
        expect(p3.status).toBe(401);
      }

      // 50, 51, 52: USER token gets 403 even with invalid body, malformed ID, or unknown ID
      const userPostInvalid = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${userToken}`)
        .send({});
      expect(userPostInvalid.status).toBe(403);

      const userPutValidId = await request(app)
        .put(`/api/events/${eventId}`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ venue: 'Blocked' });
      expect(userPutValidId.status).toBe(403);

      const userPutInvalidAndUnknown = await request(app)
        .put(`/api/events/${UNKNOWN_UUID}`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({});
      expect(userPutInvalidAndUnknown.status).toBe(403);

      const userPutMalformedId = await request(app)
        .put('/api/events/not-a-uuid')
        .set('Authorization', `Bearer ${userToken}`)
        .send({});
      expect(userPutMalformedId.status).toBe(403);

      const userDelValid = await request(app)
        .delete(`/api/events/${eventId}`)
        .set('Authorization', `Bearer ${userToken}`);
      expect(userDelValid.status).toBe(403);

      const userDelUnknown = await request(app)
        .delete(`/api/events/${UNKNOWN_UUID}`)
        .set('Authorization', `Bearer ${userToken}`);
      expect(userDelUnknown.status).toBe(403);

      // 53: Database is completely unchanged
      expect(await prisma.event.findMany()).toEqual(beforeSnapshot);
    });
  });

  describe('Group I — Contract and safety', () => {
    it('59: 500 caused by database failure returns generic shape with no SQL, table, or stack details', async () => {
      const failingRepo: EventRepository = {
        create: async () => {
          throw new Error('SELECT * FROM "events" WHERE password=secret_leak');
        },
        findById: async () => null,
        find: async () => ({ events: [], truncated: false }),
        update: async () => null,
        delete: async () => false,
        addSeats: async () => {
          throw new Error('SELECT * FROM "events" WHERE password=secret_leak');
        },
      };
      const app = buildApp(failingRepo);

      const res = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload());
      const body = res.body as ErrorBody;

      expect(res.status).toBe(500);
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(res.text).not.toContain('events');
      expect(res.text).not.toContain('SELECT');
      expect(res.text).not.toContain('secret_leak');
      expect(res.text).not.toContain('stack');
    });

    it('60: <script> text in name or venue is stored and returned unchanged as plain text', async () => {
      const app = buildApp();
      const scriptName = '<script>alert("xss")</script>';
      const scriptVenue = '<img src=x onerror=alert(1)>';

      const postRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ name: scriptName, venue: scriptVenue }));
      const created = (postRes.body as EventSuccessBody).event;

      expect(postRes.status).toBe(201);
      expect(created.name).toBe(scriptName);
      expect(created.venue).toBe(scriptVenue);

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.name).toBe(scriptName);
      expect(dbRow?.venue).toBe(scriptVenue);
    });

    it('61: very large request bodies (> 100kb M1 limit) are rejected before JSON parsing', async () => {
      const app = buildApp();
      const oversizedMalformedJson = '{"name":"' + 'a'.repeat(110 * 1024);

      const res = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send(oversizedMalformedJson);
      const body = res.body as ErrorBody;

      expect(res.status).toBe(413);
      expect(body.code).toBe('PAYLOAD_TOO_LARGE');
      expect(await prisma.event.count()).toBe(0);
    });
  });

  describe('Group J — Seat protection (lost-update prevention)', () => {
    it('62: PUT with seatsAvailable in body returns 400 and changes nothing', async () => {
      const app = buildApp();
      const createRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ seatsAvailable: 100 }));
      const created = (createRes.body as EventSuccessBody).event;

      const putRes = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ venue: 'Should Not Update', seatsAvailable: 200 });
      const body = putRes.body as ErrorBody;

      expect(putRes.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).toContain('seatsAvailable');

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.venue).toBe(created.venue);
      expect(dbRow?.seatsAvailable).toBe(100);
    });

    it('63 & 65: seat decrease via repository followed by venue-only PUT preserves decreased seat count and returns current DB seat count', async () => {
      const app = buildApp();
      const createRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ seatsAvailable: 100 }));
      const created = (createRes.body as EventSuccessBody).event;

      await eventRepository.decrementSeats(created.id, 3);

      const putRes = await request(app)
        .put(`/api/events/${created.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ venue: 'Updated Venue Only' });
      const updated = (putRes.body as EventSuccessBody).event;

      expect(putRes.status).toBe(200);
      expect(updated.venue).toBe('Updated Venue Only');
      expect(updated.seatsAvailable).toBe(97);

      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(97);
    });

    it('66: concurrent seat decrease and venue PUT preserve both changes without lost update', async () => {
      const app = buildApp();
      const createRes = await request(app)
        .post('/api/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validPayload({ seatsAvailable: 100 }));
      const created = (createRes.body as EventSuccessBody).event;

      const [, putRes] = await Promise.all([
        eventRepository.decrementSeats(created.id, 4),
        request(app)
          .put(`/api/events/${created.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ venue: 'Concurrent Venue' }),
      ]);

      expect(putRes.status).toBe(200);
      const dbRow = await prisma.event.findUnique({ where: { id: created.id } });
      expect(dbRow?.seatsAvailable).toBe(96);
      expect(dbRow?.venue).toBe('Concurrent Venue');
    });
  });

  describe('Server bootstrap wiring', () => {
    it('bootstrapServer mounts /api/events routes with ADMIN protection', async () => {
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
          JWT_SECRET: 'bootstrap-events-secret',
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

        const unauthRes = await request(capturedApp).post('/api/events').send(validPayload());
        expect(unauthRes.status).toBe(401);

        const bootToken = new JwtTokenService({
          secret: 'bootstrap-events-secret',
          expiresIn: '1h',
        }).sign({
          sub: '550e8400-e29b-41d4-a716-446655440001',
          role: 'ADMIN',
        });

        const createRes = await request(capturedApp)
          .post('/api/events')
          .set('Authorization', `Bearer ${bootToken}`)
          .send(validPayload({ code: 'BOOT-2027' }));
        expect(createRes.status).toBe(201);
      } finally {
        await shutdown();
      }
    });
  });
});
