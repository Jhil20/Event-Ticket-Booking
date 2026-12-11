import bcrypt from 'bcrypt';
import request from 'supertest';
import { createApp } from '../src/app';
import { AuthService } from '../src/auth/authService';
import { BcryptPasswordHasher } from '../src/auth/bcryptPasswordHasher';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { AuthController } from '../src/controllers/authController';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { PrismaUserRepository } from '../src/repositories/prismaUserRepository';
import type {
  CreateUserInput,
  UserRecord,
  UserRepository,
} from '../src/repositories/userRepository';
import { createAuthRouter } from '../src/routes/authRoutes';
import type { Clock } from '../src/utils/clock';

interface PublicUserJson {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  createdAt: string;
}

interface RegisterSuccessBody {
  user: PublicUserJson;
}

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BCRYPT_DEFAULT_HASH_REGEX = /^\$2[aby]\$10\$.{53}$/;

describe('AuthController and POST /api/auth/register unit tests', () => {
  const fixedClock: Clock = {
    now: () => new Date('2026-12-11T12:30:00.000Z'),
  };

  it('AuthController.register serializes PublicUser as 201 JSON without passwordHash', async () => {
    const authService = new AuthService({
      userRepository: {
        findByEmail: async () => null,
        create: async (input: CreateUserInput): Promise<UserRecord> => ({
          id: '550e8400-e29b-41d4-a716-446655440000',
          email: input.email,
          passwordHash: input.passwordHash,
          role: 'USER',
          createdAt: new Date('2026-12-11T12:30:00.000Z'),
        }),
      },
      passwordHasher: new BcryptPasswordHasher(4),
      tokenService: new JwtTokenService({ secret: 'test-jwt-secret', expiresIn: '1h' }),
    });

    const controller = new AuthController(authService);
    const router = createAuthRouter(controller);
    expect(router).toBeDefined();

    const app = createApp({
      db: { ping: async () => undefined },
      clock: fixedClock,
      authService,
    });

    const response = await request(app)
      .post('/api/auth/register')
      .send({ email: 'Unit@Example.com', password: 'Password123!' });
    const body = response.body as RegisterSuccessBody;

    expect(response.status).toBe(201);
    expect(body).toEqual({
      user: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        email: 'unit@example.com',
        role: 'USER',
        createdAt: '2026-12-11T12:30:00.000Z',
      },
    });
  });

  it('returns 500 without leaking internal SQL/DB details on unexpected repository failure', async () => {
    const failingRepo: UserRepository = {
      findByEmail: async () => {
        throw new Error('SECRET_PG_CONNECTION_STRING_LEAK');
      },
      create: async () => {
        throw new Error('Should not be reached');
      },
    };

    const app = createApp({
      db: { ping: async () => undefined },
      clock: fixedClock,
      authService: new AuthService({
        userRepository: failingRepo,
        passwordHasher: new BcryptPasswordHasher(4),
        tokenService: new JwtTokenService({ secret: 'test-jwt-secret', expiresIn: '1h' }),
      }),
    });

    const response = await request(app)
      .post('/api/auth/register')
      .send({ email: 'unit@example.com', password: 'Password123!' });
    const body = response.body as ErrorBody;

    expect(response.status).toBe(500);
    expect(body).toEqual({
      statusCode: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
    });
    expect(response.text).not.toContain('SECRET_PG_CONNECTION_STRING_LEAK');
  });
});

describe('POST /api/auth/register (PostgreSQL integration)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const fixedClock: Clock = {
    now: () => new Date('2026-12-11T12:30:00.000Z'),
  };

  const buildIntegrationApp = () =>
    createApp({
      db: createDatabaseClient(prisma),
      clock: fixedClock,
      authService: new AuthService({
        userRepository: new PrismaUserRepository(prisma),
        passwordHasher: new BcryptPasswordHasher(),
        tokenService: new JwtTokenService({ secret: 'test-jwt-secret', expiresIn: '1h' }),
      }),
    });

  beforeEach(async () => {
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma.user.deleteMany();
    await prisma.$disconnect();
  });

  it('1. valid registration returns 201 without any password hash and normalizes email', async () => {
    const app = buildIntegrationApp();

    const response = await request(app)
      .post('/api/auth/register')
      .send({ email: '  Alice@Example.COM ', password: 'Password123!' });
    const body = response.body as RegisterSuccessBody;

    expect(response.status).toBe(201);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(Object.keys(body)).toEqual(['user']);
    expect(Object.keys(body.user).sort()).toEqual(['createdAt', 'email', 'id', 'role']);
    expect(body.user.id).toMatch(UUID_V4_REGEX);
    expect(body.user.email).toBe('alice@example.com');
    expect(body.user.role).toBe('USER');
    expect(Number.isNaN(Date.parse(body.user.createdAt))).toBe(false);
    expect(response.text).not.toContain('passwordHash');
    expect(response.text).not.toContain('Password123!');
  });

  it('2. duplicate email in any letter case returns 409', async () => {
    const app = buildIntegrationApp();

    const first = await request(app)
      .post('/api/auth/register')
      .send({ email: 'Alice@Example.com', password: 'Password123!' });
    expect(first.status).toBe(201);

    for (const duplicateEmail of [
      'alice@example.com',
      'ALICE@EXAMPLE.COM',
      '  aLiCe@eXaMpLe.CoM  ',
    ]) {
      const response = await request(app)
        .post('/api/auth/register')
        .send({ email: duplicateEmail, password: 'Password123!' });
      const body = response.body as ErrorBody;

      expect(response.status).toBe(409);
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 409,
        code: 'CONFLICT',
        message: 'An account with this email already exists',
      });
    }
  });

  it('3. two simultaneous registrations create only one user', async () => {
    const app = buildIntegrationApp();

    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/auth/register')
        .send({ email: 'RaceUser@Example.com', password: 'Password123!' }),
      request(app)
        .post('/api/auth/register')
        .send({ email: 'raceuser@example.com', password: 'Password123!' }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const count = await prisma.user.count({ where: { email: 'raceuser@example.com' } });
    expect(count).toBe(1);
  });

  it('4 & 10. invalid email or password returns 400 with descriptive validation errors and accepts boundaries', async () => {
    const app = buildIntegrationApp();

    const invalidCases: Array<{ body: Record<string, unknown>; expectedMatch: RegExp }> = [
      { body: { email: 'bad-email', password: 'Password123!' }, expectedMatch: /email/i },
      { body: { email: 'a@', password: 'Password123!' }, expectedMatch: /email/i },
      { body: { email: '   ', password: 'Password123!' }, expectedMatch: /email/i },
      { body: { email: 'user@example.com', password: 'Ab1!567' }, expectedMatch: /8/ },
      {
        body: { email: 'user@example.com', password: 'password123!' },
        expectedMatch: /uppercase/i,
      },
      {
        body: { email: 'user@example.com', password: 'Password!@#' },
        expectedMatch: /digit|number/i,
      },
      { body: { email: 'user@example.com', password: 'Password123' }, expectedMatch: /special/i },
      { body: { email: 'user@example.com', password: 'Password 123' }, expectedMatch: /special/i },
      {
        body: { email: 'user@example.com', password: `Ab1!${'a'.repeat(69)}` },
        expectedMatch: /72/,
      },
      {
        body: { email: 'user@example.com', password: `Ab1!${'é'.repeat(35)}` },
        expectedMatch: /72/,
      },
      {
        body: { email: 'user@example.com', password: `Ab1!${'🔒'.repeat(18)}` },
        expectedMatch: /72/,
      },
    ];

    for (const testCase of invalidCases) {
      const response = await request(app).post('/api/auth/register').send(testCase.body);
      const body = response.body as ErrorBody;

      expect(response.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).toMatch(testCase.expectedMatch);
    }

    const boundaryMin = await request(app)
      .post('/api/auth/register')
      .send({ email: 'min8@example.com', password: 'Abcd123!' });
    expect(boundaryMin.status).toBe(201);

    const boundary72Utf8 = await request(app)
      .post('/api/auth/register')
      .send({ email: 'max72@example.com', password: `Ab1!${'é'.repeat(34)}` });
    expect(boundary72Utf8.status).toBe(201);
  });

  it('5 & 12. role, confirmEmail, confirmPassword, and unknown fields return 400 without creating user', async () => {
    const app = buildIntegrationApp();

    const rejectedPayloads: Array<{ payload: Record<string, unknown>; expectedKey: string }> = [
      {
        payload: { email: 'admin@example.com', password: 'Password123!', role: 'ADMIN' },
        expectedKey: 'role',
      },
      {
        payload: { email: 'user@example.com', password: 'Password123!', role: 'USER' },
        expectedKey: 'role',
      },
      {
        payload: {
          email: 'user@example.com',
          confirmEmail: 'user@example.com',
          password: 'Password123!',
        },
        expectedKey: 'confirmEmail',
      },
      {
        payload: {
          email: 'user@example.com',
          password: 'Password123!',
          confirmPassword: 'Password123!',
        },
        expectedKey: 'confirmPassword',
      },
      {
        payload: { email: 'user@example.com', password: 'Password123!', extra: 'nope' },
        expectedKey: 'extra',
      },
    ];

    for (const { payload, expectedKey } of rejectedPayloads) {
      const response = await request(app).post('/api/auth/register').send(payload);
      const body = response.body as ErrorBody;

      expect(response.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).toContain(expectedKey);
    }

    expect(await prisma.user.count()).toBe(0);
  });

  it('6 & 11. stores a bcrypt hash in the database and preserves password whitespace', async () => {
    const app = buildIntegrationApp();
    const rawPassword = '  Passw0rd!  ';

    const response = await request(app)
      .post('/api/auth/register')
      .send({ email: 'hashed@example.com', password: rawPassword });
    expect(response.status).toBe(201);

    const stored = await prisma.user.findUnique({ where: { email: 'hashed@example.com' } });
    expect(stored).not.toBeNull();
    if (stored) {
      expect(stored.passwordHash).not.toBe(rawPassword);
      expect(stored.passwordHash).toMatch(BCRYPT_DEFAULT_HASH_REGEX);
      await expect(bcrypt.compare(rawPassword, stored.passwordHash)).resolves.toBe(true);
      await expect(bcrypt.compare('Passw0rd!', stored.passwordHash)).resolves.toBe(false);
    }
  });

  it('returns 400 INVALID_JSON on malformed JSON body', async () => {
    const app = buildIntegrationApp();

    const response = await request(app)
      .post('/api/auth/register')
      .set('Content-Type', 'application/json')
      .send('{broken-json');
    const body = response.body as ErrorBody;

    expect(response.status).toBe(400);
    expect(body).toEqual({
      statusCode: 400,
      code: 'INVALID_JSON',
      message: 'Invalid JSON payload',
    });
  });
});
