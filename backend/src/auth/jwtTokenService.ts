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
    });
  }

  verify(token: string): VerifiedAuthToken {
    if (!token || token.trim().length === 0) {
      throw new UnauthorizedError('Invalid or expired token');
    }

    const clockTimestamp = this.clock ? Math.floor(this.clock.now().getTime() / 1000) : undefined;

    let decoded: string | jwt.JwtPayload;
    try {
      decoded = jwt.verify(token, this.secret, {
        algorithms: ['HS256'],
        ...(clockTimestamp !== undefined ? { clockTimestamp } : {}),
      });
    } catch {
      throw new UnauthorizedError('Invalid or expired token');
    }

    if (typeof decoded !== 'object' || decoded === null) {
      throw new UnauthorizedError('Invalid token payload');
    }

    const sub = decoded.sub;
    const role = decoded['role'];
    const iat = decoded.iat;
    const exp = decoded.exp;

    if (
      typeof sub !== 'string' ||
      sub.length === 0 ||
      (role !== 'USER' && role !== 'ADMIN') ||
      typeof iat !== 'number' ||
      typeof exp !== 'number'
    ) {
      throw new UnauthorizedError('Invalid token claims');
    }

    return { sub, role, iat, exp };
  }
}
