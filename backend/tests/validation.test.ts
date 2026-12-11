import { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app';
import { validateBody } from '../src/middleware/validate';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

describe('Zod validation middleware', () => {
  const strictSchema = z.strictObject({
    name: z.string().trim().min(1),
    quantity: z.number().int().positive(),
  });

  const plainObjectSchema = z.object({
    title: z.string().min(1),
  });

  const buildTestApp = () => {
    const testRouter = Router();

    testRouter.post(
      '/validate-strict',
      validateBody(strictSchema),
      (req: Request, res: Response) => {
        res.status(200).json({ data: req.body });
      },
    );

    testRouter.post(
      '/validate-plain',
      validateBody(plainObjectSchema),
      (req: Request, res: Response) => {
        res.status(200).json({ data: req.body });
      },
    );

    return createApp({
      db: { ping: async () => undefined },
      clock: { now: () => new Date('2026-12-11T10:00:00.000Z') },
      testRouter,
    });
  };

  it('accepts valid payloads and passes parsed/trimmed data to handler', async () => {
    const app = buildTestApp();

    const response = await request(app)
      .post('/api/_test/validate-strict')
      .send({ name: '  Concert  ', quantity: 2 });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      data: { name: 'Concert', quantity: 2 },
    });
  });

  it('invalid body returns 400 in the unified error shape', async () => {
    const app = buildTestApp();

    const missingFieldRes = await request(app)
      .post('/api/_test/validate-strict')
      .send({ name: 'Concert' });
    const missingBody = missingFieldRes.body as ErrorBody;

    expect(missingFieldRes.status).toBe(400);
    expect(Object.keys(missingBody).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(missingBody.statusCode).toBe(400);
    expect(missingBody.code).toBe('VALIDATION_ERROR');
    expect(missingBody.message.length).toBeGreaterThan(0);

    const wrongTypeRes = await request(app)
      .post('/api/_test/validate-strict')
      .send({ name: '', quantity: -5 });
    const wrongTypeBody = wrongTypeRes.body as ErrorBody;

    expect(wrongTypeRes.status).toBe(400);
    expect(Object.keys(wrongTypeBody).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(wrongTypeBody.statusCode).toBe(400);
    expect(wrongTypeBody.code).toBe('VALIDATION_ERROR');

    const emptyBodyRes = await request(app).post('/api/_test/validate-strict');
    expect(emptyBodyRes.status).toBe(400);
    expect((emptyBodyRes.body as ErrorBody).code).toBe('VALIDATION_ERROR');
  });

  it('rejects unknown fields for both z.strictObject and plain z.object schemas', async () => {
    const app = buildTestApp();

    const strictRes = await request(app)
      .post('/api/_test/validate-strict')
      .send({ name: 'Concert', quantity: 2, extraField: 'unexpected' });
    const strictBody = strictRes.body as ErrorBody;

    expect(strictRes.status).toBe(400);
    expect(Object.keys(strictBody).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(strictBody.statusCode).toBe(400);
    expect(strictBody.code).toBe('VALIDATION_ERROR');
    expect(strictBody.message).toContain('extraField');

    const plainRes = await request(app)
      .post('/api/_test/validate-plain')
      .send({ title: 'Show', rogueKey: 123 });
    const plainBody = plainRes.body as ErrorBody;

    expect(plainRes.status).toBe(400);
    expect(Object.keys(plainBody).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(plainBody.statusCode).toBe(400);
    expect(plainBody.code).toBe('VALIDATION_ERROR');
    expect(plainBody.message).toContain('rogueKey');
  });
});
