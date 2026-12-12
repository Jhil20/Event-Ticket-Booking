import { Prisma, type PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/db/prisma';
import {
  DuplicateEventCodeError,
  EventAlreadyStartedError,
  EventNotFoundError,
  SeatLimitExceededError,
} from '../src/errors/domainErrors';
import { MAX_EVENT_QUERY_LIMIT, type EventQuery } from '../src/events/eventQueryBuilder';
import { PrismaEventRepository } from '../src/repositories/prismaEventRepository';

describe('PrismaEventRepository unit tests (mocked PrismaClient)', () => {
  const sampleRecord = {
    id: '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab',
    code: 'EVT-1',
    name: 'Event One',
    venue: 'Venue One',
    category: 'concert' as const,
    startsAt: new Date('2027-06-15T18:00:00.000Z'),
    priceInPaise: 5000,
    seatsAvailable: 100,
    createdAt: new Date('2026-12-12T10:00:00.000Z'),
    updatedAt: new Date('2026-12-12T10:00:00.000Z'),
  };

  it('58: converts Prisma P2002 unique-violation into DuplicateEventCodeError and rethrows other errors untouched', async () => {
    const uniqueError = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: '6.19.3',
      meta: { target: ['code'] },
    });
    const unexpectedDbError = new Prisma.PrismaClientKnownRequestError('Connection lost', {
      code: 'P1001',
      clientVersion: '6.19.3',
    });
    const genericError = new Error('Socket hang up');

    const createMock = jest
      .fn()
      .mockRejectedValueOnce(uniqueError)
      .mockRejectedValueOnce(unexpectedDbError)
      .mockRejectedValueOnce(genericError);

    const updateMock = jest
      .fn()
      .mockRejectedValueOnce(uniqueError)
      .mockRejectedValueOnce(unexpectedDbError);

    const deleteMock = jest.fn().mockRejectedValueOnce(genericError);

    const mockPrisma = {
      event: {
        create: createMock,
        findUnique: jest.fn(),
        update: updateMock,
        delete: deleteMock,
      },
    } as unknown as PrismaClient;

    const repo = new PrismaEventRepository(mockPrisma);

    await expect(
      repo.create({
        code: 'EVT-1',
        name: 'Event One',
        venue: 'Venue One',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 5000,
        seatsAvailable: 100,
      }),
    ).rejects.toBeInstanceOf(DuplicateEventCodeError);

    await expect(
      repo.create({
        code: 'EVT-1',
        name: 'Event One',
        venue: 'Venue One',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 5000,
        seatsAvailable: 100,
      }),
    ).rejects.toBe(unexpectedDbError);

    await expect(
      repo.create({
        code: 'EVT-1',
        name: 'Event One',
        venue: 'Venue One',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 5000,
        seatsAvailable: 100,
      }),
    ).rejects.toBe(genericError);

    await expect(repo.update(sampleRecord.id, { code: 'EVT-2' })).rejects.toBeInstanceOf(
      DuplicateEventCodeError,
    );
    await expect(repo.update(sampleRecord.id, { venue: 'V2' })).rejects.toBe(unexpectedDbError);
    await expect(repo.delete(sampleRecord.id)).rejects.toBe(genericError);
  });

  it('64: update passes only allowed fields to prisma.event.update and never includes seatsAvailable', async () => {
    const updateMock = jest.fn().mockResolvedValue(sampleRecord);
    const mockPrisma = {
      event: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: updateMock,
        delete: jest.fn(),
      },
    } as unknown as PrismaClient;

    const repo = new PrismaEventRepository(mockPrisma);
    await repo.update(sampleRecord.id, { venue: 'Updated Venue' });

    expect(updateMock).toHaveBeenCalledTimes(1);
    const callArg = updateMock.mock.calls[0]?.[0] as {
      where: { id: string };
      data: Record<string, unknown>;
    };
    expect(callArg.where).toEqual({ id: sampleRecord.id });
    expect(callArg.data).toEqual({ venue: 'Updated Venue' });
    expect('seatsAvailable' in callArg.data).toBe(false);
    expect('id' in callArg.data).toBe(false);
    expect('createdAt' in callArg.data).toBe(false);
  });

  it('48 & 49: addSeats uses a relative { increment } update and returns the update result with zero reads', async () => {
    const startsAfter = new Date('2026-12-12T10:00:00.000Z');
    const updatedRow = {
      ...sampleRecord,
      seatsAvailable: 150,
      updatedAt: new Date('2026-12-12T10:05:00.000Z'),
    };
    const findUniqueMock = jest.fn();
    const findFirstMock = jest.fn();
    const findManyMock = jest.fn();
    const updateMock = jest.fn().mockResolvedValue(updatedRow);

    const mockPrisma = {
      event: {
        create: jest.fn(),
        findUnique: findUniqueMock,
        findFirst: findFirstMock,
        findMany: findManyMock,
        update: updateMock,
        delete: jest.fn(),
      },
    } as unknown as PrismaClient;

    const repo = new PrismaEventRepository(mockPrisma);
    const result = await repo.addSeats(sampleRecord.id, 50, startsAfter);

    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(findFirstMock).not.toHaveBeenCalled();
    expect(findManyMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith({
      where: {
        id: sampleRecord.id,
        startsAt: { gt: startsAfter },
      },
      data: {
        seatsAvailable: { increment: 50 },
      },
    });
    expect(result).toEqual(updatedRow);
  });

  it('addSeats maps P2025 to EventNotFoundError or EventAlreadyStartedError only after update fails', async () => {
    const startsAfter = new Date('2026-12-12T10:00:00.000Z');
    const notFoundPrismaError = new Prisma.PrismaClientKnownRequestError(
      'Record to update not found.',
      {
        code: 'P2025',
        clientVersion: '6.19.3',
      },
    );

    const updateMock = jest
      .fn()
      .mockRejectedValueOnce(notFoundPrismaError)
      .mockRejectedValueOnce(notFoundPrismaError);
    const findUniqueMock = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: sampleRecord.id });

    const mockPrisma = {
      event: {
        create: jest.fn(),
        findUnique: findUniqueMock,
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: updateMock,
        delete: jest.fn(),
      },
    } as unknown as PrismaClient;

    const repo = new PrismaEventRepository(mockPrisma);

    await expect(repo.addSeats(sampleRecord.id, 50, startsAfter)).rejects.toBeInstanceOf(
      EventNotFoundError,
    );
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(findUniqueMock).toHaveBeenCalledTimes(1);
    expect(updateMock.mock.invocationCallOrder[0]).toBeLessThan(
      findUniqueMock.mock.invocationCallOrder[0] ?? 0,
    );

    await expect(repo.addSeats(sampleRecord.id, 50, startsAfter)).rejects.toBeInstanceOf(
      EventAlreadyStartedError,
    );
    expect(updateMock).toHaveBeenCalledTimes(2);
    expect(findUniqueMock).toHaveBeenCalledTimes(2);
    expect(updateMock.mock.invocationCallOrder[1]).toBeLessThan(
      findUniqueMock.mock.invocationCallOrder[1] ?? 0,
    );
  });

  it('50: addSeats rethrows every unrelated error untouched and guards non-positive seats', async () => {
    const startsAfter = new Date('2026-12-12T10:00:00.000Z');
    const connectionError = new Prisma.PrismaClientKnownRequestError('Connection lost', {
      code: 'P1001',
      clientVersion: '6.19.3',
    });
    const genericError = new Error('Socket hang up');

    const updateMock = jest
      .fn()
      .mockRejectedValueOnce(connectionError)
      .mockRejectedValueOnce(genericError);
    const findUniqueMock = jest.fn();

    const mockPrisma = {
      event: {
        create: jest.fn(),
        findUnique: findUniqueMock,
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: updateMock,
        delete: jest.fn(),
      },
    } as unknown as PrismaClient;

    const repo = new PrismaEventRepository(mockPrisma);

    await expect(repo.addSeats(sampleRecord.id, 10, startsAfter)).rejects.toBe(connectionError);
    await expect(repo.addSeats(sampleRecord.id, 10, startsAfter)).rejects.toBe(genericError);
    expect(findUniqueMock).not.toHaveBeenCalled();

    for (const invalidSeats of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(repo.addSeats(sampleRecord.id, invalidSeats, startsAfter)).rejects.toThrow(
        'seats increment must be a positive safe integer',
      );
    }
    expect(updateMock).toHaveBeenCalledTimes(2);
  });

  it('29: addSeats throws SeatLimitExceededError on P2004 seats check constraint with zero reads before or after update', async () => {
    const startsAfter = new Date('2026-12-12T10:00:00.000Z');
    const checkConstraintError = new Prisma.PrismaClientKnownRequestError(
      'A constraint failed on the database: events_seats_available_range_check',
      {
        code: 'P2004',
        clientVersion: '6.19.3',
        meta: {
          database_error:
            'ERROR: new row for relation "events" violates check constraint "events_seats_available_range_check"',
        },
      },
    );
    const pgCheckUnknownError = new Prisma.PrismaClientUnknownRequestError(
      'ConnectorError { kind: QueryError(PostgresError { code: "23514", message: "new row for relation \\"events\\" violates check constraint \\"events_seats_available_range_check\\"" }) }',
      { clientVersion: '6.19.3' },
    );
    const otherConstraintError = new Prisma.PrismaClientKnownRequestError(
      'A constraint failed on the database: other_check',
      {
        code: 'P2004',
        clientVersion: '6.19.3',
        meta: {
          database_error: 'ERROR: violates check constraint "other_check"',
        },
      },
    );

    const findUniqueMock = jest.fn();
    const findFirstMock = jest.fn();
    const findManyMock = jest.fn();
    const updateMock = jest
      .fn()
      .mockRejectedValueOnce(checkConstraintError)
      .mockRejectedValueOnce(pgCheckUnknownError)
      .mockRejectedValueOnce(otherConstraintError);

    const mockPrisma = {
      event: {
        create: jest.fn(),
        findUnique: findUniqueMock,
        findFirst: findFirstMock,
        findMany: findManyMock,
        update: updateMock,
        delete: jest.fn(),
      },
    } as unknown as PrismaClient;

    const repo = new PrismaEventRepository(mockPrisma);

    await expect(repo.addSeats(sampleRecord.id, 50, startsAfter)).rejects.toBeInstanceOf(
      SeatLimitExceededError,
    );
    await expect(repo.addSeats(sampleRecord.id, 50, startsAfter)).rejects.toBeInstanceOf(
      SeatLimitExceededError,
    );
    await expect(repo.addSeats(sampleRecord.id, 50, startsAfter)).rejects.toBe(
      otherConstraintError,
    );
    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(findFirstMock).not.toHaveBeenCalled();
    expect(findManyMock).not.toHaveBeenCalled();
  });

  it('64 & 37: find translates EventQuery into parameterized prisma.event.findMany arguments and handles limit + 1 truncation', async () => {
    const startsAfter = new Date('2026-12-12T10:00:00.000Z');
    const startsFrom = new Date('2027-01-01T00:00:00.000Z');
    const startsTo = new Date('2027-12-31T23:59:59.000Z');
    const projectedRow1 = {
      id: '11111111-1111-4111-8111-111111111111',
      code: 'EVT-1',
      name: 'Rock 50%_\\Show',
      venue: 'Main Arena',
      category: 'concert' as const,
      startsAt: new Date('2027-06-15T18:00:00.000Z'),
      priceInPaise: 5000,
      seatsAvailable: 100,
    };
    const projectedRow2 = {
      ...projectedRow1,
      id: '22222222-2222-4222-8222-222222222222',
      code: 'EVT-2',
    };

    const findManyMock = jest
      .fn()
      .mockResolvedValueOnce([projectedRow1])
      .mockResolvedValueOnce([projectedRow1, projectedRow2]);

    const mockPrisma = {
      event: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findMany: findManyMock,
        update: jest.fn(),
        delete: jest.fn(),
      },
    } as unknown as PrismaClient;

    const repo = new PrismaEventRepository(mockPrisma);

    const fullQuery: EventQuery = {
      startsAfter,
      nameContains: "' OR 1=1 --",
      venueContains: 'Main_Arena%\\',
      category: 'concert',
      startsFrom,
      startsTo,
      minPriceInPaise: 0,
      maxPriceInPaise: 50000,
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    };

    const firstRes = await repo.find(fullQuery);
    expect(findManyMock).toHaveBeenCalledTimes(1);

    const callArg = findManyMock.mock.calls[0]?.[0] as {
      where: { AND: unknown[] };
      orderBy: unknown;
      take: number;
      select: Record<string, boolean>;
    };
    expect(callArg.take).toBe(MAX_EVENT_QUERY_LIMIT + 1);
    expect(callArg.orderBy).toEqual([{ startsAt: 'asc' }, { id: 'asc' }]);
    expect(callArg.select).toEqual({
      id: true,
      code: true,
      name: true,
      venue: true,
      category: true,
      startsAt: true,
      priceInPaise: true,
      seatsAvailable: true,
    });
    expect(callArg.where.AND).toEqual(
      expect.arrayContaining([
        { startsAt: { gt: startsAfter } },
        { startsAt: { gte: startsFrom } },
        { startsAt: { lte: startsTo } },
        { category: 'concert' },
        { priceInPaise: { gte: 0 } },
        { priceInPaise: { lte: 50000 } },
      ]),
    );
    const serializedWhere = JSON.stringify(callArg.where.AND);
    expect(serializedWhere).toContain("' OR 1=1 --");
    expect(firstRes).toEqual({ events: [projectedRow1], truncated: false });

    const cappedRes = await repo.find({
      startsAfter,
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: 1,
    });
    expect(cappedRes).toEqual({ events: [projectedRow1], truncated: true });
  });
});

describe('PrismaEventRepository PostgreSQL integration', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const repository = new PrismaEventRepository(prisma);

  beforeEach(async () => {
    await prisma.event.deleteMany();
  });

  afterAll(async () => {
    await prisma.event.deleteMany();
    await prisma.$disconnect();
  });

  it('persists, finds, updates, atomically decrements seats, and deletes events', async () => {
    const created = await repository.create({
      code: 'REPO-2027',
      name: 'Repo Event',
      venue: 'Repo Venue',
      category: 'conference',
      startsAt: new Date('2027-08-01T10:00:00.000Z'),
      priceInPaise: 10000,
      seatsAvailable: 50,
    });

    expect(created.id).toBeTruthy();
    expect(await repository.findById(created.id)).toEqual(created);

    const decremented = await repository.decrementSeats(created.id, 3);
    expect(decremented.seatsAvailable).toBe(47);

    const updated = await repository.update(created.id, { venue: 'New Venue' });
    expect(updated?.venue).toBe('New Venue');
    expect(updated?.seatsAvailable).toBe(47);

    expect(await repository.delete(created.id)).toBe(true);
    expect(await repository.delete(created.id)).toBe(false);
    expect(await repository.findById(created.id)).toBeNull();
  });

  it('find enforces startsAfter, deterministic (startsAt, id) order, limit + 1 truncation, and literal %, _, \\, Unicode, and SQL text', async () => {
    const now = new Date('2026-12-12T10:00:00.000Z');
    const tieTime = new Date('2027-05-01T12:00:00.000Z');

    await repository.create({
      code: 'PAST-1',
      name: 'Past Event',
      venue: 'Past Hall',
      category: 'concert',
      startsAt: new Date(now.getTime() - 1000),
      priceInPaise: 1000,
      seatsAvailable: 10,
    });
    await repository.create({
      code: 'EXACT-NOW',
      name: 'Exact Now Event',
      venue: 'Now Hall',
      category: 'concert',
      startsAt: now,
      priceInPaise: 1000,
      seatsAvailable: 10,
    });
    const plusOneMs = await repository.create({
      code: 'PLUS-1MS',
      name: '50% Off_Live\\Part .* Café',
      venue: 'Hall_1%\\East',
      category: 'concert',
      startsAt: new Date(now.getTime() + 1),
      priceInPaise: 0,
      seatsAvailable: 10,
    });
    const tieA = await repository.create({
      code: 'TIE-A',
      name: 'Plain Show',
      venue: 'Main Hall',
      category: 'theatre',
      startsAt: tieTime,
      priceInPaise: 5000,
      seatsAvailable: 10,
    });
    const tieB = await repository.create({
      code: 'TIE-B',
      name: 'AXB Show',
      venue: 'HallX1 East',
      category: 'sports',
      startsAt: tieTime,
      priceInPaise: 10000,
      seatsAvailable: 10,
    });

    const baseOrder = [
      { field: 'startsAt', direction: 'asc' },
      { field: 'id', direction: 'asc' },
    ] as const;

    const allUpcoming = await repository.find({
      startsAfter: now,
      orderBy: baseOrder,
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    const expectedTieOrder = [tieA.id, tieB.id].sort();
    expect(allUpcoming.truncated).toBe(false);
    expect(allUpcoming.events.map((e) => e.id)).toEqual([plusOneMs.id, ...expectedTieOrder]);
    expect('createdAt' in (allUpcoming.events[0] ?? {})).toBe(false);
    expect('updatedAt' in (allUpcoming.events[0] ?? {})).toBe(false);

    const capped = await repository.find({
      startsAfter: now,
      orderBy: baseOrder,
      limit: 2,
    });
    expect(capped.truncated).toBe(true);
    expect(capped.events.map((e) => e.id)).toEqual([plusOneMs.id, expectedTieOrder[0]]);

    const percentMatch = await repository.find({
      startsAfter: now,
      nameContains: '%',
      orderBy: baseOrder,
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    expect(percentMatch.events.map((e) => e.id)).toEqual([plusOneMs.id]);

    const underscoreMatch = await repository.find({
      startsAfter: now,
      nameContains: '_',
      orderBy: baseOrder,
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    expect(underscoreMatch.events.map((e) => e.id)).toEqual([plusOneMs.id]);

    const backslashMatch = await repository.find({
      startsAfter: now,
      nameContains: '\\',
      orderBy: baseOrder,
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    expect(backslashMatch.events.map((e) => e.id)).toEqual([plusOneMs.id]);

    const venueWildcardMatch = await repository.find({
      startsAfter: now,
      venueContains: '_1%\\',
      orderBy: baseOrder,
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    expect(venueWildcardMatch.events.map((e) => e.id)).toEqual([plusOneMs.id]);

    const unicodeMatch = await repository.find({
      startsAfter: now,
      nameContains: 'café',
      orderBy: baseOrder,
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    expect(unicodeMatch.events.map((e) => e.id)).toEqual([plusOneMs.id]);

    const regexLiteralMatch = await repository.find({
      startsAfter: now,
      nameContains: '.*',
      orderBy: baseOrder,
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    expect(regexLiteralMatch.events.map((e) => e.id)).toEqual([plusOneMs.id]);

    const sqlInjectionMatch = await repository.find({
      startsAfter: now,
      nameContains: "' OR 1=1 --",
      orderBy: baseOrder,
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    expect(sqlInjectionMatch).toEqual({ events: [], truncated: false });
  });

  it('addSeats increments seats atomically in PostgreSQL and throws SeatLimitExceededError / EventAlreadyStartedError / EventNotFoundError', async () => {
    const now = new Date('2026-12-12T10:00:00.000Z');
    const created = await repository.create({
      code: 'ADD-REPO-2027',
      name: 'Repo Add Seats Event',
      venue: 'Repo Hall',
      category: 'concert',
      startsAt: new Date('2027-08-01T10:00:00.000Z'),
      priceInPaise: 5000,
      seatsAvailable: 99980,
    });

    const incremented = await repository.addSeats(created.id, 20, now);
    expect(incremented.seatsAvailable).toBe(100000);

    await expect(repository.addSeats(created.id, 1, now)).rejects.toBeInstanceOf(
      SeatLimitExceededError,
    );
    expect((await repository.findById(created.id))?.seatsAvailable).toBe(100000);

    await expect(
      repository.addSeats(created.id, 1, new Date('2027-08-01T10:00:00.000Z')),
    ).rejects.toBeInstanceOf(EventAlreadyStartedError);

    await expect(
      repository.addSeats('00000000-0000-4000-8000-000000000099', 1, now),
    ).rejects.toBeInstanceOf(EventNotFoundError);
  });
});
