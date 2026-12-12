import { Router, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { AuthService } from '../src/auth/authService';
import { BcryptPasswordHasher } from '../src/auth/bcryptPasswordHasher';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import type { TokenVerifier } from '../src/auth/tokenService';
import { ForbiddenError, UnauthorizedError } from '../src/errors/AppError';
import { authenticate } from '../src/middleware/authenticate';
import { requireRole } from '../src/middleware/requireRole';
import type { CreateUserInput, UserRecord } from '../src/repositories/userRepository';
import type { Clock } from '../src/utils/clock';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

describe('requireRole middleware, public routes, and protected health API (Groups D, E, G)', () => {
  const jwtSecret = 'require-role-test-secret';
  const fixedDate = new Date('2026-12-12T11:00:00.000Z');
  const fixedClock: Clock = { now: () => fixedDate };

  const buildRoleTestApp = () => {
    const tokenService = new JwtTokenService({
      secret: jwtSecret,
      expiresIn: '1h',
      clock: fixedClock,
    });
    const passwordHasher = new BcryptPasswordHasher(4);
    const storedUsers = new Map<string, UserRecord>();

    const authService = new AuthService({
      userRepository: {
        findByEmail: async (email: string) => storedUsers.get(email) ?? null,
        create: async (input: CreateUserInput): Promise<UserRecord> => {
          const record: UserRecord = {
            id: '550e8400-e29b-41d4-a716-446655440010',
            email: input.email,
            passwordHash: input.passwordHash,
            role: 'USER',
            createdAt: fixedDate,
          };
          storedUsers.set(input.email, record);
          return record;
        },
      },
      passwordHasher,
      tokenService,
    });

    const testRouter = Router();
    testRouter.get('/any-user', authenticate(tokenService), (req: Request, res: Response) => {
      res.status(200).json({ user: req.user });
    });
    testRouter.get(
      '/admin',
      authenticate(tokenService),
      requireRole('ADMIN'),
      (req: Request, res: Response) => {
        res.status(200).json({ user: req.user });
      },
    );
    testRouter.get(
      '/user-only',
      authenticate(tokenService),
      requireRole('USER'),
      (req: Request, res: Response) => {
        res.status(200).json({ user: req.user });
      },
    );
    testRouter.get('/missing-auth-admin', requireRole('ADMIN'), (req: Request, res: Response) => {
      res.status(200).json({ user: req.user });
    });

    const app = createApp({
      db: { ping: async () => undefined },
      clock: fixedClock,
      authService,
      tokenVerifier: tokenService,
      testRouter,
    });

    const userToken = tokenService.sign({
      sub: '550e8400-e29b-41d4-a716-446655440001',
      role: 'USER',
    });
    const adminToken = tokenService.sign({
      sub: '550e8400-e29b-41d4-a716-446655440002',
      role: 'ADMIN',
    });

    return { app, userToken, adminToken };
  };

  it('17. no token on an admin route returns 401, not 403', async () => {
    const { app } = buildRoleTestApp();

    const response = await request(app).get('/api/_test/admin');
    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  it('18. USER on an admin route returns 403', async () => {
    const { app, userToken } = buildRoleTestApp();

    const response = await request(app)
      .get('/api/_test/admin')
      .set('Authorization', `Bearer ${userToken}`);

    expect(response.status).toBe(403);
  });

  it('19. ADMIN on an admin route succeeds', async () => {
    const { app, adminToken } = buildRoleTestApp();

    const response = await request(app)
      .get('/api/_test/admin')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      user: {
        id: '550e8400-e29b-41d4-a716-446655440002',
        role: 'ADMIN',
      },
    });
  });

  it('19b. ADMIN on requireRole(USER) returns 403 while USER succeeds and both pass authenticate-only', async () => {
    const { app, userToken, adminToken } = buildRoleTestApp();

    const adminOnUserOnly = await request(app)
      .get('/api/_test/user-only')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminOnUserOnly.status).toBe(403);

    const userOnUserOnly = await request(app)
      .get('/api/_test/user-only')
      .set('Authorization', `Bearer ${userToken}`);
    expect(userOnUserOnly.status).toBe(200);

    const adminOnAny = await request(app)
      .get('/api/_test/any-user')
      .set('Authorization', `Bearer ${adminToken}`);
    const userOnAny = await request(app)
      .get('/api/_test/any-user')
      .set('Authorization', `Bearer ${userToken}`);
    expect(adminOnAny.status).toBe(200);
    expect(userOnAny.status).toBe(200);
  });

  it('20. requireRole used without authenticate before it returns 401, not a 500 crash', async () => {
    const { app } = buildRoleTestApp();

    const response = await request(app).get('/api/_test/missing-auth-admin');
    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  it('21. 403 response uses the error shape and does not name the required role', async () => {
    const { app, userToken } = buildRoleTestApp();

    const response = await request(app)
      .get('/api/_test/admin')
      .set('Authorization', `Bearer ${userToken}`);
    const body = response.body as ErrorBody;

    expect(response.status).toBe(403);
    expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(body.statusCode).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(body.message.length).toBeGreaterThan(0);
    expect(body.message).not.toMatch(/admin/i);
    expect(body.message).not.toMatch(/user/i);
  });

  it('22. unit tests for authenticate and requireRole using fake TokenVerifier and fake req/res (no DB, no HTTP)', () => {
    const verifyMock = jest.fn((token: string) => {
      if (token === 'valid.admin.jwt') {
        return {
          sub: '550e8400-e29b-41d4-a716-446655440099',
          role: 'ADMIN' as const,
          iat: 1000,
          exp: 4600,
        };
      }
      throw new Error('bad token');
    });
    const fakeVerifier: TokenVerifier = { verify: verifyMock };

    const createFakeReq = (authorizationHeader?: string): Request => {
      const reqStub = {
        get: (headerName: string) =>
          headerName.toLowerCase() === 'authorization' ? authorizationHeader : undefined,
        user: undefined as Request['user'],
      };
      return reqStub as unknown as Request;
    };
    const fakeRes = {} as unknown as Response;

    const authMiddleware = authenticate(fakeVerifier);
    const adminMiddleware = requireRole('ADMIN');

    // Valid token -> sets req.user and calls next() with no error
    const validReq = createFakeReq('Bearer valid.admin.jwt');
    const validNext = jest.fn() as unknown as NextFunction;
    authMiddleware(validReq, fakeRes, validNext);

    expect(verifyMock).toHaveBeenCalledWith('valid.admin.jwt');
    expect(validReq.user).toEqual({
      id: '550e8400-e29b-41d4-a716-446655440099',
      role: 'ADMIN',
    });
    expect(validNext).toHaveBeenCalledTimes(1);
    expect(validNext).toHaveBeenCalledWith();

    // Invalid token -> forwards UnauthorizedError without setting req.user
    const badReq = createFakeReq('Bearer invalid.jwt.token');
    const badNextCalls: unknown[] = [];
    const badNext: NextFunction = (err?: unknown) => {
      badNextCalls.push(err);
    };
    authMiddleware(badReq, fakeRes, badNext);

    expect(badReq.user).toBeUndefined();
    expect(badNextCalls).toHaveLength(1);
    expect(badNextCalls[0]).toBeInstanceOf(UnauthorizedError);

    // requireRole success when req.user matches
    const roleOkNext = jest.fn() as unknown as NextFunction;
    adminMiddleware(validReq, fakeRes, roleOkNext);
    expect(roleOkNext).toHaveBeenCalledTimes(1);
    expect(roleOkNext).toHaveBeenCalledWith();

    // requireRole mismatch -> forwards ForbiddenError
    const userReq = createFakeReq();
    userReq.user = { id: 'user-1', role: 'USER' };
    const forbiddenCalls: unknown[] = [];
    adminMiddleware(userReq, fakeRes, (err?: unknown) => {
      forbiddenCalls.push(err);
    });
    expect(forbiddenCalls).toHaveLength(1);
    expect(forbiddenCalls[0]).toBeInstanceOf(ForbiddenError);

    // requireRole without req.user -> forwards UnauthorizedError
    const missingUserReq = createFakeReq();
    const unauthCalls: unknown[] = [];
    adminMiddleware(missingUserReq, fakeRes, (err?: unknown) => {
      unauthCalls.push(err);
    });
    expect(unauthCalls).toHaveLength(1);
    expect(unauthCalls[0]).toBeInstanceOf(UnauthorizedError);
  });

  it('23. register, login, and unknown routes stay public with no token', async () => {
    const { app } = buildRoleTestApp();

    const registerRes = await request(app)
      .post('/api/auth/register')
      .send({ email: 'public@example.com', password: 'Password123!' });
    expect(registerRes.status).toBe(201);

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'public@example.com', password: 'Password123!' });
    expect(loginRes.status).toBe(200);

    const unknownRes = await request(app).get('/api/unknown-route');
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.body).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Route not found',
    });
  });

  it('31 & 32. GET /api/health returns 401 without token and 403 for USER', async () => {
    const { app, userToken } = buildRoleTestApp();

    const noTokenRes = await request(app).get('/api/health');
    expect(noTokenRes.status).toBe(401);
    expect(noTokenRes.body).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });

    const userRes = await request(app)
      .get('/api/health')
      .set('Authorization', `Bearer ${userToken}`);
    expect(userRes.status).toBe(403);
    expect(userRes.body).toEqual({
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Forbidden',
    });
  });
});
