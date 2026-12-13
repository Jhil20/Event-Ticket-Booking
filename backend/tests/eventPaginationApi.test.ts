import http from 'node:http';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { ValidationError } from '../src/errors/AppError';
import {
  buildPaginatedEventQuery,
  DEFAULT_PAGINATION_LIMIT,
  DEFAULT_PAGINATION_PAGE,
  MAX_PAGINATION_LIMIT,
} from '../src/events/eventQueryBuilder';
import { paginatedEventsQuerySchema } from '../src/events/eventQuerySchemas';
import { EventQueryService } from '../src/events/eventQueryService';
import type {
  EventQueryRepository,
  PaginatedEventQueryRepository,
} from '../src/repositories/eventRepository';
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

interface PaginatedEventsResponseBody {
  events: PublicEventJson[];
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
  stats: {
    totalEvents: number;
    onSaleCount: number;
    soldOutCount: number;
    totalSeatsAvailable: number;
  };
}

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

describe('M13 Backend Event Pagination (GET /api/events/paginated)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const eventRepository = new PrismaEventRepository(prisma);
  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);
  const jwtSecret = 'm13-event-pagination-jwt-secret';

  let currentNow = new Date('2026-12-12T10:00:00.000Z');
  const clock: Clock = { now: () => currentNow };

  const tokenService = new JwtTokenService({
    secret: jwtSecret,
    expiresIn: '1h',
    clock,
  });

  const buildApp = (options: { paginatedRepo?: PaginatedEventQueryRepository } = {}) => {
    const queryRepo: EventQueryRepository = eventRepository;
    const eventQueryService = new EventQueryService({
      eventRepository: queryRepo,
      paginatedRepository: options.paginatedRepo ?? eventRepository,
      clock,
    });
    return createApp({
      db: createDatabaseClient(prisma),
      clock,
      tokenVerifier: tokenService,
      tokenRevocationStore,
      eventQueryService,
    });
  };

  let adminToken: string;
  let userToken: string;

  beforeEach(async () => {
    currentNow = new Date('2026-12-12T10:00:00.000Z');
    await prisma.booking.deleteMany();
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
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.revokedToken.deleteMany();
    await prisma.$disconnect();
  });

  describe('Schema & Pure Query Builder Unit Tests', () => {
    it('validates pagination defaults and rejects invalid page, limit, status, arrays, objects, and unknown keys', () => {
      const defaults = paginatedEventsQuerySchema.safeParse({});
      expect(defaults.success).toBe(true);

      const validFull = paginatedEventsQuerySchema.safeParse({
        page: '2',
        limit: '12',
        q: '  neon  ',
        status: 'ON-SALE',
        category: 'CONCERT',
        minPrice: '1000',
        maxPrice: '5000',
      });
      expect(validFull.success).toBe(true);

      for (const badQuery of [
        { page: '0' },
        { page: '-1' },
        { page: 'abc' },
        { page: '1.5' },
        { limit: '0' },
        { limit: String(MAX_PAGINATION_LIMIT + 1) },
        { limit: 'ten' },
        { status: 'draft' },
        { q: '   ' },
        { page: ['1', '2'] },
        { extra: 'nope' },
      ]) {
        expect(paginatedEventsQuerySchema.safeParse(badQuery).success).toBe(false);
      }

      const rawProbe = paginatedEventsQuerySchema.safeParse({
        limit: 'RAW_LIMIT_PROBE',
        status: 'RAW_STATUS_PROBE',
      });
      expect(rawProbe.success).toBe(false);
      if (!rawProbe.success) {
        const message = rawProbe.error.issues.map((i) => i.message).join('; ');
        expect(message).not.toContain('RAW_LIMIT_PROBE');
        expect(message).not.toContain('RAW_STATUS_PROBE');
      }
    });

    it('buildPaginatedEventQuery applies defaults and normalizes filters purely from Clock', () => {
      const query = buildPaginatedEventQuery(
        {
          q: '  Rock Arena  ',
          category: ' Sports ',
          status: 'sold-out',
        },
        clock,
      );

      expect(query.page).toBe(DEFAULT_PAGINATION_PAGE);
      expect(query.limit).toBe(DEFAULT_PAGINATION_LIMIT);
      expect(query.startsAfter).toEqual(currentNow);
      expect(query.searchContains).toBe('Rock Arena');
      expect(query.category).toBe('sports');
      expect(query.availabilityStatus).toBe('sold-out');
      expect(query.orderBy).toEqual([
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ]);
    });

    it('EventQueryService.findUpcomingPaginated validates bounds before hitting repository', async () => {
      const findPaginatedSpy = jest.fn();
      const service = new EventQueryService({
        eventRepository,
        paginatedRepository: { findPaginated: findPaginatedSpy },
        clock,
      });

      await expect(service.findUpcomingPaginated({ page: 0 })).rejects.toThrow(ValidationError);
      await expect(
        service.findUpcomingPaginated({ limit: MAX_PAGINATION_LIMIT + 1 }),
      ).rejects.toThrow(ValidationError);
      await expect(service.findUpcomingPaginated({ q: '   ' })).rejects.toThrow(ValidationError);
      expect(findPaginatedSpy).not.toHaveBeenCalled();
    });
  });

  describe('HTTP + PostgreSQL Integration Tests', () => {
    it('paginates upcoming events deterministically from PostgreSQL and computes accurate stats', async () => {
      // Past & exact-now events should be excluded from both events and stats
      await eventRepository.create({
        code: 'PAST-001',
        name: 'Past Event',
        venue: 'Old Hall',
        category: 'concert',
        startsAt: new Date(currentNow.getTime() - 1000),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });
      await eventRepository.create({
        code: 'NOW-001',
        name: 'Exact Now Event',
        venue: 'Now Hall',
        category: 'concert',
        startsAt: new Date(currentNow.getTime()),
        priceInPaise: 1000,
        seatsAvailable: 10,
      });

      const baseMs = new Date('2027-03-01T10:00:00.000Z').getTime();
      for (let i = 1; i <= 14; i += 1) {
        const created = await eventRepository.create({
          code: `ENC-${String(i).padStart(6, '0')}`,
          name: `Paginated Show ${String(i).padStart(2, '0')}`,
          venue: i % 2 === 0 ? 'Riverfront Arena' : 'Metro Hall',
          category: i % 2 === 0 ? 'concert' : 'theatre',
          startsAt: new Date(baseMs + i * 3600_000),
          priceInPaise: i * 10000,
          seatsAvailable: 10,
        });
        if (i <= 2) {
          await eventRepository.decrementSeats(created.id, 10);
        }
      }

      const app = buildApp();

      const page1Res = await request(app)
        .get('/api/events/paginated')
        .query({ page: '1', limit: '6' })
        .set('Authorization', `Bearer ${userToken}`);
      expect(page1Res.status).toBe(200);
      const page1 = page1Res.body as PaginatedEventsResponseBody;

      expect(page1.events).toHaveLength(6);
      expect(page1.events.map((e) => e.code)).toEqual([
        'ENC-000001',
        'ENC-000002',
        'ENC-000003',
        'ENC-000004',
        'ENC-000005',
        'ENC-000006',
      ]);
      expect(page1.pagination).toEqual({
        page: 1,
        limit: 6,
        totalItems: 14,
        totalPages: 3,
        hasNextPage: true,
        hasPreviousPage: false,
      });
      expect(page1.stats).toEqual({
        totalEvents: 14,
        onSaleCount: 12,
        soldOutCount: 2,
        totalSeatsAvailable: 120,
      });
      expect(Object.keys(page1.events[0] ?? {}).sort()).toEqual([
        'category',
        'code',
        'id',
        'name',
        'priceInPaise',
        'seatsAvailable',
        'startsAt',
        'venue',
      ]);

      const page3Res = await request(app)
        .get('/api/events/paginated')
        .query({ page: '3', limit: '6' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(page3Res.status).toBe(200);
      const page3 = page3Res.body as PaginatedEventsResponseBody;
      expect(page3.events.map((e) => e.code)).toEqual(['ENC-000013', 'ENC-000014']);
      expect(page3.pagination).toEqual({
        page: 3,
        limit: 6,
        totalItems: 14,
        totalPages: 3,
        hasNextPage: false,
        hasPreviousPage: true,
      });

      const outOfRangeRes = await request(app)
        .get('/api/events/paginated')
        .query({ page: '9', limit: '6' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(outOfRangeRes.status).toBe(200);
      const outOfRange = outOfRangeRes.body as PaginatedEventsResponseBody;
      expect(outOfRange.events).toEqual([]);
      expect(outOfRange.pagination).toEqual({
        page: 9,
        limit: 6,
        totalItems: 14,
        totalPages: 3,
        hasNextPage: false,
        hasPreviousPage: true,
      });
    });

    it('supports unified q literal search across name, code, venue, plus status, category, date, and price filters', async () => {
      const target = await eventRepository.create({
        code: 'ENC-998877',
        name: 'Jazz 100% Live',
        venue: 'Blue_Note\\Hall',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 150000,
        seatsAvailable: 25,
      });
      const soldOutTarget = await eventRepository.create({
        code: 'ENC-445566',
        name: 'Jazz Acoustic',
        venue: 'Riverfront',
        category: 'concert',
        startsAt: new Date('2027-06-20T18:00:00.000Z'),
        priceInPaise: 120000,
        seatsAvailable: 5,
      });
      await eventRepository.decrementSeats(soldOutTarget.id, 5);
      await eventRepository.create({
        code: 'ENC-112233',
        name: 'Jazz Plain',
        venue: 'Simple Hall',
        category: 'theatre',
        startsAt: new Date('2027-06-25T18:00:00.000Z'),
        priceInPaise: 90000,
        seatsAvailable: 10,
      });

      const app = buildApp();

      // Search by code via q
      const byCodeRes = await request(app)
        .get('/api/events/paginated')
        .query({ q: '998877' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect(byCodeRes.status).toBe(200);
      expect((byCodeRes.body as PaginatedEventsResponseBody).events.map((e) => e.id)).toEqual([
        target.id,
      ]);

      // Literal % and _ in q do not act as SQL wildcards
      const pctRes = await request(app)
        .get('/api/events/paginated')
        .query({ q: '%' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect((pctRes.body as PaginatedEventsResponseBody).events.map((e) => e.id)).toEqual([
        target.id,
      ]);

      const underscoreRes = await request(app)
        .get('/api/events/paginated')
        .query({ q: '_' })
        .set('Authorization', `Bearer ${adminToken}`);
      expect((underscoreRes.body as PaginatedEventsResponseBody).events.map((e) => e.id)).toEqual([
        target.id,
      ]);

      // Status filter keeps global stats accurate
      const soldOutRes = await request(app)
        .get('/api/events/paginated')
        .query({ status: 'sold-out', category: 'concert' })
        .set('Authorization', `Bearer ${adminToken}`);
      const soldOutBody = soldOutRes.body as PaginatedEventsResponseBody;
      expect(soldOutBody.events.map((e) => e.id)).toEqual([soldOutTarget.id]);
      expect(soldOutBody.pagination.totalItems).toBe(1);
      expect(soldOutBody.stats).toEqual({
        totalEvents: 3,
        onSaleCount: 2,
        soldOutCount: 1,
        totalSeatsAvailable: 35,
      });
    });

    it('enforces 401 before 400 and hides DB errors behind generic 500', async () => {
      const failingRepo: PaginatedEventQueryRepository = {
        findPaginated: async () => {
          throw new Error('SELECT * FROM "events" WHERE secret=leak');
        },
      };
      const failingApp = buildApp({ paginatedRepo: failingRepo });

      const unauth = await request(failingApp).get('/api/events/paginated?page=0');
      expect(unauth.status).toBe(401);

      const badQuery = await request(failingApp)
        .get('/api/events/paginated?page=0&limit=999')
        .set('Authorization', `Bearer ${userToken}`);
      expect(badQuery.status).toBe(400);
      expect((badQuery.body as ErrorBody).code).toBe('VALIDATION_ERROR');

      const dbFail = await request(failingApp)
        .get('/api/events/paginated')
        .set('Authorization', `Bearer ${userToken}`);
      expect(dbFail.status).toBe(500);
      expect(dbFail.body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(dbFail.text).not.toContain('SELECT');
    });

    it('bootstrapServer mounts GET /api/events/paginated cleanly', async () => {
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
          JWT_SECRET: 'bootstrap-paginated-secret',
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
          code: 'BOOT-PG-1',
          name: 'Bootstrap Paginated Show',
          venue: 'Main Hall',
          category: 'concert',
          startsAt: new Date('2029-02-01T12:00:00.000Z'),
          priceInPaise: 5000,
          seatsAvailable: 10,
        });

        const token = new JwtTokenService({
          secret: 'bootstrap-paginated-secret',
          expiresIn: '1h',
        }).sign({
          sub: '550e8400-e29b-41d4-a716-446655440099',
          role: 'USER',
        });

        const res = await request(capturedApp)
          .get('/api/events/paginated')
          .query({ page: '1', limit: '6' })
          .set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        const body = res.body as PaginatedEventsResponseBody;
        expect(body.events.map((e) => e.code)).toEqual(['BOOT-PG-1']);
        expect(body.pagination.totalItems).toBe(1);
      } finally {
        await shutdown();
      }
    });
  });
});
