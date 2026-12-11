import { execFileSync } from 'node:child_process';
import path from 'node:path';
import dotenv from 'dotenv';
import { assertTestDatabaseUrl } from '../src/db/testGuard';

const backendRoot = path.resolve(__dirname, '..');
const envTestPath = path.join(backendRoot, '.env.test');

dotenv.config({
  path: envTestPath,
  override: true,
  quiet: true,
});

const testDatabaseUrl = process.env.DATABASE_URL;
const testDbName = assertTestDatabaseUrl(testDatabaseUrl);
if (!testDatabaseUrl) {
  throw new Error('DATABASE_URL is required in .env.test');
}

console.log(`Applying Prisma migrations to test database "${testDbName}"...`);

const prismaCliEntry = require.resolve('prisma/build/index.js');

execFileSync(process.execPath, [prismaCliEntry, 'migrate', 'deploy'], {
  cwd: backendRoot,
  env: {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
  },
  stdio: 'inherit',
});
