import { Router, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { MAX_TICKETS_PER_BOOKING } from '../src/bookings/bookingSchemas';
import { BookingsService, type BookTicketsInput } from '../src/bookings/bookingsService';
import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../src/errors/AppError';
import {
  BookingUserNotFoundError,
  EventHasBookingsError,
  EventNotFoundError,
  EventStartedError,
  InsufficientSeatsError,
  SeatAlreadyTakenError,
  SoldOutError,
} from '../src/errors/domainErrors';
import type {
  BookingRepository,
  BookingWithEvent,
  CreateBookingRepositoryInput,
} from '../src/repositories/bookingRepository';
import type { Clock } from '../src/utils/clock';

const VALID_USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const OTHER_USER_ID = '550e8400-e29b-41d4-a716-446655440099';
const VALID_EVENT_ID = '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab';

const makeBooking = (overrides: Partial<BookingWithEvent> = {}): BookingWithEvent => ({
  id: '9f1c2d3e-4a5b-4c6d-8e9f-0123456789ab',
  userId: VALID_USER_ID,
  eventId: VALID_EVENT_ID,
  tickets: 2,
  seats: [],
  totalInPaise: 500000,
  status: 'CONFIRMED',
  bookedAt: new Date('2026-12-12T10:00:00.000Z'),
  createdAt: new Date('2026-12-12T10:00:00.000Z'),
  event: {
    name: 'Summer Music Festival',
    startsAt: new Date('2027-06-15T18:00:00.000Z'),
  },
  ...overrides,
});

describe('BookingsService unit tests (fake repository and fake Clock, no DB, no HTTP)', () => {
  const createFakeRepo = () => {
    const bookTickets = jest
      .fn<Promise<BookingWithEvent>, [CreateBookingRepositoryInput]>()
      .mockResolvedValue(makeBooking());

    const repo: BookingRepository = {
      bookTickets,
    };

    return {
      repo,
      mocks: { bookTickets },
    };
  };

  it('64: passes userId from the caller argument, never from the request body', async () => {
    const { repo, mocks } = createFakeRepo();
    const fixedNow = new Date('2026-12-12T10:00:00.000Z');
    const clock: Clock = { now: () => fixedNow };
    const service = new BookingsService({ bookingRepository: repo, clock });

    const smuggledInput = {
      tickets: 2,
      userId: OTHER_USER_ID,
    } as unknown as BookTicketsInput;

    const result = await service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, smuggledInput);

    expect(mocks.bookTickets).toHaveBeenCalledTimes(1);
    expect(mocks.bookTickets).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      eventId: VALID_EVENT_ID,
      tickets: 2,
      bookedAt: fixedNow,
    });
    expect(mocks.bookTickets.mock.calls[0]?.[0].userId).not.toBe(OTHER_USER_ID);
    expect(result.userId).toBe(VALID_USER_ID);
  });

  it('65: uses the injected Clock for the started-event rule and for bookedAt', async () => {
    const { repo, mocks } = createFakeRepo();
    let currentNow = new Date('2026-12-12T10:00:00.000Z');
    const clock: Clock = { now: () => currentNow };
    const service = new BookingsService({ bookingRepository: repo, clock });

    await service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 3 });
    expect(mocks.bookTickets).toHaveBeenLastCalledWith({
      userId: VALID_USER_ID,
      eventId: VALID_EVENT_ID,
      tickets: 3,
      bookedAt: new Date('2026-12-12T10:00:00.000Z'),
    });

    currentNow = new Date('2027-06-15T18:00:00.000Z');
    await service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 1 });
    expect(mocks.bookTickets).toHaveBeenLastCalledWith({
      userId: VALID_USER_ID,
      eventId: VALID_EVENT_ID,
      tickets: 1,
      bookedAt: new Date('2027-06-15T18:00:00.000Z'),
    });
  });

  it('66: maps each domain error correctly and rethrows unexpected errors untouched', async () => {
    const { repo, mocks } = createFakeRepo();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new BookingsService({ bookingRepository: repo, clock });

    mocks.bookTickets.mockRejectedValueOnce(new EventNotFoundError(VALID_EVENT_ID));
    await expect(
      service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 1 }),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Event not found',
    });

    mocks.bookTickets.mockRejectedValueOnce(new EventNotFoundError(VALID_EVENT_ID));
    await expect(
      service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 1 }),
    ).rejects.toBeInstanceOf(NotFoundError);

    mocks.bookTickets.mockRejectedValueOnce(new EventStartedError(VALID_EVENT_ID));
    const startedPromise = service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 1 });
    await expect(startedPromise).rejects.toBeInstanceOf(ConflictError);
    await expect(startedPromise).rejects.toMatchObject({
      statusCode: 409,
      code: 'EVENT_ALREADY_STARTED',
      message: 'Cannot book tickets for an event that has already started',
    });

    mocks.bookTickets.mockRejectedValueOnce(new InsufficientSeatsError(VALID_EVENT_ID));
    const insufficientPromise = service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 5 });
    await expect(insufficientPromise).rejects.toBeInstanceOf(ConflictError);
    await expect(insufficientPromise).rejects.toMatchObject({
      statusCode: 409,
      code: 'INSUFFICIENT_SEATS',
      message: 'Not enough seats available for this booking',
    });

    mocks.bookTickets.mockRejectedValueOnce(new SoldOutError(VALID_EVENT_ID));
    const soldOutPromise = service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 1 });
    await expect(soldOutPromise).rejects.toBeInstanceOf(ConflictError);
    await expect(soldOutPromise).rejects.toMatchObject({
      statusCode: 409,
      code: 'SOLD_OUT',
      message: 'Event is sold out',
    });

    mocks.bookTickets.mockRejectedValueOnce(new SeatAlreadyTakenError(VALID_EVENT_ID));
    const seatTakenPromise = service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, {
      tickets: 1,
      seats: ['A1'],
    });
    await expect(seatTakenPromise).rejects.toBeInstanceOf(ConflictError);
    await expect(seatTakenPromise).rejects.toMatchObject({
      statusCode: 409,
      code: 'SEAT_ALREADY_TAKEN',
      message: 'One or more selected seats are already taken',
    });

    mocks.bookTickets.mockRejectedValueOnce(new BookingUserNotFoundError(VALID_USER_ID));
    const userNotFoundPromise = service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 1 });
    await expect(userNotFoundPromise).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(userNotFoundPromise).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });

    const unexpected = new Error('Socket timeout');
    mocks.bookTickets.mockRejectedValueOnce(unexpected);
    await expect(service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 1 })).rejects.toBe(
      unexpected,
    );
  });

  it('67: never calls the repository when validation fails', async () => {
    const { repo, mocks } = createFakeRepo();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new BookingsService({ bookingRepository: repo, clock });

    for (const invalidTickets of [
      0,
      -1,
      1.5,
      MAX_TICKETS_PER_BOOKING + 1,
      1e21,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      await expect(
        service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: invalidTickets }),
      ).rejects.toBeInstanceOf(ValidationError);
    }

    for (const badEventId of ['', '   ', 'not-a-uuid']) {
      await expect(
        service.bookTickets(VALID_USER_ID, badEventId, { tickets: 2 }),
      ).rejects.toBeInstanceOf(ValidationError);
    }

    for (const badUserId of ['', '   ']) {
      await expect(
        service.bookTickets(badUserId, VALID_EVENT_ID, { tickets: 2 }),
      ).rejects.toBeInstanceOf(UnauthorizedError);
    }

    expect(mocks.bookTickets).not.toHaveBeenCalled();
  });

  it('M11: normalizes seats and rejects invalid seat payloads before repository calls', async () => {
    const { repo, mocks } = createFakeRepo();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new BookingsService({ bookingRepository: repo, clock });

    await service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, {
      tickets: 2,
      seats: ['a1', 'B12'],
    });
    expect(mocks.bookTickets).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      eventId: VALID_EVENT_ID,
      tickets: 2,
      seats: ['A1', 'B12'],
      bookedAt: new Date('2026-12-12T10:00:00.000Z'),
    });

    mocks.bookTickets.mockClear();
    for (const invalid of [
      { tickets: 2, seats: ['A1'] },
      { tickets: 2, seats: ['a1', 'A1'] },
      { tickets: 1, seats: ['A0'] },
    ]) {
      await expect(
        service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, invalid),
      ).rejects.toBeInstanceOf(ValidationError);
    }
    expect(mocks.bookTickets).not.toHaveBeenCalled();
  });

  it('68: service never reads seats before updating them (interface exposes only bookTickets)', async () => {
    const { repo, mocks } = createFakeRepo();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new BookingsService({ bookingRepository: repo, clock });

    expect(Object.keys(repo)).toEqual(['bookTickets']);
    await service.bookTickets(VALID_USER_ID, VALID_EVENT_ID, { tickets: 2 });
    expect(mocks.bookTickets).toHaveBeenCalledTimes(1);
  });

  it('errorHandler maps all M7 domain errors directly to { statusCode, code, message }', async () => {
    const testRouter = Router();
    testRouter.get('/event-not-found', (_req: Request, _res: Response, next: NextFunction) => {
      next(new EventNotFoundError(VALID_EVENT_ID));
    });
    testRouter.get('/event-started', (_req: Request, _res: Response, next: NextFunction) => {
      next(new EventStartedError(VALID_EVENT_ID));
    });
    testRouter.get('/insufficient-seats', (_req: Request, _res: Response, next: NextFunction) => {
      next(new InsufficientSeatsError(VALID_EVENT_ID));
    });
    testRouter.get('/sold-out', (_req: Request, _res: Response, next: NextFunction) => {
      next(new SoldOutError(VALID_EVENT_ID));
    });
    testRouter.get('/event-has-bookings', (_req: Request, _res: Response, next: NextFunction) => {
      next(new EventHasBookingsError(VALID_EVENT_ID));
    });
    testRouter.get('/booking-user-missing', (_req: Request, _res: Response, next: NextFunction) => {
      next(new BookingUserNotFoundError(VALID_USER_ID));
    });

    const app = createApp({
      db: { ping: async () => undefined },
      clock: { now: () => new Date('2026-12-12T10:00:00.000Z') },
      testRouter,
    });

    const expectations: Array<[string, number, string, string]> = [
      ['/api/_test/event-not-found', 404, 'NOT_FOUND', 'Event not found'],
      [
        '/api/_test/event-started',
        409,
        'EVENT_ALREADY_STARTED',
        'Cannot book tickets for an event that has already started',
      ],
      [
        '/api/_test/insufficient-seats',
        409,
        'INSUFFICIENT_SEATS',
        'Not enough seats available for this booking',
      ],
      ['/api/_test/sold-out', 409, 'SOLD_OUT', 'Event is sold out'],
      [
        '/api/_test/event-has-bookings',
        409,
        'EVENT_HAS_BOOKINGS',
        'Cannot delete an event with existing bookings',
      ],
      ['/api/_test/booking-user-missing', 401, 'UNAUTHORIZED', 'Unauthorized'],
    ];

    for (const [path, statusCode, code, message] of expectations) {
      const res = await request(app).get(path);
      expect(res.status).toBe(statusCode);
      expect(Object.keys(res.body as Record<string, unknown>).sort()).toEqual([
        'code',
        'message',
        'statusCode',
      ]);
      expect(res.body).toEqual({ statusCode, code, message });
    }
  });
});
