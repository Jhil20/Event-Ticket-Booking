import type { UserRole } from './authClient';

export interface UntrustedJwtPayload {
  sub: string;
  role: UserRole;
  exp: number;
  iat?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decodeBase64Url = (segment: string): string | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    return null;
  }

  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (padded.length % 4)) % 4;
  const base64 = `${padded}${'='.repeat(paddingLength)}`;

  try {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
};

/**
 * Parses a JWT payload in the browser purely as an untrusted client pre-check and expiry hint.
 *
 * SECURITY NOTE: Decoding a JWT in the browser proves nothing and is NEVER a security check.
 * Signatures and revocations are verified exclusively by the backend (`GET /api/auth/me` and protected endpoints).
 */
export const parseUntrustedJwtPayload = (token: string): UntrustedJwtPayload | null => {
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const segments = trimmed.split('.');
  if (segments.length !== 3 || !segments[0] || !segments[1] || !segments[2]) {
    return null;
  }

  const decodedPayload = decodeBase64Url(segments[1]);
  if (!decodedPayload) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedPayload);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }

  const sub = parsed['sub'];
  const role = parsed['role'];
  const exp = parsed['exp'];
  const iat = parsed['iat'];

  if (
    typeof sub !== 'string' ||
    sub.trim().length === 0 ||
    (role !== 'USER' && role !== 'ADMIN') ||
    typeof exp !== 'number' ||
    !Number.isFinite(exp)
  ) {
    return null;
  }

  if (iat !== undefined && (typeof iat !== 'number' || !Number.isFinite(iat) || exp <= iat)) {
    return null;
  }

  return {
    sub,
    role,
    exp,
    ...(typeof iat === 'number' ? { iat } : {}),
  };
};

/**
 * Checks whether an untrusted decoded payload timestamp is expired relative to `nowMs`.
 */
export const isJwtExpired = (
  payload: Pick<UntrustedJwtPayload, 'exp'>,
  nowMs: number = Date.now(),
): boolean => payload.exp * 1000 <= nowMs;
