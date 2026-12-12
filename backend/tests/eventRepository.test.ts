import { Prisma, type PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/db/prisma';
import { DuplicateEventCodeError } from '../src/errors/domainErrors';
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
});
