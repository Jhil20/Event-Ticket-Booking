import { Router, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { AppError } from '../src/errors/AppError';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

describe('Central error middleware', () => {
  const buildTestApp = () => {
    const testRouter = Router();

    testRouter.get('/app-error', (_req: Request, _res: Response, next: NextFunction) => {
      next(new AppError(422, 'DOMAIN_CONFLICT', 'Resource state invalid'));
    });

    testRouter.get('/sync-error', () => {
      throw new Error('SECRET_DB_PASSWORD_LEAK');
    });

    testRouter.get('/async-error', async () => {
      await Promise.resolve();
      throw new Error('INTERNAL_SQL_STACK_TRACE_LEAK');
    });

    testRouter.get('/non-error-throw', () => {
      throw 'SECRET_STRING_THROW';
    });

    return createApp({
      db: { ping: async () => undefined },
      clock: { now: () => new Date('2026-12-11T10:00:00.000Z') },
      testRouter,
    });
  };

  it('formats AppError instances into { statusCode, code, message }', async () => {
    const app = buildTestApp();

    const response = await request(app).get('/api/_test/app-error');
    const body = response.body as ErrorBody;

    expect(response.status).toBe(422);
    expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(body).toEqual({
      statusCode: 422,
      code: 'DOMAIN_CONFLICT',
      message: 'Resource state invalid',
    });
  });

  it('unexpected errors return 500 without internal details', async () => {
    const app = buildTestApp();

    for (const path of [
      '/api/_test/sync-error',
      '/api/_test/async-error',
      '/api/_test/non-error-throw',
    ]) {
      const response = await request(app).get(path);
      const body = response.body as ErrorBody;

      expect(response.status).toBe(500);
      expect(response.headers['content-type']).toMatch(/application\/json/);
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(response.text).not.toContain('SECRET');
      expect(response.text).not.toContain('INTERNAL_SQL_STACK_TRACE_LEAK');
      expect(response.text).not.toContain('stack');
    }
  });
});
