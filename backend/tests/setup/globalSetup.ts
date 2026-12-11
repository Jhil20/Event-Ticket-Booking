import path from 'node:path';
import dotenv from 'dotenv';
import { assertTestDatabaseUrl } from '../../src/db/testGuard';

/**
 * Validates that the active test environment points to a database whose name ends with "_test".
 */
export const ensureSafeTestEnvironment = (
  env: Record<string, string | undefined> = process.env,
): string => assertTestDatabaseUrl(env.DATABASE_URL);

/**
 * Jest global setup loading .env.test and aborting immediately if a non-test DB is configured.
 */
export default async function globalSetup(): Promise<void> {
  dotenv.config({
    path: path.resolve(__dirname, '../../.env.test'),
    quiet: true,
  });

  ensureSafeTestEnvironment(process.env);
}
