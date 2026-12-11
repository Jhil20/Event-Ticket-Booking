import { PrismaClient } from '@prisma/client';

/**
 * Minimal database connectivity contract required by the API skeleton.
 */
export interface DatabaseClient {
  ping(): Promise<void>;
}

/**
 * Creates a PrismaClient configured with the validated DATABASE_URL.
 */
export const createPrismaClient = (databaseUrl: string): PrismaClient =>
  new PrismaClient({
    datasourceUrl: databaseUrl,
  });

/**
 * Wraps a PrismaClient in the narrow DatabaseClient interface used by the HTTP layer.
 */
export const createDatabaseClient = (prisma: PrismaClient): DatabaseClient => ({
  ping: async () => {
    await prisma.$queryRaw`SELECT 1`;
  },
});
