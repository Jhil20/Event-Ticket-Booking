import { BcryptPasswordHasher } from '../src/auth/bcryptPasswordHasher';
import { loadSeedConfig, parseSeedConfig } from '../src/config/env';
import { createPrismaClient } from '../src/db/prisma';
import { PrismaUserRepository } from '../src/repositories/prismaUserRepository';
import { seedAdmin, type SeedAdminResult } from '../src/seed/seedAdmin';

export interface SeedCliOptions {
  rawEnv?: Record<string, string | undefined>;
  saltRounds?: number;
}

/**
 * Validates seed environment variables, connects to PostgreSQL, and runs idempotent admin seeding.
 */
export const runSeedAdminCli = async (options: SeedCliOptions = {}): Promise<SeedAdminResult> => {
  const config = options.rawEnv ? parseSeedConfig(options.rawEnv) : loadSeedConfig();
  const prisma = createPrismaClient(config.databaseUrl);

  try {
    await prisma.$connect();
    return await seedAdmin({
      userRepository: new PrismaUserRepository(prisma),
      passwordHasher: new BcryptPasswordHasher(options.saltRounds),
      adminEmail: config.adminEmail,
      adminPassword: config.adminPassword,
    });
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
};

if (require.main === module) {
  runSeedAdminCli()
    .then((result) => {
      console.log(`Admin seed ${result.status} for ${result.user.email} (${result.user.role}).`);
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'Unknown seed failure';
      console.error(`Failed to seed admin: ${message}`);
      process.exit(1);
    });
}
