const POSTGRES_PROTOCOLS = new Set(['postgres:', 'postgresql:']);

/**
 * Parses a PostgreSQL connection URL and extracts its database name without logging secrets.
 */
export const extractDatabaseName = (databaseUrl: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL');
  }

  if (!POSTGRES_PROTOCOLS.has(parsed.protocol)) {
    throw new Error('DATABASE_URL must use a postgres:// or postgresql:// scheme');
  }

  const rawName = parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
  const dbName = decodeURIComponent(rawName).trim();
  if (!dbName) {
    throw new Error('DATABASE_URL must include a non-empty database name');
  }

  return dbName;
};

/**
 * Ensures the target database URL points to a test database whose name ends in "_test".
 */
export const assertTestDatabaseUrl = (databaseUrl: string | undefined): string => {
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error('DATABASE_URL is required for tests and must end with _test');
  }

  const dbName = extractDatabaseName(databaseUrl.trim());
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run tests against non-test database "${dbName}": database name must end with _test`,
    );
  }

  return dbName;
};
