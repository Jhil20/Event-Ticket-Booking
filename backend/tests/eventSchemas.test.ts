import { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import {
  EVENT_CATEGORIES,
  MAX_EVENT_CODE_LENGTH,
  MAX_EVENT_NAME_LENGTH,
  MAX_EVENT_VENUE_LENGTH,
  MAX_PRICE_IN_PAISE,
  MAX_SEATS_AVAILABLE,
  createEventSchema,
  eventIdParamSchema,
  updateEventSchema,
} from '../src/events/eventSchemas';
import { validateBody, validateParams } from '../src/middleware/validate';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

const VALID_CREATE_PAYLOAD = {
  code: '  summer-fest-2027 ',
  name: '  Summer Music Festival  ',
  venue: '  NSCI Dome, Mumbai  ',
  category: 'concert' as const,
  startsAt: '2027-06-15T23:30:00+05:30',
  priceInPaise: 250000,
  seatsAvailable: 500,
};

describe('Event Zod schemas and validateParams/validateBody', () => {
  it('createEventSchema normalizes code, name, venue and parses startsAt timezone to UTC Date', () => {
    const result = createEventSchema.safeParse(VALID_CREATE_PAYLOAD);
    expect(result.success).toBe(true);
    if (!result.success) return;

    expect(result.data).toEqual({
      code: 'SUMMER-FEST-2027',
      name: 'Summer Music Festival',
      venue: 'NSCI Dome, Mumbai',
      category: 'concert',
      startsAt: new Date('2027-06-15T18:00:00.000Z'),
      priceInPaise: 250000,
      seatsAvailable: 500,
    });
  });

  it('accepts all four allowed categories and boundary lengths/numbers', () => {
    for (const category of EVENT_CATEGORIES) {
      const res = createEventSchema.safeParse({
        code: 'A'.repeat(MAX_EVENT_CODE_LENGTH),
        name: 'N'.repeat(MAX_EVENT_NAME_LENGTH),
        venue: 'V'.repeat(MAX_EVENT_VENUE_LENGTH),
        category,
        startsAt: '2027-06-15T18:00:00Z',
        priceInPaise: 0,
        seatsAvailable: 1,
      });
      expect(res.success).toBe(true);
    }

    const maxNumericRes = createEventSchema.safeParse({
      code: 'MAX-1',
      name: 'Max Event',
      venue: 'Main Arena',
      category: 'sports',
      startsAt: '2027-06-15T18:00:00.123Z',
      priceInPaise: MAX_PRICE_IN_PAISE,
      seatsAvailable: MAX_SEATS_AVAILABLE,
    });
    expect(maxNumericRes.success).toBe(true);
  });

  it('rejects missing fields, blank fields, illegal characters, out-of-range numbers, and invalid dates without echoing raw input', () => {
    const sentinel = 'RAW_SENTINEL_VALUE_999';
    const invalidResult = createEventSchema.safeParse({
      code: 'EV_01 ' + sentinel,
      name: '   ',
      venue: 'V'.repeat(MAX_EVENT_VENUE_LENGTH + 1),
      category: sentinel,
      startsAt: '2027-02-30T10:00:00Z',
      priceInPaise: -1,
      seatsAvailable: 0,
    });

    expect(invalidResult.success).toBe(false);
    if (invalidResult.success) return;

    const paths = invalidResult.error.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(
      expect.arrayContaining([
        'code',
        'name',
        'venue',
        'category',
        'startsAt',
        'priceInPaise',
        'seatsAvailable',
      ]),
    );
    const messages = invalidResult.error.issues.map((i) => i.message).join('; ');
    expect(messages).not.toContain(sentinel);
    expect(messages).not.toContain('2027-02-30T10:00:00Z');
  });

  it('updateEventSchema rejects empty object and seatsAvailable/id/createdAt/updatedAt', () => {
    expect(updateEventSchema.safeParse({}).success).toBe(false);
    expect(updateEventSchema.safeParse({ seatsAvailable: 10 }).success).toBe(false);
    expect(
      updateEventSchema.safeParse({ id: '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab' }).success,
    ).toBe(false);
    expect(updateEventSchema.safeParse({ createdAt: '2027-01-01T00:00:00Z' }).success).toBe(false);
    expect(updateEventSchema.safeParse({ updatedAt: '2027-01-01T00:00:00Z' }).success).toBe(false);

    const partialRes = updateEventSchema.safeParse({ venue: '  New Hall  ' });
    expect(partialRes.success).toBe(true);
    if (partialRes.success) {
      expect(partialRes.data).toEqual({ venue: 'New Hall' });
    }
  });

  it('validateParams accepts valid UUID and rejects malformed :id with 400 VALIDATION_ERROR without echoing raw id', async () => {
    const testRouter = Router();
    testRouter.put(
      '/events/:id',
      validateParams(eventIdParamSchema),
      validateBody(updateEventSchema),
      (req: Request, res: Response) => {
        res.status(200).json({ id: req.params.id, body: req.body });
      },
    );

    const app = createApp({
      db: { ping: async () => undefined },
      clock: { now: () => new Date('2026-12-12T10:00:00.000Z') },
      testRouter,
    });

    const badRes = await request(app)
      .put('/api/_test/events/BAD_RAW_ID_XYZ')
      .send({ venue: 'New Hall' });
    const badBody = badRes.body as ErrorBody;
    expect(badRes.status).toBe(400);
    expect(badBody.code).toBe('VALIDATION_ERROR');
    expect(badBody.message).toContain('id');
    expect(badBody.message).not.toContain('BAD_RAW_ID_XYZ');

    const okRes = await request(app)
      .put('/api/_test/events/8a4f2c10-6b3e-4d1a-9f5c-1234567890ab')
      .send({ venue: 'New Hall' });
    expect(okRes.status).toBe(200);
  });
});
