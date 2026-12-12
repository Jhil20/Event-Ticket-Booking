import http from 'node:http';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { hashAuthToken } from '../src/auth/tokenRevocationStore';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { MAX_EVENT_QUERY_LIMIT } from '../src/events/eventQueryBuilder';
import { EventQueryService } from '../src/events/eventQueryService';
import { MAX_EVENT_NAME_LENGTH, MAX_EVENT_VENUE_LENGTH } from '../src/events/eventSchemas';
import { EventsService } from '../src/events/eventsService';
import type { EventQueryRepository, EventRepository } from '../src/repositories/eventRepository';
import { PrismaEventRepository } from '../src/repositories/prismaEventRepository';
import { PrismaTokenRevocationStore } from '../src/repositories/prismaTokenRevocationStore';
import { bootstrapServer } from '../src/server';
import type { Clock } from '../src/utils/clock';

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

interface EventListSuccessBody {
  events: PublicEventJson[];
  truncated: boolean;
  limit: number;
}

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

const EXPECTED_PUBLIC_EVENT_KEYS = [
  'category',
  'code',
  'id',
  'name',
  'priceInPaise',
  'seatsAvailable',
  'startsAt',
  'venue',
];

describe('M5 Event Listing & Search HTTP + PostgreSQL Integration', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const eventRepository = new PrismaEventRepository(prisma);
  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);
  const jwtSecret = 'm5-events-query-integration-jwt-secret';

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
    options: {
      queryRepo?: EventQueryRepository;
      writeRepo?: EventRepository;
    } = {},
  ) => {
    const queryRepo = options.queryRepo ?? eventRepository;
    const eventQueryService = new EventQueryService({
      eventRepository: queryRepo,
      clock,
    });
    const eventsService = options.writeRepo
      ? new EventsService({ eventRepository: options.writeRepo, clock })
      : undefined;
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

  describe('Group A — GET /api/events: listing', () => {
    it('1, 3, 4, 5: returns only upcoming events (excluding -1s and exact now, including +1ms)', async () => {
      await eventRepository.create({
        code: 'PAST-1S',
        name: 'Started One Second Ago',
        venue: 'Hall A',
        category: 'concert',
        startsAt: new Date(currentNow.getTime() - 1000),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      await eventRepository.create({
        code: 'EXACT-NOW',
        name: 'Starting Exactly Now',
        venue: 'Hall B',
        category: 'concert',
        startsAt: new Date(currentNow.getTime()),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      const plusOneMs = await eventRepository.create({
        code: 'PLUS-1MS',
        name: 'Starting One Millisecond Later',
        venue: 'Hall C',
        category: 'concert',
        startsAt: new Date(currentNow.getTime() + 1),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });

      const app = buildApp();
      const res = await request(app).get('/api/events').set('Authorization', `Bearer ${userToken}`);
      const body = res.body as EventListSuccessBody;

      expect(res.status).toBe(200);
      expect(body.events).toHaveLength(1);
      expect(body.events[0]?.id).toBe(plusOneMs.id);
      expect(body.truncated).toBe(false);
      expect(body.limit).toBe(MAX_EVENT_QUERY_LIMIT);
    });

    it('2: returns an empty result (not an error) when there are no upcoming events', async () => {
      await eventRepository.create({
        code: 'ONLY-PAST',
        name: 'Past Show',
        venue: 'Old Hall',
        category: 'theatre',
        startsAt: new Date(currentNow.getTime() - 60_000),
        priceInPaise: 500,
        seatsAvailable: 5,
      });

      const app = buildApp();
      const res = await request(app).get('/api/events').set('Authorization', `Bearer ${userToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        events: [],
        truncated: false,
        limit: MAX_EVENT_QUERY_LIMIT,
      });
    });

    it('6 & 7: sorts by startsAt ascending and deterministically breaks ties by id ascending', async () => {
      const earlier = await eventRepository.create({
        code: 'EARLIER-1',
        name: 'Earlier Event',
        venue: 'Hall 1',
        category: 'concert',
        startsAt: new Date('2027-02-01T10:00:00.000Z'),
        priceInPaise: 1000,
        seatsAvailable: 20,
      });
      const tieTime = new Date('2027-03-15T18:00:00.000Z');
      const tie1 = await eventRepository.create({
        code: 'TIE-1',
        name: 'Tie One',
        venue: 'Hall 2',
        category: 'conference',
        startsAt: tieTime,
        priceInPaise: 2000,
        seatsAvailable: 20,
      });
      const tie2 = await eventRepository.create({
        code: 'TIE-2',
        name: 'Tie Two',
        venue: 'Hall 3',
        category: 'sports',
        startsAt: tieTime,
        priceInPaise: 3000,
        seatsAvailable: 20,
      });
      const tie3 = await eventRepository.create({
        code: 'TIE-3',
        name: 'Tie Three',
        venue: 'Hall 4',
        category: 'theatre',
        startsAt: tieTime,
        priceInPaise: 4000,
        seatsAvailable: 20,
      });
      const later = await eventRepository.create({
        code: 'LATER-1',
        name: 'Later Event',
        venue: 'Hall 5',
        category: 'concert',
        startsAt: new Date('2027-04-01T10:00:00.000Z'),
        priceInPaise: 5000,
        seatsAvailable: 20,
      });

      const expectedIds = [earlier.id, ...[tie1.id, tie2.id, tie3.id].sort(), later.id];
      const app = buildApp();

      const first = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      const second = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);

      expect(first.status).toBe(200);
      expect((first.body as EventListSuccessBody).events.map((e) => e.id)).toEqual(expectedIds);
      expect(second.body).toEqual(first.body);
    });

    it('8, 9, 10, 66: enforces exact public contract fields, integer paise, ISO UTC startsAt, sold-out inclusion, and no internal fields', async () => {
      const created = await eventRepository.create({
        code: 'SOLD-OUT-2027',
        name: 'Sold Out Show',
        venue: 'NSCI Dome',
        category: 'concert',
        startsAt: new Date('2027-06-15T23:30:00+05:30'),
        priceInPaise: 250000,
        seatsAvailable: 5,
      });
      await eventRepository.decrementSeats(created.id, 5);

      const app = buildApp();
      const res = await request(app).get('/api/events').set('Authorization', `Bearer ${userToken}`);
      const body = res.body as EventListSuccessBody;

      expect(res.status).toBe(200);
      expect(Object.keys(body).sort()).toEqual(['events', 'limit', 'truncated']);
      expect(body.events).toHaveLength(1);

      const item = body.events[0];
      expect(item).toBeDefined();
      if (!item) return;

      expect(Object.keys(item).sort()).toEqual(EXPECTED_PUBLIC_EVENT_KEYS);
      expect(item).toEqual({
        id: created.id,
        code: 'SOLD-OUT-2027',
        name: 'Sold Out Show',
        venue: 'NSCI Dome',
        category: 'concert',
        startsAt: '2027-06-15T18:00:00.000Z',
        priceInPaise: 250000,
        seatsAvailable: 0,
      });
      expect(Number.isInteger(item.priceInPaise)).toBe(true);
      expect(item.startsAt.endsWith('Z')).toBe(true);
      expect('createdAt' in item).toBe(false);
      expect('updatedAt' in item).toBe(false);
      expect('soldOut' in item).toBe(false);
    });

    it('11 & 12: is read-only across repeated calls and accepts both USER and ADMIN tokens', async () => {
      await eventRepository.create({
        code: 'READ-ONLY-1',
        name: 'Read Only Event',
        venue: 'Main Arena',
        category: 'sports',
        startsAt: new Date('2027-05-01T12:00:00.000Z'),
        priceInPaise: 10000,
        seatsAvailable: 50,
      });
      const dbBefore = await prisma.event.findMany();

      const app = buildApp();
      const userRes1 = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      const userRes2 = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      const adminRes = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(userRes1.status).toBe(200);
      expect(userRes2.status).toBe(200);
      expect(adminRes.status).toBe(200);
      expect(userRes2.body).toEqual(userRes1.body);
      expect(adminRes.body).toEqual(userRes1.body);
      expect(await prisma.event.findMany()).toEqual(dbBefore);
    });
  });

  describe('Group H — Contract and safety (DB error & cap)', () => {
    it('65: database failure returns generic 500 error shape without SQL, table, or stack leaks', async () => {
      const failingQueryRepo: EventQueryRepository = {
        find: async () => {
          throw new Error('SELECT * FROM "events" WHERE secret_token=leak_123');
        },
      };
      const app = buildApp({ queryRepo: failingQueryRepo });

      const res = await request(app).get('/api/events').set('Authorization', `Bearer ${userToken}`);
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
      expect(res.text).not.toContain('secret_token');
      expect(res.text).not.toContain('stack');
    });

    it('67: enforces the 500-event safety cap with truncated=false at 500 and truncated=true at 501', async () => {
      const baseTime = new Date('2027-07-01T00:00:00.000Z').getTime();
      const rows = Array.from({ length: MAX_EVENT_QUERY_LIMIT }, (_, idx) => ({
        code: `CAP-${idx + 1}`,
        name: `Cap Event ${idx + 1}`,
        venue: 'Cap Arena',
        category: 'concert' as const,
        startsAt: new Date(baseTime + idx * 1000),
        priceInPaise: 1000,
        seatsAvailable: 10,
      }));
      await prisma.event.createMany({ data: rows });

      const app = buildApp();
      const exactCapRes = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      const exactBody = exactCapRes.body as EventListSuccessBody;

      expect(exactCapRes.status).toBe(200);
      expect(exactBody.events).toHaveLength(MAX_EVENT_QUERY_LIMIT);
      expect(exactBody.truncated).toBe(false);
      expect(exactBody.limit).toBe(MAX_EVENT_QUERY_LIMIT);

      await eventRepository.create({
        code: 'CAP-501',
        name: 'Cap Event 501',
        venue: 'Cap Arena',
        category: 'concert',
        startsAt: new Date(baseTime + 501 * 1000),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });

      const overCapRes = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      const overBody = overCapRes.body as EventListSuccessBody;

      expect(overCapRes.status).toBe(200);
      expect(overBody.events).toHaveLength(MAX_EVENT_QUERY_LIMIT);
      expect(overBody.truncated).toBe(true);
      expect(overBody.limit).toBe(MAX_EVENT_QUERY_LIMIT);
    });
  });

  describe('Group B — Search: each filter alone', () => {
    it('13, 14, 15: name matches partial substrings case-insensitively, trims whitespace, and returns empty when unmatched', async () => {
      const rock = await eventRepository.create({
        code: 'ROCK-1',
        name: 'Summer Rock Concert',
        venue: 'NSCI Dome',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 250000,
        seatsAvailable: 100,
      });
      await eventRepository.create({
        code: 'JAZZ-1',
        name: 'Winter Jazz Night',
        venue: 'Blue Frog',
        category: 'concert',
        startsAt: new Date('2027-06-20T18:00:00.000Z'),
        priceInPaise: 150000,
        seatsAvailable: 50,
      });

      const app = buildApp();

      for (const queryName of ['rock', 'ROCK', 'SuMmEr', '  rock  ']) {
        const res = await request(app)
          .get('/api/events/search')
          .query({ name: queryName })
          .set('Authorization', `Bearer ${userToken}`);
        expect(res.status).toBe(200);
        expect((res.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([rock.id]);
      }

      const emptyRes = await request(app)
        .get('/api/events/search')
        .query({ name: 'nonexistent' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.body).toEqual({
        events: [],
        truncated: false,
        limit: MAX_EVENT_QUERY_LIMIT,
      });
    });

    it('16: venue matches partial substrings case-insensitively and trims surrounding spaces', async () => {
      const dome = await eventRepository.create({
        code: 'DOME-1',
        name: 'Arena Show',
        venue: 'NSCI Dome, Mumbai',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 200000,
        seatsAvailable: 100,
      });
      await eventRepository.create({
        code: 'STADIUM-1',
        name: 'Cricket Match',
        venue: 'Chinnaswamy Stadium',
        category: 'sports',
        startsAt: new Date('2027-06-16T18:00:00.000Z'),
        priceInPaise: 100000,
        seatsAvailable: 100,
      });

      const app = buildApp();
      for (const queryVenue of ['dome', 'DOME', '  mumbai  ']) {
        const res = await request(app)
          .get('/api/events/search')
          .query({ venue: queryVenue })
          .set('Authorization', `Bearer ${userToken}`);
        expect(res.status).toBe(200);
        expect((res.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([dome.id]);
      }
    });

    it('17: category returns only matching events for all four categories (and normalizes mixed case)', async () => {
      const concert = await eventRepository.create({
        code: 'CAT-CONCERT',
        name: 'Live Concert',
        venue: 'Hall A',
        category: 'concert',
        startsAt: new Date('2027-06-01T10:00:00.000Z'),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      const conference = await eventRepository.create({
        code: 'CAT-CONF',
        name: 'Tech Conf',
        venue: 'Hall B',
        category: 'conference',
        startsAt: new Date('2027-06-02T10:00:00.000Z'),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      const sports = await eventRepository.create({
        code: 'CAT-SPORTS',
        name: 'Football Match',
        venue: 'Hall C',
        category: 'sports',
        startsAt: new Date('2027-06-03T10:00:00.000Z'),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      const theatre = await eventRepository.create({
        code: 'CAT-THEATRE',
        name: 'Stage Play',
        venue: 'Hall D',
        category: 'theatre',
        startsAt: new Date('2027-06-04T10:00:00.000Z'),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });

      const app = buildApp();
      const expectedByCategory: Array<[string, string]> = [
        ['concert', concert.id],
        ['conference', conference.id],
        ['sports', sports.id],
        ['theatre', theatre.id],
        ['  Concert  ', concert.id],
      ];

      for (const [category, expectedId] of expectedByCategory) {
        const res = await request(app)
          .get('/api/events/search')
          .query({ category })
          .set('Authorization', `Bearer ${userToken}`);
        expect(res.status).toBe(200);
        expect((res.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([expectedId]);
      }
    });

    it('18, 19, 20, 21: from and to filter inclusively at both boundaries', async () => {
      const t1 = '2027-06-10T10:00:00.000Z';
      const t2 = '2027-06-15T10:00:00.000Z';
      const t3 = '2027-06-20T10:00:00.000Z';

      const e1 = await eventRepository.create({
        code: 'TIME-1',
        name: 'Event One',
        venue: 'V1',
        category: 'concert',
        startsAt: new Date(t1),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      const e2 = await eventRepository.create({
        code: 'TIME-2',
        name: 'Event Two',
        venue: 'V2',
        category: 'concert',
        startsAt: new Date(t2),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      const e3 = await eventRepository.create({
        code: 'TIME-3',
        name: 'Event Three',
        venue: 'V3',
        category: 'concert',
        startsAt: new Date(t3),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });

      const app = buildApp();

      const fromRes = await request(app)
        .get('/api/events/search')
        .query({ from: t2 })
        .set('Authorization', `Bearer ${userToken}`);
      expect(fromRes.status).toBe(200);
      expect((fromRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        e2.id,
        e3.id,
      ]);

      const toRes = await request(app)
        .get('/api/events/search')
        .query({ to: t2 })
        .set('Authorization', `Bearer ${userToken}`);
      expect(toRes.status).toBe(200);
      expect((toRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([e1.id, e2.id]);
    });

    it('22, 23, 24, 25: minPrice and maxPrice filter inclusively and include price 0 free events when range allows', async () => {
      const free = await eventRepository.create({
        code: 'PRICE-0',
        name: 'Free Event',
        venue: 'Park',
        category: 'conference',
        startsAt: new Date('2027-06-01T10:00:00.000Z'),
        priceInPaise: 0,
        seatsAvailable: 10,
      });
      const mid = await eventRepository.create({
        code: 'PRICE-5000',
        name: 'Mid Event',
        venue: 'Club',
        category: 'concert',
        startsAt: new Date('2027-06-02T10:00:00.000Z'),
        priceInPaise: 5000,
        seatsAvailable: 10,
      });
      const high = await eventRepository.create({
        code: 'PRICE-10000',
        name: 'High Event',
        venue: 'Arena',
        category: 'concert',
        startsAt: new Date('2027-06-03T10:00:00.000Z'),
        priceInPaise: 10000,
        seatsAvailable: 10,
      });

      const app = buildApp();

      const minRes = await request(app)
        .get('/api/events/search')
        .query({ minPrice: '5000' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(minRes.status).toBe(200);
      expect((minRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        mid.id,
        high.id,
      ]);

      const maxRes = await request(app)
        .get('/api/events/search')
        .query({ maxPrice: '5000' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(maxRes.status).toBe(200);
      expect((maxRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        free.id,
        mid.id,
      ]);

      const zeroMaxRes = await request(app)
        .get('/api/events/search')
        .query({ maxPrice: '0' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(zeroMaxRes.status).toBe(200);
      expect((zeroMaxRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([free.id]);

      const zeroMinRes = await request(app)
        .get('/api/events/search')
        .query({ minPrice: '0' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(zeroMinRes.status).toBe(200);
      expect((zeroMinRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        free.id,
        mid.id,
        high.id,
      ]);
    });
  });

  describe('Group D — Search: safe text matching', () => {
    it('34, 35, 36, 37, 38, 40: treats %, _, \\, SQL injection strings, Unicode accents, and regex .* literally', async () => {
      const special = await eventRepository.create({
        code: 'SPECIAL-1',
        name: '50% Off_Live\\Set .* Café',
        venue: 'Hall_1%\\South',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 1000,
        seatsAvailable: 20,
      });
      await eventRepository.create({
        code: 'NORMAL-1',
        name: '500 OffXLiveSet AXB Cafe',
        venue: 'HallX1 South',
        category: 'concert',
        startsAt: new Date('2027-06-16T18:00:00.000Z'),
        priceInPaise: 1000,
        seatsAvailable: 20,
      });

      const app = buildApp();

      for (const query of [
        { name: '%' },
        { name: '_' },
        { name: '\\' },
        { venue: '%' },
        { venue: '_' },
        { venue: '\\' },
        { name: 'café' },
        { name: 'CAFÉ' },
        { name: '.*' },
      ]) {
        const res = await request(app)
          .get('/api/events/search')
          .query(query)
          .set('Authorization', `Bearer ${userToken}`);
        expect(res.status).toBe(200);
        expect((res.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([special.id]);
      }

      const sqliRes = await request(app)
        .get('/api/events/search')
        .query({ name: "' OR 1=1 --" })
        .set('Authorization', `Bearer ${userToken}`);
      expect(sqliRes.status).toBe(200);
      expect(sqliRes.body).toEqual({
        events: [],
        truncated: false,
        limit: MAX_EVENT_QUERY_LIMIT,
      });
    });

    it('39: rejects name and venue filters above max length with 400 and accepts exact max lengths', async () => {
      const maxName = 'N'.repeat(MAX_EVENT_NAME_LENGTH);
      const maxVenue = 'V'.repeat(MAX_EVENT_VENUE_LENGTH);
      const created = await eventRepository.create({
        code: 'MAX-TEXT-1',
        name: maxName,
        venue: maxVenue,
        category: 'conference',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 1000,
        seatsAvailable: 20,
      });

      const app = buildApp();

      const tooLongName = await request(app)
        .get('/api/events/search')
        .query({ name: 'N'.repeat(MAX_EVENT_NAME_LENGTH + 1) })
        .set('Authorization', `Bearer ${userToken}`);
      expect(tooLongName.status).toBe(400);
      expect((tooLongName.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const tooLongVenue = await request(app)
        .get('/api/events/search')
        .query({ venue: 'V'.repeat(MAX_EVENT_VENUE_LENGTH + 1) })
        .set('Authorization', `Bearer ${userToken}`);
      expect(tooLongVenue.status).toBe(400);
      expect((tooLongVenue.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const exactNameRes = await request(app)
        .get('/api/events/search')
        .query({ name: maxName })
        .set('Authorization', `Bearer ${userToken}`);
      expect(exactNameRes.status).toBe(200);
      expect((exactNameRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        created.id,
      ]);

      const exactVenueRes = await request(app)
        .get('/api/events/search')
        .query({ venue: maxVenue })
        .set('Authorization', `Bearer ${userToken}`);
      expect(exactVenueRes.status).toBe(200);
      expect((exactVenueRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        created.id,
      ]);
    });
  });

  describe('Group C — Search: combined filters', () => {
    it('26, 27, 28, 29, 30, 33: combines filters with AND across 2, 3, and all 7 params, handles disjoint filters, and is order-independent', async () => {
      const target = await eventRepository.create({
        code: 'TARGET-2027',
        name: 'Summer Rock Festival',
        venue: 'NSCI Dome, Mumbai',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 250000,
        seatsAvailable: 100,
      });
      await eventRepository.create({
        code: 'WRONG-CAT',
        name: 'Summer Rock Conference',
        venue: 'NSCI Dome, Mumbai',
        category: 'conference',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 250000,
        seatsAvailable: 100,
      });
      await eventRepository.create({
        code: 'WRONG-PRICE',
        name: 'Summer Rock Festival VIP',
        venue: 'NSCI Dome, Mumbai',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 500000,
        seatsAvailable: 100,
      });
      await eventRepository.create({
        code: 'WRONG-DATE',
        name: 'Summer Rock Festival Encore',
        venue: 'NSCI Dome, Mumbai',
        category: 'concert',
        startsAt: new Date('2027-08-01T18:00:00.000Z'),
        priceInPaise: 250000,
        seatsAvailable: 100,
      });

      const app = buildApp();

      const wrongPrice = await prisma.event.findUnique({ where: { code: 'WRONG-PRICE' } });
      const wrongDate = await prisma.event.findUnique({ where: { code: 'WRONG-DATE' } });
      expect(wrongPrice).not.toBeNull();
      expect(wrongDate).not.toBeNull();
      if (!wrongPrice || !wrongDate) return;

      const expectedSameStartOrder = [target.id, wrongPrice.id].sort();

      // 26: name + category
      const nameCatRes = await request(app)
        .get('/api/events/search')
        .query({ name: 'Rock', category: 'concert' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(nameCatRes.status).toBe(200);
      expect((nameCatRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        ...expectedSameStartOrder,
        wrongDate.id,
      ]);

      // 27: venue + price range
      const venuePriceRes = await request(app)
        .get('/api/events/search')
        .query({ venue: 'Mumbai', minPrice: '200000', maxPrice: '300000' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(venuePriceRes.status).toBe(200);
      const venuePriceIds = (venuePriceRes.body as EventListSuccessBody).events.map((e) => e.id);
      expect(venuePriceIds).toContain(target.id);
      expect(venuePriceIds).not.toContain(wrongPrice.id);

      // 28: from + to + category (including +05:30 offset percent-encoded)
      const windowCatRes = await request(app)
        .get(
          '/api/events/search?from=2027-06-01T00:00:00%2B05:30&to=2027-06-30T23:59:59Z&category=concert',
        )
        .set('Authorization', `Bearer ${userToken}`);
      expect(windowCatRes.status).toBe(200);
      expect((windowCatRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual(
        expectedSameStartOrder,
      );

      // 29 & 33: all 7 filters at once in two different parameter orders
      const orderOneUrl =
        '/api/events/search?name=Festival&venue=NSCI&category=concert&from=2027-06-01T00:00:00Z&to=2027-06-30T23:59:59Z&minPrice=200000&maxPrice=300000';
      const orderTwoUrl =
        '/api/events/search?maxPrice=300000&to=2027-06-30T23:59:59Z&category=concert&minPrice=200000&venue=NSCI&from=2027-06-01T00:00:00Z&name=Festival';

      const allSevenRes1 = await request(app)
        .get(orderOneUrl)
        .set('Authorization', `Bearer ${userToken}`);
      const allSevenRes2 = await request(app)
        .get(orderTwoUrl)
        .set('Authorization', `Bearer ${userToken}`);

      expect(allSevenRes1.status).toBe(200);
      expect((allSevenRes1.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        target.id,
      ]);
      expect(allSevenRes2.status).toBe(200);
      expect(allSevenRes2.body).toEqual(allSevenRes1.body);

      // 30: individually matching filters with empty intersection return empty result
      const disjointRes = await request(app)
        .get('/api/events/search')
        .query({ name: 'Conference', category: 'concert' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(disjointRes.status).toBe(200);
      expect(disjointRes.body).toEqual({
        events: [],
        truncated: false,
        limit: MAX_EVENT_QUERY_LIMIT,
      });
    });

    it('31 & 32: never returns past events when from is in the past, returning only the upcoming window when from < now < to', async () => {
      await eventRepository.create({
        code: 'PAST-CONCERT',
        name: 'Past Concert',
        venue: 'Old Hall',
        category: 'concert',
        startsAt: new Date(currentNow.getTime() - 30 * 60_000),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      await eventRepository.create({
        code: 'NOW-CONCERT',
        name: 'Now Concert',
        venue: 'Now Hall',
        category: 'concert',
        startsAt: new Date(currentNow.getTime()),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      const upcomingInWindow = await eventRepository.create({
        code: 'UPCOMING-IN',
        name: 'Upcoming In Window',
        venue: 'Main Hall',
        category: 'concert',
        startsAt: new Date(currentNow.getTime() + 60 * 60_000),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      await eventRepository.create({
        code: 'UPCOMING-OUT',
        name: 'Upcoming Out Window',
        venue: 'Main Hall',
        category: 'concert',
        startsAt: new Date(currentNow.getTime() + 5 * 60 * 60_000),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });

      const app = buildApp();

      // 31: both from and to in the past -> empty (past event never returned)
      const bothPastRes = await request(app)
        .get('/api/events/search')
        .query({
          from: new Date(currentNow.getTime() - 120 * 60_000).toISOString(),
          to: new Date(currentNow.getTime() - 10 * 60_000).toISOString(),
          category: 'concert',
        })
        .set('Authorization', `Bearer ${userToken}`);
      expect(bothPastRes.status).toBe(200);
      expect(bothPastRes.body).toEqual({
        events: [],
        truncated: false,
        limit: MAX_EVENT_QUERY_LIMIT,
      });

      // 31: from in the past with category -> only upcoming events match
      const pastFromOnlyRes = await request(app)
        .get('/api/events/search')
        .query({
          from: new Date(currentNow.getTime() - 120 * 60_000).toISOString(),
          category: 'concert',
        })
        .set('Authorization', `Bearer ${userToken}`);
      expect(pastFromOnlyRes.status).toBe(200);
      expect((pastFromOnlyRes.body as EventListSuccessBody).events.map((e) => e.code)).toEqual([
        'UPCOMING-IN',
        'UPCOMING-OUT',
      ]);

      // 32: from < now < to -> only upcoming events inside (now, to]
      const straddleRes = await request(app)
        .get('/api/events/search')
        .query({
          from: new Date(currentNow.getTime() - 60 * 60_000).toISOString(),
          to: new Date(currentNow.getTime() + 2 * 60 * 60_000).toISOString(),
        })
        .set('Authorization', `Bearer ${userToken}`);
      expect(straddleRes.status).toBe(200);
      expect((straddleRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        upcomingInWindow.id,
      ]);
    });
  });

  describe('Group E — Search: validation (400 in unified error shape, reads no data)', () => {
    const buildSpiedApp = () => {
      const findSpy = jest.fn(eventRepository.find.bind(eventRepository));
      const spyRepo: EventQueryRepository = { find: findSpy };
      return { app: buildApp({ queryRepo: spyRepo }), findSpy };
    };

    const assertValidationFailure = (
      res: { status: number; body: unknown },
      expectedKeySubstrings: string[],
      forbiddenRawSubstrings: string[] = [],
    ): void => {
      const body = res.body as ErrorBody;
      expect(res.status).toBe(400);
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body.statusCode).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      for (const expectedKey of expectedKeySubstrings) {
        expect(body.message).toContain(expectedKey);
      }
      for (const forbiddenRaw of forbiddenRawSubstrings) {
        expect(body.message).not.toContain(forbiddenRaw);
      }
    };

    it('41, 42, 43, 44: rejects unknown category, non-dates, missing timezone, and date-only values with 400 and 0 DB reads', async () => {
      const { app, findSpy } = buildSpiedApp();

      for (const badCategory of ['music', 'workshop', 'concerts', '123']) {
        const res = await request(app)
          .get('/api/events/search')
          .query({ category: badCategory })
          .set('Authorization', `Bearer ${userToken}`);
        assertValidationFailure(res, ['category'], [badCategory]);
      }

      for (const badFrom of [
        'not-a-date',
        '2027-02-30T10:00:00Z',
        '2027-01-15T10:00:00',
        '2027-01-15T10:00:00 05:30',
        '2027-01-15',
      ]) {
        const fromRes = await request(app)
          .get('/api/events/search')
          .query({ from: badFrom })
          .set('Authorization', `Bearer ${userToken}`);
        assertValidationFailure(fromRes, ['from'], [badFrom]);

        const toRes = await request(app)
          .get('/api/events/search')
          .query({ to: badFrom })
          .set('Authorization', `Bearer ${userToken}`);
        assertValidationFailure(toRes, ['to'], [badFrom]);
      }

      expect(findSpy).toHaveBeenCalledTimes(0);
    });

    it('45 & 47: rejects from > to and minPrice > maxPrice with 400 (and allows equal bounds)', async () => {
      const { app, findSpy } = buildSpiedApp();

      const badRangeDate = await request(app)
        .get('/api/events/search')
        .query({
          from: '2027-06-02T00:00:00Z',
          to: '2027-06-01T00:00:00Z',
        })
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(badRangeDate, ['from'], ['2027-06-02', '2027-06-01']);

      const badRangePrice = await request(app)
        .get('/api/events/search')
        .query({
          minPrice: '5000',
          maxPrice: '1000',
        })
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(badRangePrice, ['minPrice'], ['5000', '1000']);

      expect(findSpy).toHaveBeenCalledTimes(0);

      const equalBoundsRes = await request(app)
        .get('/api/events/search')
        .query({
          from: '2027-06-01T00:00:00Z',
          to: '2027-06-01T00:00:00Z',
          minPrice: '5000',
          maxPrice: '5000',
        })
        .set('Authorization', `Bearer ${userToken}`);
      expect(equalBoundsRes.status).toBe(200);
      expect(findSpy).toHaveBeenCalledTimes(1);
    });

    it('46: rejects invalid minPrice and maxPrice (negative, decimal, abc, 1e3, empty, above max) with 400 and 0 DB reads', async () => {
      const { app, findSpy } = buildSpiedApp();

      for (const badPrice of ['-1', '10.5', 'abc', '1e3', '', '10000001', '99999999999999999999']) {
        const minRes = await request(app)
          .get('/api/events/search')
          .query({ minPrice: badPrice })
          .set('Authorization', `Bearer ${userToken}`);
        assertValidationFailure(minRes, ['minPrice'], badPrice ? [badPrice] : []);

        const maxRes = await request(app)
          .get('/api/events/search')
          .query({ maxPrice: badPrice })
          .set('Authorization', `Bearer ${userToken}`);
        assertValidationFailure(maxRes, ['maxPrice'], badPrice ? [badPrice] : []);
      }

      expect(findSpy).toHaveBeenCalledTimes(0);
    });

    it('48, 49, 50, 51: rejects unknown params, repeated params (arrays), empty values, and object-style params with 400 and 0 DB reads', async () => {
      const { app, findSpy } = buildSpiedApp();

      // 48: unknown params on /search and any query param on /api/events
      const sortSearchRes = await request(app)
        .get('/api/events/search?sort=desc')
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(sortSearchRes, ['sort'], ['desc']);

      const pageSearchRes = await request(app)
        .get('/api/events/search?page=2')
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(pageSearchRes, ['page']);

      const listWithQueryRes = await request(app)
        .get('/api/events?sort=desc')
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(listWithQueryRes, ['sort'], ['desc']);

      const listWithNameRes = await request(app)
        .get('/api/events?name=rock')
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(listWithNameRes, ['name'], ['rock']);

      // 49: repeated params
      const repeatedCatRes = await request(app)
        .get('/api/events/search?category=sports&category=concert')
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(repeatedCatRes, ['category'], ['sports', 'concert']);

      const repeatedNameRes = await request(app)
        .get('/api/events/search?name=alpha&name=beta')
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(repeatedNameRes, ['name'], ['alpha', 'beta']);

      // 50: empty & whitespace-only values
      for (const emptyUrl of [
        '/api/events/search?name=',
        '/api/events/search?name=%20%20%20',
        '/api/events/search?name',
        '/api/events/search?venue=',
        '/api/events/search?category=',
        '/api/events/search?from=',
        '/api/events/search?to=',
        '/api/events/search?minPrice=',
        '/api/events/search?maxPrice=',
      ]) {
        const res = await request(app).get(emptyUrl).set('Authorization', `Bearer ${userToken}`);
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).code).toBe('VALIDATION_ERROR');
      }

      // 51: object-style query parameter
      const objectStyleRes = await request(app)
        .get('/api/events/search?name[a]=RAW_OBJ_SECRET')
        .set('Authorization', `Bearer ${userToken}`);
      assertValidationFailure(objectStyleRes, ['name[a]'], ['RAW_OBJ_SECRET']);

      expect(findSpy).toHaveBeenCalledTimes(0);
    });

    it('52: 400 response names every failing parameter and never echoes raw input values back', async () => {
      const { app, findSpy } = buildSpiedApp();
      const sentinelName = 'RAW_NAME_' + 'X'.repeat(130);
      const sentinelCat = 'RAW_CAT_SECRET_999';
      const sentinelFrom = 'RAW_DATE_SECRET_999';
      const sentinelPrice = 'RAW_PRICE_SECRET_999';
      const sentinelUnknown = 'RAW_UNKNOWN_SECRET_999';

      const res = await request(app)
        .get('/api/events/search')
        .query({
          name: sentinelName,
          category: sentinelCat,
          from: sentinelFrom,
          minPrice: sentinelPrice,
          extraParam: sentinelUnknown,
        })
        .set('Authorization', `Bearer ${userToken}`);

      assertValidationFailure(
        res,
        ['name', 'category', 'from', 'minPrice', 'extraParam'],
        [sentinelName, sentinelCat, sentinelFrom, sentinelPrice, sentinelUnknown],
      );
      expect(findSpy).toHaveBeenCalledTimes(0);
    });
  });

  describe('Group F — Authentication and route precedence', () => {
    const assertUnauthorized = (res: { status: number; body: unknown }): void => {
      const body = res.body as ErrorBody;
      expect(res.status).toBe(401);
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    };

    it('53 & 54: rejects missing, invalid, malformed, expired (via Clock), and revoked tokens with 401 on both endpoints', async () => {
      const app = buildApp({ writeRepo: eventRepository });

      // 53: no token
      assertUnauthorized(await request(app).get('/api/events'));
      assertUnauthorized(await request(app).get('/api/events/search?name=rock'));

      // 54: wrong-secret and malformed tokens
      const wrongSecretToken = new JwtTokenService({
        secret: 'wrong-secret',
        expiresIn: '1h',
        clock,
      }).sign({ sub: '550e8400-e29b-41d4-a716-446655440002', role: 'USER' });

      for (const badToken of [wrongSecretToken, 'not-a-jwt']) {
        assertUnauthorized(
          await request(app).get('/api/events').set('Authorization', `Bearer ${badToken}`),
        );
        assertUnauthorized(
          await request(app).get('/api/events/search').set('Authorization', `Bearer ${badToken}`),
        );
      }

      // 54: revoked (logged-out) token
      await tokenRevocationStore.revoke(
        hashAuthToken(userToken),
        new Date(currentNow.getTime() + 3600_000),
      );
      assertUnauthorized(
        await request(app).get('/api/events').set('Authorization', `Bearer ${userToken}`),
      );
      assertUnauthorized(
        await request(app).get('/api/events/search').set('Authorization', `Bearer ${userToken}`),
      );

      // 54: expired token via Clock (advance past 1h exp)
      currentNow = new Date('2026-12-12T12:00:00.000Z');
      assertUnauthorized(
        await request(app).get('/api/events').set('Authorization', `Bearer ${adminToken}`),
      );
      assertUnauthorized(
        await request(app).get('/api/events/search').set('Authorization', `Bearer ${adminToken}`),
      );
    });

    it('55: invalid query parameters with no token return 401, not 400 (auth before validation)', async () => {
      const findSpy = jest.fn(eventRepository.find.bind(eventRepository));
      const app = buildApp({
        queryRepo: { find: findSpy },
        writeRepo: eventRepository,
      });

      assertUnauthorized(await request(app).get('/api/events?sort=desc'));
      assertUnauthorized(
        await request(app).get('/api/events/search?minPrice=abc&sort=desc&from=not-a-date'),
      );
      expect(findSpy).toHaveBeenCalledTimes(0);
    });

    it('56: /api/events/search is not captured by /:id routes when M4 and M5 routes are mounted together', async () => {
      const created = await eventRepository.create({
        code: 'SEARCH-ROUTE-1',
        name: 'Route Precedence Concert',
        venue: 'Main Hall',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 5000,
        seatsAvailable: 10,
      });

      const app = buildApp({ writeRepo: eventRepository });

      const searchRes = await request(app)
        .get('/api/events/search')
        .query({ name: 'Precedence' })
        .set('Authorization', `Bearer ${userToken}`);

      expect(searchRes.status).toBe(200);
      expect((searchRes.body as EventListSuccessBody).events.map((e) => e.id)).toEqual([
        created.id,
      ]);
    });

    it('57: other HTTP methods on listing/search paths never reach search and return the M1 error shape', async () => {
      const findSpy = jest.fn(eventRepository.find.bind(eventRepository));
      const app = buildApp({
        queryRepo: { find: findSpy },
        writeRepo: eventRepository,
      });

      const assertM1ErrorShape = (
        res: { status: number; body: unknown },
        expectedStatus: number,
      ) => {
        const body = res.body as ErrorBody;
        expect(res.status).toBe(expectedStatus);
        expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(body.statusCode).toBe(expectedStatus);
        expect(body.message.length).toBeGreaterThan(0);
      };

      assertM1ErrorShape(
        await request(app).post('/api/events/search').set('Authorization', `Bearer ${adminToken}`),
        404,
      );
      assertM1ErrorShape(
        await request(app).put('/api/events').set('Authorization', `Bearer ${adminToken}`),
        404,
      );
      assertM1ErrorShape(
        await request(app).delete('/api/events').set('Authorization', `Bearer ${adminToken}`),
        404,
      );

      // PUT/DELETE /api/events/search hit M4 /:id admin routes (never search)
      assertM1ErrorShape(await request(app).put('/api/events/search'), 401);
      assertM1ErrorShape(
        await request(app)
          .put('/api/events/search')
          .set('Authorization', `Bearer ${userToken}`)
          .send({ venue: 'New' }),
        403,
      );
      assertM1ErrorShape(
        await request(app)
          .put('/api/events/search')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ venue: 'New' }),
        400,
      );
      assertM1ErrorShape(
        await request(app)
          .delete('/api/events/search')
          .set('Authorization', `Bearer ${adminToken}`),
        400,
      );

      expect(findSpy).toHaveBeenCalledTimes(0);
    });

    it('bootstrapServer mounts GET /api/events and GET /api/events/search cleanly', async () => {
      let capturedApp: Express | undefined;
      const baseServer = http.createServer();
      const fakeServer = Object.assign(baseServer, {
        close: (cb?: (err?: Error) => void) => {
          cb?.();
          return fakeServer;
        },
      });

      const { shutdown } = await bootstrapServer({
        rawEnv: {
          NODE_ENV: 'test',
          PORT: '3000',
          DATABASE_URL: databaseUrl,
          JWT_SECRET: 'bootstrap-query-secret',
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

        await eventRepository.create({
          code: 'BOOT-QUERY-1',
          name: 'Bootstrap Query Event',
          venue: 'Main Hall',
          category: 'conference',
          startsAt: new Date('2029-01-15T12:00:00.000Z'),
          priceInPaise: 5000,
          seatsAvailable: 10,
        });

        const bootUserToken = new JwtTokenService({
          secret: 'bootstrap-query-secret',
          expiresIn: '1h',
        }).sign({
          sub: '550e8400-e29b-41d4-a716-446655440099',
          role: 'USER',
        });

        const listRes = await request(capturedApp)
          .get('/api/events')
          .set('Authorization', `Bearer ${bootUserToken}`);
        expect(listRes.status).toBe(200);
        expect((listRes.body as EventListSuccessBody).events.map((e) => e.code)).toContain(
          'BOOT-QUERY-1',
        );

        const searchRes = await request(capturedApp)
          .get('/api/events/search')
          .query({ name: 'Bootstrap', category: 'CONFERENCE' })
          .set('Authorization', `Bearer ${bootUserToken}`);
        expect(searchRes.status).toBe(200);
        expect((searchRes.body as EventListSuccessBody).events.map((e) => e.code)).toEqual([
          'BOOT-QUERY-1',
        ]);
      } finally {
        await shutdown();
      }
    });
  });

  describe('Group H — Scale timing observation', () => {
    it('68: stays responsive on a seeded set of 2,500 events and records elapsed timings', async () => {
      const totalSeeded = 2500;
      const baseTime = new Date('2027-01-01T00:00:00.000Z').getTime();
      const categories = ['concert', 'conference', 'sports', 'theatre'] as const;
      const rows = Array.from({ length: totalSeeded }, (_, idx) => ({
        code: `SCALE-${idx + 1}`,
        name: `Scale Event ${idx + 1}`,
        venue: `Venue ${idx % 20}`,
        category: categories[idx % categories.length] ?? 'concert',
        startsAt: new Date(baseTime + idx * 60_000),
        priceInPaise: (idx % 100) * 1000,
        seatsAvailable: 50,
      }));
      await prisma.event.createMany({ data: rows });

      const app = buildApp();

      const listStart = performance.now();
      const listRes = await request(app)
        .get('/api/events')
        .set('Authorization', `Bearer ${userToken}`);
      const listElapsedMs = Math.round((performance.now() - listStart) * 100) / 100;

      expect(listRes.status).toBe(200);
      expect((listRes.body as EventListSuccessBody).events).toHaveLength(MAX_EVENT_QUERY_LIMIT);
      expect((listRes.body as EventListSuccessBody).truncated).toBe(true);

      const searchStart = performance.now();
      const searchRes = await request(app)
        .get('/api/events/search')
        .query({ category: 'concert', minPrice: '1000', maxPrice: '50000' })
        .set('Authorization', `Bearer ${userToken}`);
      const searchElapsedMs = Math.round((performance.now() - searchStart) * 100) / 100;

      expect(searchRes.status).toBe(200);
      expect((searchRes.body as EventListSuccessBody).events.length).toBeGreaterThan(0);

      console.info(
        `M5 seeded ${totalSeeded} events benchmark: GET /api/events=${listElapsedMs}ms, GET /api/events/search=${searchElapsedMs}ms`,
      );
    });
  });
});
