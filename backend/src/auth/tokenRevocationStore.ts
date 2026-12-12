import { createHash } from 'node:crypto';

/**
 * Computes a deterministic SHA-256 hex digest so raw JWT strings are never stored at rest.
 */
export const hashAuthToken = (token: string): string =>
  createHash('sha256').update(token, 'utf8').digest('hex');

/**
 * Persistence contract for tracking logged-out JWT digests until expiration.
 */
export interface TokenRevocationStore {
  revoke(tokenHash: string, expiresAt: Date): Promise<void>;
  isRevoked(tokenHash: string): Promise<boolean>;
}

/**
 * In-memory TokenRevocationStore for isolated tests without PostgreSQL.
 */
export class InMemoryTokenRevocationStore implements TokenRevocationStore {
  private readonly revoked = new Map<string, Date>();

  async revoke(tokenHash: string, expiresAt: Date): Promise<void> {
    this.revoked.set(tokenHash, expiresAt);
  }

  async isRevoked(tokenHash: string): Promise<boolean> {
    return this.revoked.has(tokenHash);
  }
}
