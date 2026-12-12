import type { UserRole } from '../repositories/userRepository';

export interface AuthenticatedUser {
  id: string;
  role: UserRole;
}

export interface AuthTokenPayload {
  sub: string;
  role: UserRole;
}

export interface VerifiedAuthToken extends AuthTokenPayload {
  iat: number;
  exp: number;
}

/**
 * Narrow contract for verifying authentication tokens.
 */
export interface TokenVerifier {
  verify(token: string): VerifiedAuthToken;
}

/**
 * Contract for signing and verifying authentication tokens.
 */
export interface TokenService extends TokenVerifier {
  sign(payload: AuthTokenPayload): string;
}
