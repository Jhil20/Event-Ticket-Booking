import type { PrismaClient } from '@prisma/client';
import type { TokenRevocationStore } from '../auth/tokenRevocationStore';

/**
 * PostgreSQL-backed TokenRevocationStore persisting revoked token digests across restarts.
 */
export class PrismaTokenRevocationStore implements TokenRevocationStore {
  constructor(private readonly prisma: PrismaClient) {}

  async revoke(tokenHash: string, expiresAt: Date): Promise<void> {
    await this.prisma.revokedToken.upsert({
      where: { tokenHash },
      update: { expiresAt },
      create: { tokenHash, expiresAt },
    });
  }

  async isRevoked(tokenHash: string): Promise<boolean> {
    const existing = await this.prisma.revokedToken.findUnique({
      where: { tokenHash },
      select: { tokenHash: true },
    });

    return existing !== null;
  }
}
