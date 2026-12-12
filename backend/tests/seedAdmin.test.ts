import bcrypt from 'bcrypt';
import request from 'supertest';
import { runSeedAdminCli } from '../scripts/seedAdmin';
import { createApp } from '../src/app';
import { AuthService } from '../src/auth/authService';
import { BcryptPasswordHasher } from '../src/auth/bcryptPasswordHasher';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { PrismaUserRepository } from '../src/repositories/prismaUserRepository';
import { AdminSeedConflictError, seedAdmin } from '../src/seed/seedAdmin';
import type { Clock } from '../src/utils/clock';

interface LoginResponseBody {
  token: string;
  user: {
    id: string;
    email: string;
    role: 'USER' | 'ADMIN';
    createdAt: string;
  };
}

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

const BCRYPT_HASH_REGEX = /^\$2[aby]\$\d{2}\$.{53}$/;

describe('Admin seed and registration anti-escalation (Group F)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for seed integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const fixedClock: Clock = {
    now: () => new Date('2026-12-12T12:00:00.000Z'),
  };

  const buildTestApp = (reservedAdminEmail?: string) => {
    const tokenService = new JwtTokenService({
      secret: 'seed-test-jwt-secret',
      expiresIn: '1h',
      clock: fixedClock,
    });

    return createApp({
      db: createDatabaseClient(prisma),
      clock: fixedClock,
      tokenVerifier: tokenService,
      authService: new AuthService({
        userRepository: new PrismaUserRepository(prisma),
        passwordHasher: new BcryptPasswordHasher(4),
        tokenService,
        reservedAdminEmail,
      }),
    });
  };

  beforeEach(async () => {
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma.user.deleteMany();
    await prisma.$disconnect();
  });

  it('24. running the seed twice creates exactly one admin', async () => {
    const repository = new PrismaUserRepository(prisma);
    const hasher = new BcryptPasswordHasher(4);

    const firstResult = await seedAdmin({
      userRepository: repository,
      passwordHasher: hasher,
      adminEmail: 'admin@example.com',
      adminPassword: 'AdminPassword123!',
    });
    const secondResult = await seedAdmin({
      userRepository: repository,
      passwordHasher: hasher,
      adminEmail: 'admin@example.com',
      adminPassword: 'AdminPassword123!',
    });

    expect(firstResult.status).toBe('created');
    expect(firstResult.user.role).toBe('ADMIN');
    expect(secondResult.status).toBe('unchanged');
    expect(secondResult.user.id).toBe(firstResult.user.id);

    const adminCount = await prisma.user.count({
      where: { email: 'admin@example.com' },
    });
    expect(adminCount).toBe(1);
  });

  it('25. seeded admin has role ADMIN, a hashed password, can log in, and can access /api/health', async () => {
    const rawPassword = 'AdminPassword123!';
    const result = await runSeedAdminCli({
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_URL: databaseUrl,
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: rawPassword,
      },
      saltRounds: 4,
    });

    expect(result.status).toBe('created');

    const stored = await prisma.user.findUnique({ where: { email: 'admin@example.com' } });
    expect(stored).not.toBeNull();
    if (stored) {
      expect(stored.role).toBe('ADMIN');
      expect(stored.passwordHash).not.toBe(rawPassword);
      expect(stored.passwordHash).toMatch(BCRYPT_HASH_REGEX);
      await expect(bcrypt.compare(rawPassword, stored.passwordHash)).resolves.toBe(true);
    }

    const app = buildTestApp('admin@example.com');
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: rawPassword });
    const loginBody = loginRes.body as LoginResponseBody;

    expect(loginRes.status).toBe(200);
    expect(loginBody.user.role).toBe('ADMIN');
    expect(typeof loginBody.token).toBe('string');

    const healthRes = await request(app)
      .get('/api/health')
      .set('Authorization', `Bearer ${loginBody.token}`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.body).toEqual({
      status: 'ok',
      database: 'up',
      timestamp: '2026-12-12T12:00:00.000Z',
    });
  });

  it('26. ADMIN_EMAIL is trimmed and lower-cased like any other email', async () => {
    const result = await runSeedAdminCli({
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_URL: databaseUrl,
        ADMIN_EMAIL: '  Super.Admin@Example.COM  ',
        ADMIN_PASSWORD: 'AdminPassword123!',
      },
      saltRounds: 4,
    });

    expect(result.user.email).toBe('super.admin@example.com');

    const app = buildTestApp('  Super.Admin@Example.COM  ');
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'super.admin@example.com', password: 'AdminPassword123!' });
    expect(loginRes.status).toBe(200);
  });

  it('27. missing ADMIN_EMAIL or ADMIN_PASSWORD fails with a clear error and creates nothing', async () => {
    await expect(
      runSeedAdminCli({
        rawEnv: {
          NODE_ENV: 'test',
          DATABASE_URL: databaseUrl,
          ADMIN_PASSWORD: 'AdminPassword123!',
        },
      }),
    ).rejects.toThrow(/ADMIN_EMAIL/);

    await expect(
      runSeedAdminCli({
        rawEnv: {
          NODE_ENV: 'test',
          DATABASE_URL: databaseUrl,
          ADMIN_EMAIL: 'admin@example.com',
        },
      }),
    ).rejects.toThrow(/ADMIN_PASSWORD/);

    await expect(
      runSeedAdminCli({
        rawEnv: {
          NODE_ENV: 'test',
          DATABASE_URL: databaseUrl,
          ADMIN_EMAIL: '   ',
          ADMIN_PASSWORD: '',
        },
      }),
    ).rejects.toThrow(/ADMIN_EMAIL/);

    expect(await prisma.user.count()).toBe(0);
  });

  it('28. running the seed again never overwrites an existing admin password', async () => {
    const firstPassword = 'FirstAdminPassword123!';
    const secondPassword = 'DifferentSecondPassword456!';

    await runSeedAdminCli({
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_URL: databaseUrl,
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: firstPassword,
      },
      saltRounds: 4,
    });

    const beforeSecondRun = await prisma.user.findUnique({ where: { email: 'admin@example.com' } });

    const secondResult = await runSeedAdminCli({
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_URL: databaseUrl,
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: secondPassword,
      },
      saltRounds: 4,
    });

    expect(secondResult.status).toBe('unchanged');

    const afterSecondRun = await prisma.user.findUnique({ where: { email: 'admin@example.com' } });
    expect(afterSecondRun?.passwordHash).toBe(beforeSecondRun?.passwordHash);

    const app = buildTestApp('admin@example.com');
    const firstLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: firstPassword });
    expect(firstLogin.status).toBe(200);

    const secondLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: secondPassword });
    expect(secondLogin.status).toBe(401);
  });

  it('29. existing USER with ADMIN_EMAIL causes seed to fail without promoting or modifying password', async () => {
    const repository = new PrismaUserRepository(prisma);
    const hasher = new BcryptPasswordHasher(4);
    const userHash = await hasher.hash('UserPassword123!');

    const createdUser = await repository.create({
      email: 'admin@example.com',
      passwordHash: userHash,
    });

    await expect(
      seedAdmin({
        userRepository: repository,
        passwordHasher: hasher,
        adminEmail: 'admin@example.com',
        adminPassword: 'AdminPassword123!',
      }),
    ).rejects.toThrow(AdminSeedConflictError);

    const storedAfterFailure = await prisma.user.findUnique({
      where: { id: createdUser.id },
    });
    expect(storedAfterFailure?.role).toBe('USER');
    expect(storedAfterFailure?.passwordHash).toBe(userHash);
  });

  it('30. registering with ADMIN_EMAIL or with a role field never produces an admin', async () => {
    const adminEmail = 'admin@example.com';

    // When reservedAdminEmail is configured, registering ADMIN_EMAIL is rejected and creates nothing.
    const appWithReservedAdmin = buildTestApp(adminEmail);
    const reservedAttempt = await request(appWithReservedAdmin)
      .post('/api/auth/register')
      .send({ email: '  ADMIN@Example.com  ', password: 'Password123!' });
    expect(reservedAttempt.status).toBe(409);
    expect(await prisma.user.count()).toBe(0);

    // Registering with a role field is rejected with 400 VALIDATION_ERROR and creates nothing.
    const roleFieldAttempt = await request(appWithReservedAdmin)
      .post('/api/auth/register')
      .send({ email: 'normal@example.com', password: 'Password123!', role: 'ADMIN' });
    const roleBody = roleFieldAttempt.body as ErrorBody;
    expect(roleFieldAttempt.status).toBe(400);
    expect(roleBody.code).toBe('VALIDATION_ERROR');
    expect(await prisma.user.count()).toBe(0);

    // Even without reservedAdminEmail passed, registering ADMIN_EMAIL creates USER (never ADMIN).
    const appWithoutReservedAdmin = buildTestApp();
    const unreservedBeforeSeed = await request(appWithoutReservedAdmin)
      .post('/api/auth/register')
      .send({ email: adminEmail, password: 'Password123!' });
    expect(unreservedBeforeSeed.status).toBe(201);
    const dbUser = await prisma.user.findUnique({ where: { email: adminEmail } });
    expect(dbUser?.role).toBe('USER');
  });
});
