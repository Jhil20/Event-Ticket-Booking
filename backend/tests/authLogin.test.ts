import type { Server } from 'node:http';
import type { Express } from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app';
import { AuthService } from '../src/auth/authService';
import { BcryptPasswordHasher } from '../src/auth/bcryptPasswordHasher';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { AuthController } from '../src/controllers/authController';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { UnauthorizedError } from '../src/errors/AppError';
import { PrismaUserRepository } from '../src/repositories/prismaUserRepository';
import type { UserRepository } from '../src/repositories/userRepository';
import { bootstrapServer } from '../src/server';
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

interface LoginSuccessBody {
  token: string;
  user: PublicUserJson;
}

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

describe('AuthController.login and 500 error isolation', () => {
  const fixedClock: Clock = {
    now: () => new Date('2026-12-11T12:30:00.000Z'),
  };

  it('AuthController.login serializes token and PublicUser with HTTP 200 without passwordHash', async () => {
    const authService = new AuthService({
      userRepository: {
        findByEmail: async () => ({
          id: '550e8400-e29b-41d4-a716-446655440000',
          email: 'alice@example.com',
          passwordHash: await new BcryptPasswordHasher(4).hash('Password123!'),
          role: 'USER',
          createdAt: new Date('2026-12-11T12:30:00.000Z'),
        }),
        create: async () => {
          throw new Error('Not used');
        },
      },
      passwordHasher: new BcryptPasswordHasher(4),
      tokenService: new JwtTokenService({
        secret: 'unit-secret',
        expiresIn: '1h',
        clock: fixedClock,
      }),
    });

    const controller = new AuthController(authService);
    expect(typeof controller.login).toBe('function');

    const app = createApp({
      db: { ping: async () => undefined },
      clock: fixedClock,
      authService,
    });

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'Alice@Example.com', password: 'Password123!' });
    const body = response.body as LoginSuccessBody;

    expect(response.status).toBe(200);
    expect(body.user).toEqual({
      id: '550e8400-e29b-41d4-a716-446655440000',
      email: 'alice@example.com',
      role: 'USER',
      createdAt: '2026-12-11T12:30:00.000Z',
    });
    expect(typeof body.token).toBe('string');
    expect(response.text).not.toContain('passwordHash');
  });

  it('returns 500 without leaking internal SQL/DB details on unexpected login failure', async () => {
    const failingRepo: UserRepository = {
      findByEmail: async () => {
        throw new Error('SECRET_DB_INTERNAL_QUERY_FAILURE');
      },
      create: async () => {
        throw new Error('Not used');
      },
    };

    const app = createApp({
      db: { ping: async () => undefined },
      clock: fixedClock,
      authService: new AuthService({
        userRepository: failingRepo,
        passwordHasher: new BcryptPasswordHasher(4),
        tokenService: new JwtTokenService({ secret: 'unit-secret', expiresIn: '1h' }),
      }),
    });

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@example.com', password: 'Password123!' });
    const body = response.body as ErrorBody;

    expect(response.status).toBe(500);
    expect(body).toEqual({
      statusCode: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
    });
    expect(response.text).not.toContain('SECRET_DB_INTERNAL_QUERY_FAILURE');
  });
});

describe('POST /api/auth/login and server composition (PostgreSQL integration)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB integration tests');
  }

  const prisma = createPrismaClient(databaseUrl);
  const jwtSecret = 'integration-jwt-secret-key';
  const jwtExpiresIn = '1h';
  const fixedDate = new Date('2026-12-11T12:30:00.000Z');
  const fixedClock: Clock = {
    now: () => fixedDate,
  };

  const buildIntegrationApp = (clock: Clock = fixedClock) => {
    const tokenService = new JwtTokenService({
      secret: jwtSecret,
      expiresIn: jwtExpiresIn,
      clock,
    });

    return createApp({
      db: createDatabaseClient(prisma),
      clock,
      authService: new AuthService({
        userRepository: new PrismaUserRepository(prisma),
        passwordHasher: new BcryptPasswordHasher(),
        tokenService,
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

  it('7. correct login returns 200 and a valid HS256 JWT containing user id, role, and expiration', async () => {
    const app = buildIntegrationApp();

    const registerRes = await request(app)
      .post('/api/auth/register')
      .send({ email: 'Alice@Example.com', password: 'Password123!' });
    expect(registerRes.status).toBe(201);
    const registeredUser = (registerRes.body as RegisterSuccessBody).user;

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: '  ALICE@example.com  ', password: 'Password123!' });
    const loginBody = loginRes.body as LoginSuccessBody;

    expect(loginRes.status).toBe(200);
    expect(loginRes.headers['content-type']).toMatch(/application\/json/);
    expect(Object.keys(loginBody).sort()).toEqual(['token', 'user']);
    expect(Object.keys(loginBody.user).sort()).toEqual(['createdAt', 'email', 'id', 'role']);
    expect(loginBody.user).toEqual(registeredUser);
    expect(loginRes.text).not.toContain('passwordHash');
    expect(loginRes.text).not.toContain('Password123!');

    const expectedIat = Math.floor(fixedDate.getTime() / 1000);
    const decoded = jwt.verify(loginBody.token, jwtSecret, {
      algorithms: ['HS256'],
      clockTimestamp: expectedIat,
    }) as jwt.JwtPayload;

    expect(decoded.sub).toBe(registeredUser.id);
    expect(decoded['role']).toBe('USER');
    expect(decoded.iat).toBe(expectedIat);
    expect(decoded.exp).toBe(expectedIat + 3600);

    const expiredClockVerifier = new JwtTokenService({
      secret: jwtSecret,
      expiresIn: jwtExpiresIn,
      clock: { now: () => new Date(fixedDate.getTime() + 3601 * 1000) },
    });
    expect(() => expiredClockVerifier.verify(loginBody.token)).toThrow(UnauthorizedError);
  });

  it('8 & 13. unknown email, wrong password, and short wrong password give the exact same 401', async () => {
    const app = buildIntegrationApp();

    const registerRes = await request(app)
      .post('/api/auth/register')
      .send({ email: 'alice@example.com', password: 'Password123!' });
    expect(registerRes.status).toBe(201);

    const unknownEmailRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: 'Password123!' });

    const wrongPasswordRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@example.com', password: 'WrongPassword123!' });

    const shortWrongPasswordRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@example.com', password: 'bad' });

    for (const res of [unknownEmailRes, wrongPasswordRes, shortWrongPasswordRes]) {
      const body = res.body as ErrorBody;
      expect(res.status).toBe(401);
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
      expect(body).toEqual({
        statusCode: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    expect(unknownEmailRes.body).toEqual(wrongPasswordRes.body);
    expect(shortWrongPasswordRes.body).toEqual(wrongPasswordRes.body);
  });

  it('11. login preserves password whitespace without trimming', async () => {
    const app = buildIntegrationApp();

    const registerRes = await request(app)
      .post('/api/auth/register')
      .send({ email: 'spaces@example.com', password: '  Passw0rd!  ' });
    expect(registerRes.status).toBe(201);

    const validLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'spaces@example.com', password: '  Passw0rd!  ' });
    expect(validLogin.status).toBe(200);

    const trimmedLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'spaces@example.com', password: 'Passw0rd!' });
    expect(trimmedLogin.status).toBe(401);
  });

  it('13. login rejects invalid email, empty/missing password, extra fields, and malformed JSON with 400', async () => {
    const app = buildIntegrationApp();

    const invalidCases: Array<{ body: Record<string, unknown>; expectedMatch: RegExp }> = [
      { body: { email: 'not-an-email', password: 'Password123!' }, expectedMatch: /email/i },
      { body: { email: 'alice@example.com', password: '' }, expectedMatch: /password/i },
      { body: { email: 'alice@example.com' }, expectedMatch: /password/i },
      {
        body: { email: 'alice@example.com', password: 'Password123!', role: 'ADMIN' },
        expectedMatch: /role/,
      },
      {
        body: { email: 'alice@example.com', password: 'Password123!', extra: true },
        expectedMatch: /extra/,
      },
    ];

    for (const testCase of invalidCases) {
      const response = await request(app).post('/api/auth/login').send(testCase.body);
      const body = response.body as ErrorBody;

      expect(response.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).toMatch(testCase.expectedMatch);
    }

    const malformedRes = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{invalid-json');
    expect(malformedRes.status).toBe(400);
    expect(malformedRes.body).toEqual({
      statusCode: 400,
      code: 'INVALID_JSON',
      message: 'Invalid JSON payload',
    });
  });

  it('bootstrapServer wires auth routes with configured JWT_SECRET and JWT_EXPIRES_IN', async () => {
    let capturedApp: Express | undefined;

    const fakeServer = {
      close: (cb?: (err?: Error) => void) => {
        if (cb) {
          cb();
        }
        return fakeServer;
      },
    } as unknown as Server;

    const { shutdown } = await bootstrapServer({
      rawEnv: {
        NODE_ENV: 'test',
        PORT: '3000',
        DATABASE_URL: databaseUrl,
        JWT_SECRET: 'bootstrap-wiring-secret',
        JWT_EXPIRES_IN: '15m',
      },
      listen: (expressApp) => {
        capturedApp = expressApp;
        return fakeServer;
      },
    });

    try {
      expect(capturedApp).toBeDefined();
      if (!capturedApp) {
        return;
      }

      const registerRes = await request(capturedApp)
        .post('/api/auth/register')
        .send({ email: 'boot@example.com', password: 'Password123!' });
      expect(registerRes.status).toBe(201);

      const loginRes = await request(capturedApp)
        .post('/api/auth/login')
        .send({ email: 'boot@example.com', password: 'Password123!' });
      expect(loginRes.status).toBe(200);

      const { token, user } = loginRes.body as LoginSuccessBody;
      const decoded = jwt.verify(token, 'bootstrap-wiring-secret', {
        algorithms: ['HS256'],
      }) as jwt.JwtPayload;

      expect(decoded.sub).toBe(user.id);
      expect(decoded['role']).toBe('USER');
      expect((decoded.exp ?? 0) - (decoded.iat ?? 0)).toBe(900);
    } finally {
      await shutdown();
    }
  });
});
