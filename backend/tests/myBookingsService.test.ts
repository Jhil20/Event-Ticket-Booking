import { Router, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { MAX_BOOKING_QUERY_LIMIT } from '../src/bookings/bookingConstants';
import { BookingsService } from '../src/bookings/bookingsService';
import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../src/errors/AppError';
import {
  AlreadyCancelledError,
  BookingNotFoundError,
  EventStartedError,
} from '../src/errors/domainErrors';
import type {
  BookingListQuery,
  BookingListResult,
  BookingOperationsRepository,
  BookingRepository,
  BookingWithEventSummary,
  CancelBookingRepositoryInput,
} from '../src/repositories/bookingRepository';
import type { Clock } from '../src/utils/clock';

const VALID_USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const VALID_BOOKING_ID = '9f1c2d3e-4a5b-4c6d-8e9f-0123456789ab';
const VALID_EVENT_ID = '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab';

const makeBookingSummary = (
  overrides: Partial<BookingWithEventSummary> = {},
): BookingWithEventSummary => ({
  id: VALID_BOOKING_ID,
  tickets: 2,
  seats: [],
  totalInPaise: 500000,
  status: 'CONFIRMED',
  bookedAt: new Date('2026-12-12T10:00:00.000Z'),
  cancelledAt: null,
  event: {
    id: VALID_EVENT_ID,
    code: 'SUMMER-2027',
    name: 'Summer Music Festival',
    venue: 'NSCI Dome, Mumbai',
    startsAt: new Date('2027-06-15T18:00:00.000Z'),
  },
  ...overrides,
});

describe('M8 BookingsService unit tests (fake repository and fake Clock, no DB, no HTTP)', () => {
  const createFakeRepos = () => {
    const bookTickets = jest.fn();
    const findByUserId = jest
      .fn<Promise<BookingListResult>, [BookingListQuery]>()
      .mockResolvedValue({ bookings: [], truncated: false });
    const cancelBooking = jest
      .fn<Promise<BookingWithEventSummary>, [CancelBookingRepositoryInput]>()
      .mockResolvedValue(
        makeBookingSummary({
          status: 'CANCELLED',
          cancelledAt: new Date('2026-12-12T10:30:00.000Z'),
        }),
      );

    const bookingRepository: BookingRepository = { bookTickets };
    const bookingOperationsRepository: BookingOperationsRepository = {
      findByUserId,
      cancelBooking,
    };

    return {
      bookingRepository,
      bookingOperationsRepository,
      mocks: { bookTickets, findByUserId, cancelBooking },
    };
  };

  it('68: passes userId from caller to listMyBookings and cancelBooking, never from request', async () => {
    const { bookingRepository, bookingOperationsRepository, mocks } = createFakeRepos();
    const fixedNow = new Date('2026-12-12T10:30:00.000Z');
    const clock: Clock = { now: () => fixedNow };
    const service = new BookingsService({
      bookingRepository,
      bookingOperationsRepository,
      clock,
    });

    await service.listMyBookings(VALID_USER_ID);
    expect(mocks.findByUserId).toHaveBeenCalledTimes(1);
    expect(mocks.findByUserId).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      limit: MAX_BOOKING_QUERY_LIMIT,
    });

    await service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID);
    expect(mocks.cancelBooking).toHaveBeenCalledTimes(1);
    expect(mocks.cancelBooking).toHaveBeenCalledWith({
      bookingId: VALID_BOOKING_ID,
      userId: VALID_USER_ID,
      cancelledAt: fixedNow,
    });
  });

  it('69: computes canCancel using the injected Clock for list and cancel', async () => {
    const { bookingRepository, bookingOperationsRepository, mocks } = createFakeRepos();
    const eventStartsAt = new Date('2027-06-15T18:00:00.000Z');
    let currentNow = new Date(eventStartsAt.getTime() - 1);
    const clock: Clock = { now: () => currentNow };
    const service = new BookingsService({
      bookingRepository,
      bookingOperationsRepository,
      clock,
    });

    mocks.findByUserId.mockResolvedValue({
      bookings: [
        makeBookingSummary({
          id: '11111111-1111-4111-8111-111111111111',
          status: 'CONFIRMED',
          event: {
            id: VALID_EVENT_ID,
            code: 'FUTURE-1MS',
            name: 'Future Show',
            venue: 'Hall A',
            startsAt: eventStartsAt,
          },
        }),
        makeBookingSummary({
          id: '22222222-2222-4222-8222-222222222222',
          status: 'CANCELLED',
          cancelledAt: new Date('2026-12-12T10:05:00.000Z'),
          event: {
            id: VALID_EVENT_ID,
            code: 'FUTURE-1MS',
            name: 'Future Show',
            venue: 'Hall A',
            startsAt: eventStartsAt,
          },
        }),
      ],
      truncated: true,
    });

    // 1ms before event start: CONFIRMED -> canCancel true, CANCELLED -> canCancel false
    const beforeStart = await service.listMyBookings(VALID_USER_ID);
    expect(beforeStart.limit).toBe(MAX_BOOKING_QUERY_LIMIT);
    expect(beforeStart.truncated).toBe(true);
    expect(beforeStart.bookings[0]?.canCancel).toBe(true);
    expect(beforeStart.bookings[1]?.canCancel).toBe(false);

    // At exact event start (===): CONFIRMED -> canCancel false
    currentNow = new Date(eventStartsAt.getTime());
    const atExactStart = await service.listMyBookings(VALID_USER_ID);
    expect(atExactStart.bookings[0]?.canCancel).toBe(false);
    expect(atExactStart.bookings[1]?.canCancel).toBe(false);

    // After event start: CONFIRMED -> canCancel false
    currentNow = new Date(eventStartsAt.getTime() + 1000);
    const afterStart = await service.listMyBookings(VALID_USER_ID);
    expect(afterStart.bookings[0]?.canCancel).toBe(false);

    // Cancelled response always has canCancel false
    currentNow = new Date('2026-12-12T10:30:00.000Z');
    const cancelled = await service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID);
    expect(cancelled.canCancel).toBe(false);
  });

  it('70: uses the injected Clock for cancelledAt and the started-event rule', async () => {
    const { bookingRepository, bookingOperationsRepository, mocks } = createFakeRepos();
    let currentNow = new Date('2026-12-12T11:00:00.000Z');
    const clock: Clock = { now: () => currentNow };
    const service = new BookingsService({
      bookingRepository,
      bookingOperationsRepository,
      clock,
    });

    await service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID);
    expect(mocks.cancelBooking).toHaveBeenLastCalledWith({
      bookingId: VALID_BOOKING_ID,
      userId: VALID_USER_ID,
      cancelledAt: new Date('2026-12-12T11:00:00.000Z'),
    });

    currentNow = new Date('2027-06-15T18:00:00.000Z');
    await service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID);
    expect(mocks.cancelBooking).toHaveBeenLastCalledWith({
      bookingId: VALID_BOOKING_ID,
      userId: VALID_USER_ID,
      cancelledAt: new Date('2027-06-15T18:00:00.000Z'),
    });
  });

  it('71: maps each M8 domain error correctly and rethrows unexpected errors untouched', async () => {
    const { bookingRepository, bookingOperationsRepository, mocks } = createFakeRepos();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new BookingsService({
      bookingRepository,
      bookingOperationsRepository,
      clock,
    });

    mocks.cancelBooking.mockRejectedValueOnce(new BookingNotFoundError(VALID_BOOKING_ID));
    const notFoundPromise = service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID);
    await expect(notFoundPromise).rejects.toBeInstanceOf(NotFoundError);
    await expect(notFoundPromise).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Booking not found',
    });

    mocks.cancelBooking.mockRejectedValueOnce(new AlreadyCancelledError(VALID_BOOKING_ID));
    const alreadyCancelledPromise = service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID);
    await expect(alreadyCancelledPromise).rejects.toBeInstanceOf(ConflictError);
    await expect(alreadyCancelledPromise).rejects.toMatchObject({
      statusCode: 409,
      code: 'ALREADY_CANCELLED',
      message: 'Booking is already cancelled',
    });

    mocks.cancelBooking.mockRejectedValueOnce(
      new EventStartedError(
        VALID_EVENT_ID,
        'Cannot cancel a booking for an event that has already started',
      ),
    );
    const startedPromise = service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID);
    await expect(startedPromise).rejects.toBeInstanceOf(ConflictError);
    await expect(startedPromise).rejects.toMatchObject({
      statusCode: 409,
      code: 'EVENT_ALREADY_STARTED',
      message: 'Cannot cancel a booking for an event that has already started',
    });

    const unexpected = new Error('Connection reset');
    mocks.cancelBooking.mockRejectedValueOnce(unexpected);
    await expect(service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID)).rejects.toBe(unexpected);
  });

  it('72: never calls the repository when booking ID validation or userId validation fails', async () => {
    const { bookingRepository, bookingOperationsRepository, mocks } = createFakeRepos();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new BookingsService({
      bookingRepository,
      bookingOperationsRepository,
      clock,
    });

    for (const badBookingId of [
      '',
      '   ',
      'not-a-uuid',
      '-1',
      '0',
      '99999999999999999999999999',
      '00000000-0000-0000-0000-00000000000g',
    ]) {
      await expect(service.cancelBooking(VALID_USER_ID, badBookingId)).rejects.toBeInstanceOf(
        ValidationError,
      );
    }

    for (const badUserId of ['', '   ']) {
      await expect(service.cancelBooking(badUserId, VALID_BOOKING_ID)).rejects.toBeInstanceOf(
        UnauthorizedError,
      );
      await expect(service.listMyBookings(badUserId)).rejects.toBeInstanceOf(UnauthorizedError);
    }

    expect(mocks.findByUserId).not.toHaveBeenCalled();
    expect(mocks.cancelBooking).not.toHaveBeenCalled();
    expect(mocks.bookTickets).not.toHaveBeenCalled();
  });

  it('73: service never reads booking status before updating it', async () => {
    const { bookingRepository, bookingOperationsRepository, mocks } = createFakeRepos();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new BookingsService({
      bookingRepository,
      bookingOperationsRepository,
      clock,
    });

    await service.cancelBooking(VALID_USER_ID, VALID_BOOKING_ID);
    expect(mocks.findByUserId).not.toHaveBeenCalled();
    expect(mocks.cancelBooking).toHaveBeenCalledTimes(1);
  });

  it('errorHandler maps M8 domain errors directly to { statusCode, code, message }', async () => {
    const testRouter = Router();
    testRouter.get('/booking-not-found', (_req: Request, _res: Response, next: NextFunction) => {
      next(new BookingNotFoundError(VALID_BOOKING_ID));
    });
    testRouter.get('/already-cancelled', (_req: Request, _res: Response, next: NextFunction) => {
      next(new AlreadyCancelledError(VALID_BOOKING_ID));
    });
    testRouter.get('/cancel-event-started', (_req: Request, _res: Response, next: NextFunction) => {
      next(
        new EventStartedError(
          VALID_EVENT_ID,
          'Cannot cancel a booking for an event that has already started',
        ),
      );
    });

    const app = createApp({
      db: { ping: async () => undefined },
      clock: { now: () => new Date('2026-12-12T10:00:00.000Z') },
      testRouter,
    });

    const expectations: Array<[string, number, string, string]> = [
      ['/api/_test/booking-not-found', 404, 'NOT_FOUND', 'Booking not found'],
      ['/api/_test/already-cancelled', 409, 'ALREADY_CANCELLED', 'Booking is already cancelled'],
      [
        '/api/_test/cancel-event-started',
        409,
        'EVENT_ALREADY_STARTED',
        'Cannot cancel a booking for an event that has already started',
      ],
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
