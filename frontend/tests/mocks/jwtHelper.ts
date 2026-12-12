import type { UserRole } from '../../src/auth/authClient';

interface JwtPayloadInput {
  sub: string;
  role: UserRole;
  iat?: number;
  exp?: number;
  jti?: string;
}

/**
 * Builds a syntactically valid 3-segment base64url JWT string for tests.
 */
export const createTestJwt = (payload: JwtPayloadInput): string => {
  const nowSec = Math.floor(Date.now() / 1000);
  const iat = payload.iat ?? nowSec;
  const exp = payload.exp ?? nowSec + 3600;
  const headerSegment = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
    'base64url',
  );
  const payloadSegment = Buffer.from(
    JSON.stringify({
      sub: payload.sub,
      role: payload.role,
      iat,
      exp,
      jti: payload.jti ?? 'test-jti-1',
    }),
  ).toString('base64url');
  return `${headerSegment}.${payloadSegment}.test-signature`;
};
