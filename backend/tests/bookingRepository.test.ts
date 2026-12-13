import { Prisma, PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/db/prisma';
import {
  BookingUserNotFoundError,
  EventHasBookingsError,
  EventNotFoundError,
  EventStartedError,
  InsufficientSeatsError,
  SoldOutError,
} from '../src/errors/domainErrors';
import { PrismaBookingRepository } from '../src/repositories/prismaBookingRepository';
import { PrismaEventRepository } from '../src/repositories/prismaEventRepository';

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const EVENT_ID = '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab';
const BOOKING_ID = '9f1c2d3e-4a5b-4c6d-8e9f-0123456789ab';

describe('PrismaBookingRepository unit tests (fake PrismaClient, no DB)', () => {
  const bookedAt = new Date('2026-12-12T10:00:00.000Z');
  const eventStartsAt = new Date('2027-06-15T18:00:00.000Z');

  it('69, 70, 72: runs conditional relative update and booking insert in one $transaction, computes total from update result, with zero pre-reads', async () => {
    const updatedEventRow = {
      id: EVENT_ID,
      name: 'Summer Music Festival',
      startsAt: eventStartsAt,
      priceInPaise: 250000,
      seatsAvailable: 98,
    };
    const createdBookingRow = {
      id: BOOKING_ID,
      userId: USER_ID,
      eventId: EVENT_ID,
      tickets: 2,
      seats: [] as string[],
      totalInPaise: 500000,
      status: 'CONFIRMED' as const,
      bookedAt,
      createdAt: bookedAt,
    };

    const eventUpdateMock = jest.fn().mockResolvedValue(updatedEventRow);
    const eventFindUniqueMock = jest.fn();
    const bookingCreateMock = jest.fn().mockResolvedValue(createdBookingRow);

    const txClient = {
      event: {
        update: eventUpdateMock,
        findUnique: eventFindUniqueMock,
      },
      booking: {
        create: bookingCreateMock,
      },
    };

    const transactionMock = jest.fn(async (callback: (tx: typeof txClient) => Promise<unknown>) =>
      callback(txClient),
    );

    const mockPrisma = {
      $transaction: transactionMock,
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(mockPrisma);
    const result = await repo.bookTickets({
      userId: USER_ID,
      eventId: EVENT_ID,
      tickets: 2,
      bookedAt,
    });

    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(eventFindUniqueMock).not.toHaveBeenCalled();
    expect(eventUpdateMock).toHaveBeenCalledTimes(1);
    expect(eventUpdateMock).toHaveBeenCalledWith({
      where: {
        id: EVENT_ID,
        seatsAvailable: { gte: 2 },
        startsAt: { gt: bookedAt },
      },
      data: {
        seatsAvailable: { decrement: 2 },
      },
      select: {
        id: true,
        name: true,
        startsAt: true,
        priceInPaise: true,
        seatsAvailable: true,
      },
    });

    expect(eventUpdateMock.mock.invocationCallOrder[0]).toBeLessThan(
      bookingCreateMock.mock.invocationCallOrder[0] ?? 0,
    );

    expect(bookingCreateMock).toHaveBeenCalledTimes(1);
    expect(bookingCreateMock).toHaveBeenCalledWith({
      data: {
        userId: USER_ID,
        eventId: EVENT_ID,
        tickets: 2,
        seats: [],
        totalInPaise: 500000,
        status: 'CONFIRMED',
        bookedAt,
      },
    });

    expect(result).toEqual({
      ...createdBookingRow,
      event: {
        name: 'Summer Music Festival',
        startsAt: eventStartsAt,
      },
    });
  });

  it('45: when conditional update affects 0 rows (P2025), never calls booking.create and classifies EventNotFoundError, EventStartedError, SoldOutError, and InsufficientSeatsError inside the same transaction', async () => {
    const p2025 = new Prisma.PrismaClientKnownRequestError('Record to update not found.', {
      code: 'P2025',
      clientVersion: '6.19.3',
    });

    const eventUpdateMock = jest.fn().mockRejectedValue(p2025);
    const eventFindUniqueMock = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ startsAt: bookedAt, seatsAvailable: 0 })
      .mockResolvedValueOnce({ startsAt: new Date(bookedAt.getTime() - 1000), seatsAvailable: 50 })
      .mockResolvedValueOnce({ startsAt: eventStartsAt, seatsAvailable: 0 })
      .mockResolvedValueOnce({ startsAt: eventStartsAt, seatsAvailable: 1 })
      .mockResolvedValueOnce({ startsAt: eventStartsAt, seatsAvailable: 10 });
    const bookingCreateMock = jest.fn();

    const txClient = {
      event: { update: eventUpdateMock, findUnique: eventFindUniqueMock },
      booking: { create: bookingCreateMock },
    };

    const mockPrisma = {
      $transaction: jest.fn(async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient)),
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(mockPrisma);

    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBeInstanceOf(EventNotFoundError);

    // Started event at exact now (even with 0 seats) -> EventStartedError, not SoldOutError
    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBeInstanceOf(EventStartedError);

    // Past event with seats -> EventStartedError
    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBeInstanceOf(EventStartedError);

    // Upcoming with 0 seats -> SoldOutError
    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBeInstanceOf(SoldOutError);

    // Upcoming with 1 seat when 2 requested -> InsufficientSeatsError
    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBeInstanceOf(InsufficientSeatsError);

    // Concurrent add-seats fallback (>= 2 at diagnostic read after failed update) -> InsufficientSeatsError
    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBeInstanceOf(InsufficientSeatsError);

    expect(bookingCreateMock).not.toHaveBeenCalled();
  });

  it('71: rethrows every unknown error untouched and translates user FK P2003 to BookingUserNotFoundError', async () => {
    const p1001 = new Prisma.PrismaClientKnownRequestError('Connection lost', {
      code: 'P1001',
      clientVersion: '6.19.3',
    });
    const genericError = new Error('Unexpected database socket failure');
    const userFkError = new Prisma.PrismaClientKnownRequestError('Foreign key constraint failed', {
      code: 'P2003',
      clientVersion: '6.19.3',
      meta: { field_name: 'bookings_user_id_fkey (index)' },
    });
    const unrelatedFkError = new Prisma.PrismaClientKnownRequestError(
      'Foreign key constraint failed',
      {
        code: 'P2003',
        clientVersion: '6.19.3',
        meta: { field_name: 'some_other_fkey (index)' },
      },
    );

    const updatedEventRow = {
      id: EVENT_ID,
      name: 'Summer Music Festival',
      startsAt: eventStartsAt,
      priceInPaise: 250000,
      seatsAvailable: 98,
    };

    const eventUpdateMock = jest
      .fn()
      .mockRejectedValueOnce(p1001)
      .mockResolvedValue(updatedEventRow);
    const bookingCreateMock = jest
      .fn()
      .mockRejectedValueOnce(genericError)
      .mockRejectedValueOnce(userFkError)
      .mockRejectedValueOnce(unrelatedFkError);

    const txClient = {
      event: { update: eventUpdateMock, findUnique: jest.fn() },
      booking: { create: bookingCreateMock },
    };

    const mockPrisma = {
      $transaction: jest.fn(async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient)),
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(mockPrisma);

    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBe(p1001);

    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBe(genericError);

    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBeInstanceOf(BookingUserNotFoundError);

    await expect(
      repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: 2, bookedAt }),
    ).rejects.toBe(unrelatedFkError);

    for (const badTickets of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        repo.bookTickets({ userId: USER_ID, eventId: EVENT_ID, tickets: badTickets, bookedAt }),
      ).rejects.toThrow('tickets must be a positive safe integer');
    }
  });

  it('PrismaEventRepository.delete maps P2003 on bookings_event_id_fkey to EventHasBookingsError and rethrows others', async () => {
    const eventFkError = new Prisma.PrismaClientKnownRequestError(
      'Foreign key constraint violated on the constraint: `bookings_event_id_fkey`',
      {
        code: 'P2003',
        clientVersion: '6.19.3',
        meta: { constraint: 'bookings_event_id_fkey' },
      },
    );
    const otherError = new Error('DB timeout');

    const deleteMock = jest
      .fn()
      .mockRejectedValueOnce(eventFkError)
      .mockRejectedValueOnce(otherError);

    const mockPrisma = {
      event: { delete: deleteMock },
    } as unknown as PrismaClient;

    const eventRepo = new PrismaEventRepository(mockPrisma);
    await expect(eventRepo.delete(EVENT_ID)).rejects.toBeInstanceOf(EventHasBookingsError);
    await expect(eventRepo.delete(EVENT_ID)).rejects.toBe(otherError);
  });
});

describe('PrismaBookingRepository PostgreSQL integration (atomicity, DB constraints, FKs)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);

  const seedUserAndEvent = async (seatsAvailable = 20) => {
    const user = await prisma.user.create({
      data: {
        email: `repo-booker-${Math.random().toString(36).slice(2)}@example.com`,
        passwordHash: '$2b$10$dummyhashvalueforintegrationtests123456789012345678',
        role: 'USER',
      },
    });
    const event = await prisma.event.create({
      data: {
        code: `REPO-BK-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
        name: 'Repo Booking Event',
        venue: 'Repo Hall',
        category: 'concert',
        startsAt: new Date('2027-08-01T10:00:00.000Z'),
        priceInPaise: 15000,
        seatsAvailable,
      },
    });
    return { user, event };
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

  it('executes one atomic UPDATE ... RETURNING and INSERT inside one transaction with zero SELECT pre-reads on PostgreSQL wire', async () => {
    const { user, event } = await seedUserAndEvent(12);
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
      const booked = await repo.bookTickets({
        userId: user.id,
        eventId: event.id,
        tickets: 3,
        bookedAt: new Date('2026-12-12T10:00:00.000Z'),
      });

      expect(booked.tickets).toBe(3);
      expect(booked.totalInPaise).toBe(45000);
      expect(queries.some((q) => /BEGIN/i.test(q))).toBe(true);
      expect(queries.some((q) => /COMMIT/i.test(q))).toBe(true);
      expect(queries.filter((q) => /SELECT/i.test(q))).toHaveLength(0);
      expect(queries.filter((q) => /UPDATE\s+"public"\."events"/i.test(q))).toHaveLength(1);
      expect(queries.filter((q) => /INSERT\s+INTO\s+"public"\."bookings"/i.test(q))).toHaveLength(
        1,
      );
    } finally {
      await loggedPrisma.$disconnect();
    }
  });

  it('44 & 46: if booking insert fails after real SQL seat decrease inside transaction, PostgreSQL rolls back the seat decrease completely', async () => {
    const { user, event } = await seedUserAndEvent(15);

    const forcedError = new Error('Forced booking insert failure mid-transaction');
    let sawDecrementedSeatsInsideTx = false;

    const failingInsertPrisma = {
      $transaction: async <T>(
        fn: (tx: {
          event: typeof prisma.event;
          booking: { create: () => Promise<never> };
        }) => Promise<T>,
      ): Promise<T> =>
        prisma.$transaction(async (tx) => {
          const wrappedTx = {
            event: tx.event,
            booking: {
              create: async (): Promise<never> => {
                const inTxEvent = await tx.event.findUnique({ where: { id: event.id } });
                sawDecrementedSeatsInsideTx = inTxEvent?.seatsAvailable === 11;
                throw forcedError;
              },
            },
          };
          return fn(wrappedTx);
        }),
    } as unknown as PrismaClient;

    const repo = new PrismaBookingRepository(failingInsertPrisma);

    await expect(
      repo.bookTickets({
        userId: user.id,
        eventId: event.id,
        tickets: 4,
        bookedAt: new Date('2026-12-12T10:00:00.000Z'),
      }),
    ).rejects.toBe(forcedError);

    expect(sawDecrementedSeatsInsideTx).toBe(true);
    const afterEvent = await prisma.event.findUnique({ where: { id: event.id } });
    expect(afterEvent?.seatsAvailable).toBe(15);
    expect(await prisma.booking.count()).toBe(0);
  });

  it('81: PostgreSQL refuses bookings with tickets < 1, negative total_in_paise, or invalid status', async () => {
    const { user, event } = await seedUserAndEvent(10);
    const bookedAt = new Date('2026-12-12T10:00:00.000Z');

    await expect(
      prisma.$executeRaw`
        INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at")
        VALUES ('11111111-1111-4111-8111-111111111111'::uuid, ${user.id}::uuid, ${event.id}::uuid, 0, 0, 'CONFIRMED'::"BookingStatus", ${bookedAt})
      `,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`
        INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at")
        VALUES ('11111111-1111-4111-8111-111111111112'::uuid, ${user.id}::uuid, ${event.id}::uuid, -2, 0, 'CONFIRMED'::"BookingStatus", ${bookedAt})
      `,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`
        INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at")
        VALUES ('11111111-1111-4111-8111-111111111113'::uuid, ${user.id}::uuid, ${event.id}::uuid, 2, -1, 'CONFIRMED'::"BookingStatus", ${bookedAt})
      `,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`
        INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at")
        VALUES ('11111111-1111-4111-8111-111111111114'::uuid, ${user.id}::uuid, ${event.id}::uuid, 2, 1000, 'PENDING'::"BookingStatus", ${bookedAt})
      `,
    ).rejects.toThrow();

    expect(await prisma.booking.count()).toBe(0);
  });

  it('82: PostgreSQL refuses bookings pointing to a missing event or missing user via foreign keys', async () => {
    const { user, event } = await seedUserAndEvent(10);
    const missingId = '00000000-0000-4000-8000-000000000099';
    const bookedAt = new Date('2026-12-12T10:00:00.000Z');

    await expect(
      prisma.booking.create({
        data: {
          userId: user.id,
          eventId: missingId,
          tickets: 2,
          totalInPaise: 30000,
          status: 'CONFIRMED',
          bookedAt,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.booking.create({
        data: {
          userId: missingId,
          eventId: event.id,
          tickets: 2,
          totalInPaise: 30000,
          status: 'CONFIRMED',
          bookedAt,
        },
      }),
    ).rejects.toThrow();

    expect(await prisma.booking.count()).toBe(0);
  });
});
