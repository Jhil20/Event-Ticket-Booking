import { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { AuthService } from '../src/auth/authService';
import { BcryptPasswordHasher } from '../src/auth/bcryptPasswordHasher';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import { hashAuthToken, InMemoryTokenRevocationStore } from '../src/auth/tokenRevocationStore';
import { createDatabaseClient, createPrismaClient } from '../src/db/prisma';
import { authenticate } from '../src/middleware/authenticate';
import { PrismaTokenRevocationStore } from '../src/repositories/prismaTokenRevocationStore';
import { PrismaUserRepository } from '../src/repositories/prismaUserRepository';
import { seedAdmin } from '../src/seed/seedAdmin';
import type { Clock } from '../src/utils/clock';

interface LoginResponseBody {
  token: string;
  user: {
    id: string;
    email: string;
    role: 'USER' | 'ADMIN';
  };
}

interface MeResponseBody {
  user: {
    id: string;
    role: 'USER' | 'ADMIN';
  };
}

describe('Session continuity (GET /api/auth/me) and logout (POST /api/auth/logout)', () => {
  const jwtSecret = 'session-continuity-test-secret';
  const fixedDate = new Date('2026-12-12T13:00:00.000Z');
  const fixedClock: Clock = { now: () => fixedDate };

  it('unit: InMemoryTokenRevocationStore rejects revoked tokens inside authenticate', async () => {
    const tokenService = new JwtTokenService({
      secret: jwtSecret,
      expiresIn: '1h',
      clock: fixedClock,
    });
    const revocationStore = new InMemoryTokenRevocationStore();
    const testRouter = Router();
    testRouter.get(
      '/protected',
      authenticate(tokenService, revocationStore),
      (req: Request, res: Response) => {
        res.status(200).json({ user: req.user });
      },
    );

    const app = createApp({
      db: { ping: async () => undefined },
      clock: fixedClock,
      tokenVerifier: tokenService,
      tokenRevocationStore: revocationStore,
      testRouter,
    });

    const token = tokenService.sign({
      sub: '550e8400-e29b-41d4-a716-446655440000',
      role: 'USER',
    });

    const beforeRevoke = await request(app)
      .get('/api/_test/protected')
      .set('Authorization', `Bearer ${token}`);
    expect(beforeRevoke.status).toBe(200);

    await revocationStore.revoke(hashAuthToken(token), new Date(fixedDate.getTime() + 3600_000));

    const afterRevoke = await request(app)
      .get('/api/_test/protected')
      .set('Authorization', `Bearer ${token}`);
    expect(afterRevoke.status).toBe(401);
    expect(afterRevoke.body).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  describe('PostgreSQL integration (Group H backend)', () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error(
        'DATABASE_URL must be configured via .env.test for session integration tests',
      );
    }

    const prisma = createPrismaClient(databaseUrl);

    const buildSessionApp = (clock: Clock = fixedClock) => {
      const tokenService = new JwtTokenService({
        secret: jwtSecret,
        expiresIn: '1h',
        clock,
      });
      const revocationStore = new PrismaTokenRevocationStore(prisma);
      const testRouter = Router();
      testRouter.get(
        '/protected',
        authenticate(tokenService, revocationStore),
        (req: Request, res: Response) => {
          res.status(200).json({ user: req.user });
        },
      );

      return createApp({
        db: createDatabaseClient(prisma),
        clock,
        tokenVerifier: tokenService,
        tokenRevocationStore: revocationStore,
        authService: new AuthService({
          userRepository: new PrismaUserRepository(prisma),
          passwordHasher: new BcryptPasswordHasher(4),
          tokenService,
          tokenRevocationStore: revocationStore,
        }),
        testRouter,
      });
    };

    beforeEach(async () => {
      await prisma.revokedToken.deleteMany();
      await prisma.user.deleteMany();
    });

    afterAll(async () => {
      await prisma.revokedToken.deleteMany();
      await prisma.user.deleteMany();
      await prisma.$disconnect();
    });

    it('34. returning user with valid unrevoked token can visit across fresh app instances without re-login', async () => {
      const firstAppInstance = buildSessionApp();

      const registerRes = await request(firstAppInstance)
        .post('/api/auth/register')
        .send({ email: 'returning@example.com', password: 'Password123!' });
      expect(registerRes.status).toBe(201);

      const loginRes = await request(firstAppInstance)
        .post('/api/auth/login')
        .send({ email: 'returning@example.com', password: 'Password123!' });
      const { token, user } = loginRes.body as LoginResponseBody;
      expect(loginRes.status).toBe(200);

      // Simulate user returning after a server restart / fresh app instance without logging out.
      const freshAppInstance = buildSessionApp();

      const meRes = await request(freshAppInstance)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);
      const meBody = meRes.body as MeResponseBody;

      expect(meRes.status).toBe(200);
      expect(meBody).toEqual({
        user: {
          id: user.id,
          role: 'USER',
        },
      });

      const noTokenMeRes = await request(freshAppInstance).get('/api/auth/me');
      expect(noTokenMeRes.status).toBe(401);
      expect(noTokenMeRes.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    });

    it('35. POST /api/auth/logout requires auth, stores SHA-256 digest in DB, and revokes token across restarts', async () => {
      const app = buildSessionApp();

      const unauthLogout = await request(app).post('/api/auth/logout');
      expect(unauthLogout.status).toBe(401);
      expect(unauthLogout.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });

      await seedAdmin({
        userRepository: new PrismaUserRepository(prisma),
        passwordHasher: new BcryptPasswordHasher(4),
        adminEmail: 'admin@example.com',
        adminPassword: 'AdminPassword123!',
      });

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'admin@example.com', password: 'AdminPassword123!' });
      const { token } = loginRes.body as LoginResponseBody;

      const healthBefore = await request(app)
        .get('/api/health')
        .set('Authorization', `Bearer ${token}`);
      expect(healthBefore.status).toBe(200);

      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${token}`);
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.body).toEqual({ message: 'Logged out successfully' });

      const expectedHash = hashAuthToken(token);
      const revokedRecord = await prisma.revokedToken.findUnique({
        where: { tokenHash: expectedHash },
      });
      expect(revokedRecord).not.toBeNull();
      expect(revokedRecord?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(revokedRecord?.tokenHash).not.toBe(token);

      // Re-using the logged-out token on a brand-new app instance must still fail with 401.
      const restartedApp = buildSessionApp();
      for (const reqPromise of [
        request(restartedApp).get('/api/auth/me').set('Authorization', `Bearer ${token}`),
        request(restartedApp).get('/api/health').set('Authorization', `Bearer ${token}`),
        request(restartedApp).post('/api/auth/logout').set('Authorization', `Bearer ${token}`),
        request(restartedApp).get('/api/_test/protected').set('Authorization', `Bearer ${token}`),
      ]) {
        const res = await reqPromise;
        expect(res.status).toBe(401);
        expect(res.body).toEqual({
          statusCode: 401,
          code: 'UNAUTHORIZED',
          message: 'Unauthorized',
        });
      }
    });

    it('36. logging out one token does not break another active session or fresh login at the same timestamp', async () => {
      const app = buildSessionApp();

      await request(app)
        .post('/api/auth/register')
        .send({ email: 'multi@example.com', password: 'Password123!' });

      const login1 = await request(app)
        .post('/api/auth/login')
        .send({ email: 'multi@example.com', password: 'Password123!' });
      const login2 = await request(app)
        .post('/api/auth/login')
        .send({ email: 'multi@example.com', password: 'Password123!' });

      const token1 = (login1.body as LoginResponseBody).token;
      const token2 = (login2.body as LoginResponseBody).token;
      expect(token1).not.toBe(token2);

      const logout1 = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${token1}`);
      expect(logout1.status).toBe(200);

      const me1 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token1}`);
      expect(me1.status).toBe(401);

      const me2 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token2}`);
      expect(me2.status).toBe(200);

      const login3 = await request(app)
        .post('/api/auth/login')
        .send({ email: 'multi@example.com', password: 'Password123!' });
      const token3 = (login3.body as LoginResponseBody).token;
      const me3 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token3}`);
      expect(me3.status).toBe(200);
    });
  });
});
