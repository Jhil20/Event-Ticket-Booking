import type { UserRole } from '../repositories/userRepository';

export interface AuthTokenPayload {
  sub: string;
  role: UserRole;
}

export interface VerifiedAuthToken extends AuthTokenPayload {
  iat: number;
  exp: number;
}

/**
 * Contract for signing and verifying authentication tokens.
 */
export interface TokenService {
  sign(payload: AuthTokenPayload): string;
  verify(token: string): VerifiedAuthToken;
}
