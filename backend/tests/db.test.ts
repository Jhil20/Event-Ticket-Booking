import request from 'supertest';
import { createApp } from '../src/app';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import type { Clock } from '../src/utils/clock';

interface HealthBody {
  status: string;
  database: string;
  timestamp: string;
}

describe('PostgreSQL integration via Prisma', () => {
  const fixedClock: Clock = {
    now: () => new Date('2026-12-11T10:30:00.000Z'),
  };

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('the app can query the test database via GET /api/health', async () => {
    const app = createApp({
      db: createDatabaseClient(prisma),
      clock: fixedClock,
    });

    const response = await request(app).get('/api/health');
    const body = response.body as HealthBody;

    expect(response.status).toBe(200);
    expect(body).toEqual({
      status: 'ok',
      database: 'up',
      timestamp: '2026-12-11T10:30:00.000Z',
    });
  });
});
