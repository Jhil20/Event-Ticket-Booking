import jwt from 'jsonwebtoken';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import type { TokenService } from '../src/auth/tokenService';
import { UnauthorizedError } from '../src/errors/AppError';
import type { Clock } from '../src/utils/clock';

describe('UnauthorizedError and JwtTokenService', () => {
  const secret = 'super-secret-jwt-test-key';
  const userId = '550e8400-e29b-41d4-a716-446655440000';

  it('UnauthorizedError sets HTTP 401 and supports default or custom code', () => {
    const defaultErr = new UnauthorizedError();
    expect(defaultErr.statusCode).toBe(401);
    expect(defaultErr.code).toBe('UNAUTHORIZED');

    const credentialsErr = new UnauthorizedError(
      'Invalid email or password',
      'INVALID_CREDENTIALS',
    );
    expect(credentialsErr.statusCode).toBe(401);
    expect(credentialsErr.code).toBe('INVALID_CREDENTIALS');
    expect(credentialsErr.message).toBe('Invalid email or password');
  });

  it('signs HS256 JWT with sub, role, and deterministic Clock iat/exp for unit-suffixed and integer expiresIn', () => {
    const fixedDate = new Date('2026-12-11T12:00:00.000Z');
    const fixedClock: Clock = { now: () => fixedDate };
    const expectedIat = Math.floor(fixedDate.getTime() / 1000);

    const tokenService: TokenService = new JwtTokenService({
      secret,
      expiresIn: '1h',
      clock: fixedClock,
    });

    const token = tokenService.sign({ sub: userId, role: 'USER' });

    const decodedViaLib = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      clockTimestamp: expectedIat,
    }) as jwt.JwtPayload;
    expect(decodedViaLib.sub).toBe(userId);
    expect(decodedViaLib['role']).toBe('USER');
    expect(decodedViaLib.iat).toBe(expectedIat);
    expect(decodedViaLib.exp).toBe(expectedIat + 3600);

    const verified = tokenService.verify(token);
    expect(verified).toEqual({
      sub: userId,
      role: 'USER',
      iat: expectedIat,
      exp: expectedIat + 3600,
    });

    const numericSecondsService = new JwtTokenService({
      secret,
      expiresIn: '3600',
      clock: fixedClock,
    });
    const numericToken = numericSecondsService.sign({ sub: userId, role: 'ADMIN' });
    const verifiedNumeric = numericSecondsService.verify(numericToken);
    expect(verifiedNumeric.role).toBe('ADMIN');
    expect(verifiedNumeric.exp - verifiedNumeric.iat).toBe(3600);
  });

  it('rejects expired tokens with UnauthorizedError', () => {
    const issuedAtDate = new Date(Date.now() - 2 * 3600 * 1000);
    const pastClock: Clock = { now: () => issuedAtDate };

    const pastIssuer = new JwtTokenService({
      secret,
      expiresIn: '1h',
      clock: pastClock,
    });
    const expiredToken = pastIssuer.sign({ sub: userId, role: 'USER' });

    const currentVerifier = new JwtTokenService({
      secret,
      expiresIn: '1h',
    });

    expect(() => currentVerifier.verify(expiredToken)).toThrow(UnauthorizedError);
  });

  it('rejects tokens with wrong secret, malformed format, disallowed algorithm, or invalid claims', () => {
    const tokenService = new JwtTokenService({
      secret,
      expiresIn: '1h',
    });

    const otherSecretToken = jwt.sign({ sub: userId, role: 'USER' }, 'wrong-secret', {
      algorithm: 'HS256',
      expiresIn: '1h',
    });
    expect(() => tokenService.verify(otherSecretToken)).toThrow(UnauthorizedError);

    expect(() => tokenService.verify('not-a-valid-jwt')).toThrow(UnauthorizedError);
    expect(() => tokenService.verify('')).toThrow(UnauthorizedError);

    const hs512Token = jwt.sign({ sub: userId, role: 'USER' }, secret, {
      algorithm: 'HS512',
      expiresIn: '1h',
    });
    expect(() => tokenService.verify(hs512Token)).toThrow(UnauthorizedError);

    const missingSubToken = jwt.sign({ role: 'USER' }, secret, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });
    expect(() => tokenService.verify(missingSubToken)).toThrow(UnauthorizedError);

    const invalidRoleToken = jwt.sign({ sub: userId, role: 'SUPERUSER' }, secret, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });
    expect(() => tokenService.verify(invalidRoleToken)).toThrow(UnauthorizedError);
  });

  it('assigns unique jti per sign call and validates all JWT header, timing, and claim parameters', () => {
    const fixedDate = new Date('2026-12-12T10:00:00.000Z');
    const fixedClock: Clock = { now: () => fixedDate };
    const iat = Math.floor(fixedDate.getTime() / 1000);
    const tokenService = new JwtTokenService({
      secret,
      expiresIn: '1h',
      clock: fixedClock,
    });

    const tokenA = tokenService.sign({ sub: userId, role: 'USER' });
    const tokenB = tokenService.sign({ sub: userId, role: 'USER' });
    expect(tokenA).not.toBe(tokenB);

    const decodedA = jwt.verify(tokenA, secret, {
      algorithms: ['HS256'],
      clockTimestamp: iat,
    }) as jwt.JwtPayload;
    expect(typeof decodedA.jti).toBe('string');
    expect((decodedA.jti ?? '').length).toBeGreaterThan(0);

    const noExp = jwt.sign({ sub: userId, role: 'USER', iat }, secret, {
      algorithm: 'HS256',
    });
    expect(() => tokenService.verify(noExp)).toThrow(UnauthorizedError);

    const expBeforeIat = jwt.sign(
      { sub: userId, role: 'USER', iat: iat + 100, exp: iat + 50 },
      secret,
      {
        algorithm: 'HS256',
      },
    );
    expect(() => tokenService.verify(expBeforeIat)).toThrow(UnauthorizedError);

    const blankSub = jwt.sign({ sub: '   ', role: 'USER', iat, exp: iat + 3600 }, secret, {
      algorithm: 'HS256',
    });
    expect(() => tokenService.verify(blankSub)).toThrow(UnauthorizedError);

    const blankJti = jwt.sign(
      { sub: userId, role: 'USER', iat, exp: iat + 3600, jti: '  ' },
      secret,
      { algorithm: 'HS256' },
    );
    expect(() => tokenService.verify(blankJti)).toThrow(UnauthorizedError);
  });
});
