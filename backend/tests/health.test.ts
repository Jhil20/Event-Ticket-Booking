import { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import type { DatabaseClient } from '../src/db/prisma';
import type { Clock } from '../src/utils/clock';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

interface HealthBody {
  status: string;
  database: string;
  timestamp: string;
}

describe('API skeleton health and 404 routing', () => {
  const fixedDate = new Date('2026-12-11T10:00:00.000Z');
  const fixedClock: Clock = {
    now: () => fixedDate,
  };

  const createStubDb = (shouldFail = false): DatabaseClient => ({
    ping: async () => {
      if (shouldFail) {
        throw new Error('Internal PostgreSQL connection refused at 127.0.0.1:5432');
      }
    },
  });

  it('GET /api/health returns 200 with status, database up, and clock timestamp', async () => {
    const pingMock = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    const app = createApp({
      db: { ping: pingMock },
      clock: fixedClock,
    });

    const response = await request(app).get('/api/health');
    const body = response.body as HealthBody;

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(pingMock).toHaveBeenCalledTimes(1);
    expect(body).toEqual({
      status: 'ok',
      database: 'up',
      timestamp: '2026-12-11T10:00:00.000Z',
    });
  });

  it('GET /api/health returns 500 without leaking DB error details when ping fails', async () => {
    const app = createApp({
      db: createStubDb(true),
      clock: fixedClock,
    });

    const response = await request(app).get('/api/health');
    const body = response.body as ErrorBody;

    expect(response.status).toBe(500);
    expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(body).toEqual({
      statusCode: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
    });
    expect(response.text).not.toContain('PostgreSQL');
    expect(response.text).not.toContain('5432');
  });

  it('unknown routes return 404 in the unified error shape', async () => {
    const app = createApp({
      db: createStubDb(),
      clock: fixedClock,
    });

    for (const path of ['/api/unknown-route', '/unknown-route', '/health']) {
      const response = await request(app).get(path);
      const body = response.body as ErrorBody;

      expect(response.status).toBe(404);
      expect(response.headers['content-type']).toMatch(/application\/json/);
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body.statusCode).toBe(404);
      expect(body.code).toBe('NOT_FOUND');
      expect(typeof body.message).toBe('string');
      expect(body.message.length).toBeGreaterThan(0);
    }
  });

  it('returns 400 in the error shape when request body contains malformed JSON', async () => {
    const testRouter = Router();
    testRouter.post('/echo', (_req: Request, res: Response) => {
      res.status(200).json({ ok: true });
    });

    const app = createApp({
      db: createStubDb(),
      clock: fixedClock,
      testRouter,
    });

    const response = await request(app)
      .post('/api/_test/echo')
      .set('Content-Type', 'application/json')
      .send('{invalid-json');
    const body = response.body as ErrorBody;

    expect(response.status).toBe(400);
    expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(body).toEqual({
      statusCode: 400,
      code: 'INVALID_JSON',
      message: 'Invalid JSON payload',
    });
  });
});
