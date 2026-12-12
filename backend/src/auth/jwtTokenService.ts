import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { UnauthorizedError } from '../errors/AppError';
import type { Clock } from '../utils/clock';
import type { AuthTokenPayload, TokenService, VerifiedAuthToken } from './tokenService';

export interface JwtTokenServiceConfig {
  secret: string;
  expiresIn: string;
  clock?: Clock;
}

type JwtExpiresInValue = number | `${number}${'s' | 'm' | 'h' | 'd'}`;

const parseJwtExpiresIn = (raw: string): JwtExpiresInValue => {
  const trimmed = raw.trim();
  if (/^[1-9]\d*$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (/^[1-9]\d*[smhd]$/.test(trimmed)) {
    return trimmed as `${number}${'s' | 'm' | 'h' | 'd'}`;
  }
  throw new Error('Invalid JWT_EXPIRES_IN duration format');
};

const isCompleteJwt = (value: jwt.Jwt | jwt.JwtPayload | string): value is jwt.Jwt =>
  typeof value === 'object' && value !== null && 'header' in value && 'payload' in value;

/**
 * HS256 JWT token generator and verifier built with jsonwebtoken.
 */
export class JwtTokenService implements TokenService {
  private readonly secret: string;
  private readonly expiresIn: JwtExpiresInValue;
  private readonly clock?: Clock;

  constructor(config: JwtTokenServiceConfig) {
    if (config.secret.trim().length === 0) {
      throw new Error('JWT secret must not be empty');
    }
    this.secret = config.secret;
    this.expiresIn = parseJwtExpiresIn(config.expiresIn);
    this.clock = config.clock;
  }

  sign(payload: AuthTokenPayload): string {
    const claims = this.clock
      ? {
          sub: payload.sub,
          role: payload.role,
          iat: Math.floor(this.clock.now().getTime() / 1000),
        }
      : {
          sub: payload.sub,
          role: payload.role,
        };

    return jwt.sign(claims, this.secret, {
      algorithm: 'HS256',
      expiresIn: this.expiresIn,
      jwtid: randomUUID(),
    });
  }

  verify(token: string): VerifiedAuthToken {
    if (!token || token.trim().length === 0) {
      throw new UnauthorizedError('Invalid or expired token');
    }

    const clockTimestamp = this.clock ? Math.floor(this.clock.now().getTime() / 1000) : undefined;

    let decodedJwt: jwt.Jwt | jwt.JwtPayload | string;
    try {
      decodedJwt = jwt.verify(token, this.secret, {
        algorithms: ['HS256'],
        complete: true,
        ...(clockTimestamp !== undefined ? { clockTimestamp } : {}),
      });
    } catch {
      throw new UnauthorizedError('Invalid or expired token');
    }

    if (!isCompleteJwt(decodedJwt)) {
      throw new UnauthorizedError('Invalid token payload');
    }

    const { header, payload } = decodedJwt;
    if (header.alg !== 'HS256' || (header.typ !== undefined && header.typ !== 'JWT')) {
      throw new UnauthorizedError('Invalid token header');
    }

    if (typeof payload !== 'object' || payload === null) {
      throw new UnauthorizedError('Invalid token payload');
    }

    const sub = payload.sub;
    const role = payload['role'];
    const iat = payload.iat;
    const exp = payload.exp;
    const nbf = payload.nbf;
    const jti = payload.jti;

    if (
      typeof sub !== 'string' ||
      sub.trim().length === 0 ||
      (role !== 'USER' && role !== 'ADMIN') ||
      typeof iat !== 'number' ||
      !Number.isFinite(iat) ||
      typeof exp !== 'number' ||
      !Number.isFinite(exp) ||
      exp <= iat ||
      (nbf !== undefined && (typeof nbf !== 'number' || !Number.isFinite(nbf))) ||
      (jti !== undefined && (typeof jti !== 'string' || jti.trim().length === 0))
    ) {
      throw new UnauthorizedError('Invalid token claims');
    }

    return { sub, role, iat, exp };
  }
}
