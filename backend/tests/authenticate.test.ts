import { Router, type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import type { AuthenticatedUser, TokenVerifier } from '../src/auth/tokenService';
import { authenticate, extractBearerToken } from '../src/middleware/authenticate';
import { UnauthorizedError } from '../src/errors/AppError';
import type { Clock } from '../src/utils/clock';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

interface ProtectedBody {
  user: AuthenticatedUser | undefined;
}

describe('authenticate middleware — Group A (token extraction)', () => {
  const jwtSecret = 'authenticate-test-secret';
  const fixedDate = new Date('2026-12-12T08:00:00.000Z');
  const fixedClock: Clock = {
    now: () => fixedDate,
  };

  const buildExtractionApp = (tokenVerifier: TokenVerifier) => {
    const testRouter = Router();
    testRouter.get('/protected', authenticate(tokenVerifier), (req: Request, res: Response) => {
      res.status(200).json({ user: req.user });
    });

    return createApp({
      db: { ping: async () => undefined },
      clock: fixedClock,
      testRouter,
    });
  };

  const tokenService = new JwtTokenService({
    secret: jwtSecret,
    expiresIn: '1h',
    clock: fixedClock,
  });

  const validJwt = tokenService.sign({
    sub: '550e8400-e29b-41d4-a716-446655440000',
    role: 'USER',
  });

  it('1. missing Authorization header returns 401 in the unified error shape', async () => {
    const app = buildExtractionApp(tokenService);

    const response = await request(app).get('/api/_test/protected');
    const body = response.body as ErrorBody;

    expect(response.status).toBe(401);
    expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
    expect(body.statusCode).toBe(401);
    expect(body.code).toBe('UNAUTHORIZED');
    expect(body.message).toBe('Unauthorized');
  });

  it('2. header without the Bearer scheme (e.g. Basic or raw token) returns 401', async () => {
    const app = buildExtractionApp(tokenService);

    for (const header of ['Basic dXNlcjpwYXNz', `Token ${validJwt}`, validJwt]) {
      const response = await request(app).get('/api/_test/protected').set('Authorization', header);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    }
  });

  it('3. "Bearer" with no token returns 401', async () => {
    const app = buildExtractionApp(tokenService);

    for (const header of ['Bearer', 'Bearer ', 'bearer', 'bearer ']) {
      const response = await request(app).get('/api/_test/protected').set('Authorization', header);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    }
  });

  it('4. extra spaces or extra parts in the Authorization header return 401', async () => {
    const app = buildExtractionApp(tokenService);

    const malformedHeaders = [
      `Bearer  ${validJwt}`,
      `Bearer ${validJwt} extra`,
      `extra Bearer ${validJwt}`,
      `Bearer\t${validJwt}`,
      `Bearer ${validJwt}\textra`,
    ];

    for (const header of malformedHeaders) {
      const response = await request(app).get('/api/_test/protected').set('Authorization', header);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    }

    // Node HTTP strips leading/trailing header OWS on the wire; verify extractBearerToken also rejects them directly.
    for (const paddedHeader of [` Bearer ${validJwt}`, `Bearer ${validJwt} `]) {
      expect(() => extractBearerToken(paddedHeader)).toThrow(UnauthorizedError);
    }
  });

  it('5. malformed token (not three non-empty segments) returns 401', async () => {
    const permissiveVerifier: TokenVerifier = {
      verify: () => ({
        sub: '550e8400-e29b-41d4-a716-446655440000',
        role: 'USER',
        iat: 1000,
        exp: 4600,
      }),
    };
    const app = buildExtractionApp(permissiveVerifier);

    const badTokens = ['not-a-jwt', 'a.b', 'a.b.c.d', '..', '.b.c', 'a..c', 'a.b.'];
    for (const token of badTokens) {
      const response = await request(app)
        .get('/api/_test/protected')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    }
  });

  it('5b. Bearer scheme is case-insensitive for valid tokens', async () => {
    const app = buildExtractionApp(tokenService);

    for (const scheme of ['Bearer', 'bearer', 'BEARER', 'BeArEr']) {
      const response = await request(app)
        .get('/api/_test/protected')
        .set('Authorization', `${scheme} ${validJwt}`);
      const body = response.body as ProtectedBody;

      expect(response.status).toBe(200);
      expect(body.user).toEqual({
        id: '550e8400-e29b-41d4-a716-446655440000',
        role: 'USER',
      });
    }
  });
});

describe('authenticate middleware — Group B (full JWT parameter validation)', () => {
  const jwtSecret = 'authenticate-validation-secret';
  const userId = '550e8400-e29b-41d4-a716-446655440000';
  const baseDate = new Date('2026-12-12T10:00:00.000Z');
  const baseUnix = Math.floor(baseDate.getTime() / 1000);

  const encodeBase64Url = (value: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

  const buildValidationApp = (clock: Clock = { now: () => baseDate }) => {
    const tokenService = new JwtTokenService({
      secret: jwtSecret,
      expiresIn: '1h',
      clock,
    });
    const testRouter = Router();
    testRouter.get('/protected', authenticate(tokenService), (req: Request, res: Response) => {
      res.status(200).json({ user: req.user });
    });

    return {
      tokenService,
      app: createApp({
        db: { ping: async () => undefined },
        clock,
        testRouter,
      }),
    };
  };

  it('6. token signed with a different secret returns 401', async () => {
    const { app } = buildValidationApp();
    const otherSecretToken = jwt.sign({ sub: userId, role: 'USER' }, 'wrong-secret', {
      algorithm: 'HS256',
      expiresIn: '1h',
    });

    const response = await request(app)
      .get('/api/_test/protected')
      .set('Authorization', `Bearer ${otherSecretToken}`);

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  it('7. expired token returns 401 using injected Clock (no sleep)', async () => {
    let currentTime = baseDate;
    const mutableClock: Clock = { now: () => currentTime };
    const { app, tokenService } = buildValidationApp(mutableClock);

    const token = tokenService.sign({ sub: userId, role: 'USER' });

    const beforeExpiry = await request(app)
      .get('/api/_test/protected')
      .set('Authorization', `Bearer ${token}`);
    expect(beforeExpiry.status).toBe(200);

    // Advance Clock past 1h expiry without sleeping.
    currentTime = new Date(baseDate.getTime() + 3601 * 1000);

    const afterExpiry = await request(app)
      .get('/api/_test/protected')
      .set('Authorization', `Bearer ${token}`);
    expect(afterExpiry.status).toBe(401);
    expect(afterExpiry.body).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  it('8. token with alg "none" (unsigned or with dummy signature) returns 401', async () => {
    const { app } = buildValidationApp();
    const header = encodeBase64Url({ alg: 'none', typ: 'JWT' });
    const payload = encodeBase64Url({
      sub: userId,
      role: 'ADMIN',
      iat: baseUnix,
      exp: baseUnix + 3600,
    });

    for (const algNoneToken of [`${header}.${payload}.`, `${header}.${payload}.dummy-sig`]) {
      const response = await request(app)
        .get('/api/_test/protected')
        .set('Authorization', `Bearer ${algNoneToken}`);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    }
  });

  it('9. token signed with HS512 returns 401 (HS256 algorithm pinned)', async () => {
    const { app } = buildValidationApp();
    const hs512Token = jwt.sign(
      { sub: userId, role: 'USER', iat: baseUnix, exp: baseUnix + 3600 },
      jwtSecret,
      { algorithm: 'HS512' },
    );

    const response = await request(app)
      .get('/api/_test/protected')
      .set('Authorization', `Bearer ${hs512Token}`);

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  it('10. token missing or blank user id (sub) claim returns 401', async () => {
    const { app } = buildValidationApp();
    const missingSub = jwt.sign({ role: 'USER', iat: baseUnix, exp: baseUnix + 3600 }, jwtSecret, {
      algorithm: 'HS256',
    });
    const blankSub = jwt.sign(
      { sub: '   ', role: 'USER', iat: baseUnix, exp: baseUnix + 3600 },
      jwtSecret,
      { algorithm: 'HS256' },
    );

    for (const badToken of [missingSub, blankSub]) {
      const response = await request(app)
        .get('/api/_test/protected')
        .set('Authorization', `Bearer ${badToken}`);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    }
  });

  it('11. token missing the role claim returns 401', async () => {
    const { app } = buildValidationApp();
    const missingRole = jwt.sign({ sub: userId, iat: baseUnix, exp: baseUnix + 3600 }, jwtSecret, {
      algorithm: 'HS256',
    });

    const response = await request(app)
      .get('/api/_test/protected')
      .set('Authorization', `Bearer ${missingRole}`);

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  it('12. token with an unknown role value returns 401', async () => {
    const { app } = buildValidationApp();
    for (const badRole of ['SUPERADMIN', 'guest', 123]) {
      const badRoleToken = jwt.sign(
        { sub: userId, role: badRole, iat: baseUnix, exp: baseUnix + 3600 },
        jwtSecret,
        { algorithm: 'HS256' },
      );

      const response = await request(app)
        .get('/api/_test/protected')
        .set('Authorization', `Bearer ${badRoleToken}`);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    }
  });

  it('12b. rejects missing/invalid exp, iat, nbf, jti, or header typ parameters with 401', async () => {
    const { app } = buildValidationApp();

    const missingExp = jwt.sign({ sub: userId, role: 'USER', iat: baseUnix }, jwtSecret, {
      algorithm: 'HS256',
    });
    const missingIat = jwt.sign({ sub: userId, role: 'USER', exp: baseUnix + 3600 }, jwtSecret, {
      algorithm: 'HS256',
      noTimestamp: true,
    });
    const expNotAfterIat = jwt.sign(
      { sub: userId, role: 'USER', iat: baseUnix + 1000, exp: baseUnix + 1000 },
      jwtSecret,
      { algorithm: 'HS256' },
    );
    const futureNbf = jwt.sign(
      { sub: userId, role: 'USER', iat: baseUnix, exp: baseUnix + 3600, nbf: baseUnix + 60 },
      jwtSecret,
      { algorithm: 'HS256' },
    );
    const blankJti = jwt.sign(
      { sub: userId, role: 'USER', iat: baseUnix, exp: baseUnix + 3600, jti: '   ' },
      jwtSecret,
      { algorithm: 'HS256' },
    );
    const invalidTyp = jwt.sign(
      { sub: userId, role: 'USER', iat: baseUnix, exp: baseUnix + 3600 },
      jwtSecret,
      { algorithm: 'HS256', header: { alg: 'HS256', typ: 'text/plain' } },
    );

    for (const token of [missingExp, missingIat, expNotAfterIat, futureNbf, blankJti, invalidTyp]) {
      const response = await request(app)
        .get('/api/_test/protected')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    }
  });

  it('13. every 401 failure across extraction and validation returns the exact same message', async () => {
    let currentTime = baseDate;
    const mutableClock: Clock = { now: () => currentTime };
    const { app, tokenService } = buildValidationApp(mutableClock);

    const expiredToken = tokenService.sign({ sub: userId, role: 'USER' });
    currentTime = new Date(baseDate.getTime() + 3601 * 1000);

    const failureRequests = [
      request(app).get('/api/_test/protected'),
      request(app).get('/api/_test/protected').set('Authorization', 'Basic dXNlcjpwYXNz'),
      request(app).get('/api/_test/protected').set('Authorization', 'Bearer'),
      request(app).get('/api/_test/protected').set('Authorization', 'Bearer  a.b.c'),
      request(app).get('/api/_test/protected').set('Authorization', 'Bearer not-three-segments'),
      request(app)
        .get('/api/_test/protected')
        .set(
          'Authorization',
          `Bearer ${jwt.sign({ sub: userId, role: 'USER' }, 'other', { algorithm: 'HS256', expiresIn: '1h' })}`,
        ),
      request(app).get('/api/_test/protected').set('Authorization', `Bearer ${expiredToken}`),
      request(app)
        .get('/api/_test/protected')
        .set(
          'Authorization',
          `Bearer ${encodeBase64Url({ alg: 'none', typ: 'JWT' })}.${encodeBase64Url({ sub: userId, role: 'USER', iat: baseUnix, exp: baseUnix + 7200 })}.`,
        ),
      request(app)
        .get('/api/_test/protected')
        .set(
          'Authorization',
          `Bearer ${jwt.sign({ sub: userId, role: 'USER', iat: baseUnix, exp: baseUnix + 7200 }, jwtSecret, { algorithm: 'HS512' })}`,
        ),
      request(app)
        .get('/api/_test/protected')
        .set(
          'Authorization',
          `Bearer ${jwt.sign({ role: 'USER', iat: baseUnix, exp: baseUnix + 7200 }, jwtSecret, { algorithm: 'HS256' })}`,
        ),
      request(app)
        .get('/api/_test/protected')
        .set(
          'Authorization',
          `Bearer ${jwt.sign({ sub: userId, iat: baseUnix, exp: baseUnix + 7200 }, jwtSecret, { algorithm: 'HS256' })}`,
        ),
      request(app)
        .get('/api/_test/protected')
        .set(
          'Authorization',
          `Bearer ${jwt.sign({ sub: userId, role: 'INVALID', iat: baseUnix, exp: baseUnix + 7200 }, jwtSecret, { algorithm: 'HS256' })}`,
        ),
    ];

    const responses = await Promise.all(failureRequests);
    const baselineBody = responses[0]?.body as ErrorBody;
    expect(baselineBody).toEqual({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });

    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual(baselineBody);
    }
  });

  it('14. a valid token sets req.user to exactly { id, role } with no passwordHash or extra fields', async () => {
    const { app } = buildValidationApp();
    const tokenWithExtraClaims = jwt.sign(
      {
        sub: userId,
        role: 'ADMIN',
        iat: baseUnix,
        exp: baseUnix + 3600,
        passwordHash: '$2b$10$leakedHashValue',
        email: 'admin@example.com',
        extraClaim: 'should-not-leak',
      },
      jwtSecret,
      { algorithm: 'HS256' },
    );

    const response = await request(app)
      .get('/api/_test/protected')
      .set('Authorization', `Bearer ${tokenWithExtraClaims}`);
    const body = response.body as ProtectedBody;

    expect(response.status).toBe(200);
    expect(body.user).toEqual({
      id: userId,
      role: 'ADMIN',
    });
    expect(Object.keys(body.user ?? {}).sort()).toEqual(['id', 'role']);
    expect(response.text).not.toContain('passwordHash');
    expect(response.text).not.toContain('should-not-leak');
  });
});
