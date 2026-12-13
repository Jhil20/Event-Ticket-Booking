import { Prisma, PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/db/prisma';
import { MAX_BOOKING_QUERY_LIMIT } from '../src/bookings/bookingConstants';
import {
  bookingIdParamSchema,
  cancelBookingBodySchema,
  emptyBookingQuerySchema,
} from '../src/bookings/bookingSchemas';
import {
  AlreadyCancelledError,
  BookingNotFoundError,
  EventStartedError,
} from '../src/errors/domainErrors';
import { PrismaBookingRepository } from '../src/repositories/prismaBookingRepository';

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const OTHER_USER_ID = '550e8400-e29b-41d4-a716-446655440099';
const EVENT_ID = '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab';
const BOOKING_ID = '9f1c2d3e-4a5b-4c6d-8e9f-0123456789ab';

describe('M8 Booking schemas unit tests', () => {
  it('validates UUID booking IDs and rejects malformed, numeric, negative, or huge IDs', () => {
    expect(bookingIdParamSchema.safeParse({ id: BOOKING_ID }).success).toBe(true);

    for (const badId of [
      '',
      'not-a-uuid',
      '-1',
      '0',
      '123',
      '99999999999999999999999999',
      '00000000-0000-0000-0000-00000000000g',
    ]) {
      const parsed = bookingIdParamSchema.safeParse({ id: badId });
      expect(parsed.success).toBe(false);
    }

    const extraKey = bookingIdParamSchema.safeParse({ id: BOOKING_ID, extra: '1' });
    expect(extraKey.success).toBe(false);
  });

  it('allows absent or empty {} cancel body and rejects extra keys, arrays, primitives, or query keys', () => {
    expect(cancelBookingBodySchema.safeParse(undefined).success).toBe(true);
    expect(cancelBookingBodySchema.safeParse({}).success).toBe(true);

    for (const badBody of [
      null,
      'str',
      123,
      [],
      [1],
      { userId: OTHER_USER_ID },
      { tickets: 1 },
      { extra: true },
    ]) {
      expect(cancelBookingBodySchema.safeParse(badBody).success).toBe(false);
    }

    expect(emptyBookingQuerySchema.safeParse({}).success).toBe(true);
    expect(emptyBookingQuerySchema.safeParse({ userId: OTHER_USER_ID }).success).toBe(false);
    expect(emptyBookingQuerySchema.safeParse({ page: '1' }).success).toBe(false);
    expect(MAX_BOOKING_QUERY_LIMIT).toBe(500);
  });
});

describe('M8 PrismaBookingRepository unit tests (fake PrismaClient, no DB)', () => {
  const bookedAt = new Date('2026-12-12T10:00:00.000Z');
  const cancelledAt = new Date('2026-12-12T10:30:00.000Z');
  const eventStartsAt = new Date('2027-06-15T18:00:00.000Z');

  it('74, 75, 76: uses conditional booking.update (user, CONFIRMED, start rule) and increments event seats from updated row inside one $transaction with zero pre-reads', async () => {
    const updatedBookingRow = {
      id: BOOKING_ID,
      userId: USER_ID,
      eventId: EVENT_ID,
      tickets: 4,
      seats: [] as string[],
      totalInPaise: 1000000,
      status: 'CANCELLED' as const,
      bookedAt,
      cancelledAt,
    };
    const updatedEventRow = {
      id: EVENT_ID,
      code: 'SUMMER-2027',
      name: 'Summer Music Festival',
      venue: 'NSCI Dome, Mumbai',
      startsAt: eventStartsAt,
    };

    const bookingUpdateMock = jest.fn().mockResolvedValue(updatedBookingRow);
    const bookingFindUniqueMock = jest.fn();
    const bookingSeatDeleteManyMock = jest.fn().mockResolvedValue({ count: 0 });
    const eventUpdateMock = jest.fn().mockResolvedValue(updatedEventRow);

    const txClient = {
      booking: {
        update: bookingUpdateMock,
        findUnique: bookingFindUniqueMock,
      },
      bookingSeat: {
        deleteMany: bookingSeatDeleteManyMock,
      },
      event: {
        update: eventUpdateMock,
      },
    };

    const transactionMock = jest.fn(async (callback: (tx: typeof txClient) => Promise<unknown>) =>
      callback(txClient),
    );

    const mockPrisma = {
      $transaction: transactionMock,
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(mockPrisma);
    const result = await repo.cancelBooking({
      bookingId: BOOKING_ID,
      userId: USER_ID,
      cancelledAt,
    });

    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(bookingFindUniqueMock).not.toHaveBeenCalled();

    expect(bookingUpdateMock).toHaveBeenCalledTimes(1);
    expect(bookingUpdateMock).toHaveBeenCalledWith({
      where: {
        id: BOOKING_ID,
        userId: USER_ID,
        status: 'CONFIRMED',
        event: {
          startsAt: { gt: cancelledAt },
        },
      },
      data: {
        status: 'CANCELLED',
        cancelledAt,
      },
      select: {
        id: true,
        userId: true,
        eventId: true,
        tickets: true,
        seats: true,
        totalInPaise: true,
        status: true,
        bookedAt: true,
        cancelledAt: true,
      },
    });

    expect(bookingUpdateMock.mock.invocationCallOrder[0]).toBeLessThan(
      bookingSeatDeleteManyMock.mock.invocationCallOrder[0] ?? 0,
    );
    expect(bookingSeatDeleteManyMock).toHaveBeenCalledTimes(1);
    expect(bookingSeatDeleteManyMock).toHaveBeenCalledWith({
      where: { bookingId: BOOKING_ID },
    });
    expect(bookingSeatDeleteManyMock.mock.invocationCallOrder[0]).toBeLessThan(
      eventUpdateMock.mock.invocationCallOrder[0] ?? 0,
    );

    expect(eventUpdateMock).toHaveBeenCalledTimes(1);
    expect(eventUpdateMock).toHaveBeenCalledWith({
      where: { id: EVENT_ID },
      data: {
        seatsAvailable: { increment: 4 },
      },
      select: {
        id: true,
        code: true,
        name: true,
        venue: true,
        startsAt: true,
      },
    });

    expect(result).toEqual({
      id: BOOKING_ID,
      tickets: 4,
      seats: [],
      totalInPaise: 1000000,
      status: 'CANCELLED',
      bookedAt,
      cancelledAt,
      event: updatedEventRow,
    });
  });

  it('76b: on P2025 (0 rows updated), never touches event.update and classifies missing, non-owner (even cancelled/started), already cancelled, and started event', async () => {
    const p2025 = new Prisma.PrismaClientKnownRequestError('Record to update not found.', {
      code: 'P2025',
      clientVersion: '6.19.3',
    });

    const bookingUpdateMock = jest.fn().mockRejectedValue(p2025);
    const bookingFindUniqueMock = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        userId: OTHER_USER_ID,
        status: 'CONFIRMED',
        event: { id: EVENT_ID, startsAt: eventStartsAt },
      })
      .mockResolvedValueOnce({
        userId: OTHER_USER_ID,
        status: 'CANCELLED',
        event: { id: EVENT_ID, startsAt: cancelledAt },
      })
      .mockResolvedValueOnce({
        userId: USER_ID,
        status: 'CANCELLED',
        event: { id: EVENT_ID, startsAt: eventStartsAt },
      })
      .mockResolvedValueOnce({
        userId: USER_ID,
        status: 'CONFIRMED',
        event: { id: EVENT_ID, startsAt: cancelledAt },
      })
      .mockResolvedValueOnce({
        userId: USER_ID,
        status: 'CONFIRMED',
        event: { id: EVENT_ID, startsAt: new Date(cancelledAt.getTime() - 1000) },
      });
    const eventUpdateMock = jest.fn();

    const txClient = {
      booking: { update: bookingUpdateMock, findUnique: bookingFindUniqueMock },
      event: { update: eventUpdateMock },
    };
    const mockPrisma = {
      $transaction: jest.fn(async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient)),
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(mockPrisma);

    // Missing -> BookingNotFoundError
    await expect(
      repo.cancelBooking({ bookingId: BOOKING_ID, userId: USER_ID, cancelledAt }),
    ).rejects.toBeInstanceOf(BookingNotFoundError);

    // Other user's confirmed -> BookingNotFoundError
    await expect(
      repo.cancelBooking({ bookingId: BOOKING_ID, userId: USER_ID, cancelledAt }),
    ).rejects.toBeInstanceOf(BookingNotFoundError);

    // Other user's cancelled/started -> still BookingNotFoundError (no status leak)
    await expect(
      repo.cancelBooking({ bookingId: BOOKING_ID, userId: USER_ID, cancelledAt }),
    ).rejects.toBeInstanceOf(BookingNotFoundError);

    // Own already cancelled -> AlreadyCancelledError
    await expect(
      repo.cancelBooking({ bookingId: BOOKING_ID, userId: USER_ID, cancelledAt }),
    ).rejects.toBeInstanceOf(AlreadyCancelledError);

    // Own confirmed event starting at exact now -> EventStartedError
    await expect(
      repo.cancelBooking({ bookingId: BOOKING_ID, userId: USER_ID, cancelledAt }),
    ).rejects.toBeInstanceOf(EventStartedError);

    // Own confirmed past event -> EventStartedError
    await expect(
      repo.cancelBooking({ bookingId: BOOKING_ID, userId: USER_ID, cancelledAt }),
    ).rejects.toBeInstanceOf(EventStartedError);

    expect(eventUpdateMock).not.toHaveBeenCalled();
  });

  it('77: rethrows every unknown error untouched in cancelBooking and findByUserId', async () => {
    const p1001 = new Prisma.PrismaClientKnownRequestError('Connection lost', {
      code: 'P1001',
      clientVersion: '6.19.3',
    });
    const genericError = new Error('Socket closed unexpectedly');

    const bookingUpdateMock = jest.fn().mockRejectedValueOnce(p1001).mockResolvedValue({
      id: BOOKING_ID,
      userId: USER_ID,
      eventId: EVENT_ID,
      tickets: 2,
      seats: [],
      totalInPaise: 500000,
      status: 'CANCELLED',
      bookedAt,
      cancelledAt,
    });
    const bookingSeatDeleteManyMock = jest.fn().mockResolvedValue({ count: 0 });
    const eventUpdateMock = jest.fn().mockRejectedValueOnce(genericError);
    const bookingFindManyMock = jest.fn().mockRejectedValueOnce(p1001);

    const txClient = {
      booking: { update: bookingUpdateMock, findUnique: jest.fn() },
      bookingSeat: { deleteMany: bookingSeatDeleteManyMock },
      event: { update: eventUpdateMock },
    };
    const mockPrisma = {
      $transaction: jest.fn(async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient)),
      booking: { findMany: bookingFindManyMock },
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(mockPrisma);

    await expect(
      repo.cancelBooking({ bookingId: BOOKING_ID, userId: USER_ID, cancelledAt }),
    ).rejects.toBe(p1001);
    await expect(
      repo.cancelBooking({ bookingId: BOOKING_ID, userId: USER_ID, cancelledAt }),
    ).rejects.toBe(genericError);
    await expect(repo.findByUserId({ userId: USER_ID, limit: 500 })).rejects.toBe(p1001);
  });

  it('78: findByUserId filters by userId in the query itself, orders newest-first with id tie-breaker, and applies take: limit + 1', async () => {
    const row1 = {
      id: '33333333-3333-4333-8333-333333333333',
      tickets: 2,
      seats: [] as string[],
      totalInPaise: 20000,
      status: 'CONFIRMED' as const,
      bookedAt: new Date('2026-12-12T12:00:00.000Z'),
      cancelledAt: null,
      event: {
        id: EVENT_ID,
        code: 'E1',
        name: 'Event 1',
        venue: 'Venue 1',
        startsAt: eventStartsAt,
      },
    };
    const row2 = {
      ...row1,
      id: '22222222-2222-4222-8222-222222222222',
    };
    const extraOverflowRow = {
      ...row1,
      id: '11111111-1111-4111-8111-111111111111',
    };

    const findManyMock = jest
      .fn()
      .mockResolvedValueOnce([row1, row2])
      .mockResolvedValueOnce([row1, row2, extraOverflowRow]);

    const mockPrisma = {
      booking: { findMany: findManyMock },
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(mockPrisma);

    const exact = await repo.findByUserId({ userId: USER_ID, limit: 2 });
    expect(findManyMock).toHaveBeenNthCalledWith(1, {
      where: { userId: USER_ID },
      orderBy: [{ bookedAt: 'desc' }, { id: 'desc' }],
      take: 3,
      select: {
        id: true,
        tickets: true,
        seats: true,
        totalInPaise: true,
        status: true,
        bookedAt: true,
        cancelledAt: true,
        event: {
          select: {
            id: true,
            code: true,
            name: true,
            venue: true,
            startsAt: true,
          },
        },
      },
    });
    expect(exact).toEqual({ bookings: [row1, row2], truncated: false });

    const truncated = await repo.findByUserId({ userId: USER_ID, limit: 2 });
    expect(truncated).toEqual({ bookings: [row1, row2], truncated: true });
  });
});

describe('M8 Group F — Atomicity & PostgreSQL wire-query verification', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB atomicity tests');
  }

  const prisma = createPrismaClient(databaseUrl);

  const seedBooking = async (seatsAvailable = 20, tickets = 4) => {
    const user = await prisma.user.create({
      data: {
        email: `atomicity-${Math.random().toString(36).slice(2)}@example.com`,
        passwordHash: '$2b$10$dummyhashvalueforintegrationtests123456789012345678',
        role: 'USER',
      },
    });
    const event = await prisma.event.create({
      data: {
        code: `ATOM-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
        name: 'Atomicity Event',
        venue: 'Atomicity Hall',
        category: 'concert',
        startsAt: new Date('2027-08-01T10:00:00.000Z'),
        priceInPaise: 25000,
        seatsAvailable: seatsAvailable - tickets,
      },
    });
    const booking = await prisma.booking.create({
      data: {
        userId: user.id,
        eventId: event.id,
        tickets,
        totalInPaise: tickets * 25000,
        status: 'CONFIRMED',
        bookedAt: new Date('2026-12-12T10:00:00.000Z'),
      },
    });
    return { user, event, booking };
  };

  beforeEach(async () => {
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await prisma.$disconnect();
  });

  it('executes conditional booking UPDATE and relative event seat increment in one transaction with zero standalone pre-read SELECT queries', async () => {
    const { user, event, booking } = await seedBooking(20, 4);
    const loggedPrisma = new PrismaClient({
      datasourceUrl: databaseUrl,
      log: [{ emit: 'event', level: 'query' }],
    });
    const queries: string[] = [];
    loggedPrisma.$on('query', (e) => {
      queries.push(e.query);
    });

    try {
      const repo = new PrismaBookingRepository(loggedPrisma);
      const cancelled = await repo.cancelBooking({
        bookingId: booking.id,
        userId: user.id,
        cancelledAt: new Date('2026-12-12T10:30:00.000Z'),
      });

      expect(cancelled.status).toBe('CANCELLED');
      expect(cancelled.tickets).toBe(4);
      expect((await prisma.event.findUnique({ where: { id: event.id } }))?.seatsAvailable).toBe(20);
      expect(queries.some((q) => /BEGIN/i.test(q))).toBe(true);
      expect(queries.some((q) => /COMMIT/i.test(q))).toBe(true);
      expect(queries.filter((q) => /^\s*SELECT\b/i.test(q))).toHaveLength(0);
      expect(queries.filter((q) => /UPDATE\s+"public"\."bookings"/i.test(q))).toHaveLength(1);
      expect(queries.filter((q) => /UPDATE\s+"public"\."events"/i.test(q))).toHaveLength(1);
    } finally {
      await loggedPrisma.$disconnect();
    }
  });

  it('47, 49: if seat increase fails after real SQL booking status change inside transaction, PostgreSQL rolls back status and cancelledAt completely', async () => {
    const { user, event, booking } = await seedBooking(20, 5);
    const forcedError = new Error('Forced seat increment failure mid-transaction');
    let sawCancelledInsideTx = false;

    const failingSeatUpdatePrisma = {
      $transaction: async <T>(
        fn: (tx: {
          booking: typeof prisma.booking;
          bookingSeat: typeof prisma.bookingSeat;
          event: { update: () => Promise<never> };
        }) => Promise<T>,
      ): Promise<T> =>
        prisma.$transaction(async (tx) => {
          const wrappedTx = {
            booking: tx.booking,
            bookingSeat: tx.bookingSeat,
            event: {
              update: async (): Promise<never> => {
                const inTxBooking = await tx.booking.findUnique({ where: { id: booking.id } });
                sawCancelledInsideTx =
                  inTxBooking?.status === 'CANCELLED' && inTxBooking.cancelledAt !== null;
                throw forcedError;
              },
            },
          };
          return fn(wrappedTx);
        }),
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(failingSeatUpdatePrisma);

    await expect(
      repo.cancelBooking({
        bookingId: booking.id,
        userId: user.id,
        cancelledAt: new Date('2026-12-12T10:30:00.000Z'),
      }),
    ).rejects.toBe(forcedError);

    expect(sawCancelledInsideTx).toBe(true);
    const afterBooking = await prisma.booking.findUnique({ where: { id: booking.id } });
    const afterEvent = await prisma.event.findUnique({ where: { id: event.id } });
    expect(afterBooking?.status).toBe('CONFIRMED');
    expect(afterBooking?.cancelledAt).toBeNull();
    expect(afterEvent?.seatsAvailable).toBe(15);
  });

  it('48: if conditional booking update affects 0 rows on PostgreSQL, event seats and updatedAt remain untouched', async () => {
    const { user, event, booking } = await seedBooking(20, 4);
    const eventBefore = await prisma.event.findUnique({ where: { id: event.id } });

    const repo = new PrismaBookingRepository(prisma);
    await expect(
      repo.cancelBooking({
        bookingId: booking.id,
        userId: '00000000-0000-4000-8000-000000000088',
        cancelledAt: new Date('2026-12-12T10:30:00.000Z'),
      }),
    ).rejects.toBeInstanceOf(BookingNotFoundError);

    // Triggering already-started path also leaves seats untouched
    await expect(
      repo.cancelBooking({
        bookingId: booking.id,
        userId: user.id,
        cancelledAt: new Date('2027-08-01T10:00:00.000Z'),
      }),
    ).rejects.toBeInstanceOf(EventStartedError);

    const eventAfter = await prisma.event.findUnique({ where: { id: event.id } });
    const bookingAfter = await prisma.booking.findUnique({ where: { id: booking.id } });
    expect(eventAfter).toEqual(eventBefore);
    expect(bookingAfter?.status).toBe('CONFIRMED');
    expect(bookingAfter?.cancelledAt).toBeNull();
  });
});
