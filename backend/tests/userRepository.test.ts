import { createPrismaClient } from '../src/db/prisma';
import { ConflictError } from '../src/errors/AppError';
import { PrismaUserRepository } from '../src/repositories/prismaUserRepository';
import type { UserRepository } from '../src/repositories/userRepository';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('ConflictError and PrismaUserRepository', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const repository: UserRepository = new PrismaUserRepository(prisma);

  beforeEach(async () => {
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma.user.deleteMany();
    await prisma.$disconnect();
  });

  it('ConflictError sets HTTP 409 and code CONFLICT', () => {
    const err = new ConflictError('An account with this email already exists');

    expect(err).toBeInstanceOf(Error);
    expect(err.statusCode).toBe(409);
    expect(err.code).toBe('CONFLICT');
    expect(err.message).toBe('An account with this email already exists');
  });

  it('creates a user with UUID id, default USER role, createdAt, and queries via findByEmail', async () => {
    const missing = await repository.findByEmail('missing@example.com');
    expect(missing).toBeNull();

    const sampleHash = '$2b$10$abcdefghijklmnopqrstuv012345678901234567890123456789012';
    const created = await repository.create({
      email: 'repo-test@example.com',
      passwordHash: sampleHash,
    });

    expect(created.id).toMatch(UUID_V4_REGEX);
    expect(created.email).toBe('repo-test@example.com');
    expect(created.passwordHash).toBe(sampleHash);
    expect(created.role).toBe('USER');
    expect(created.createdAt).toBeInstanceOf(Date);

    const found = await repository.findByEmail('repo-test@example.com');
    expect(found).toEqual(created);
  });

  it('throws ConflictError when creating a user with a duplicate email', async () => {
    await repository.create({
      email: 'duplicate@example.com',
      passwordHash: '$2b$10$abcdefghijklmnopqrstuv012345678901234567890123456789012',
    });

    await expect(
      repository.create({
        email: 'duplicate@example.com',
        passwordHash: '$2b$10$zyxwvutsrqponmlkjihgfe012345678901234567890123456789012',
      }),
    ).rejects.toThrow(ConflictError);
  });
});
