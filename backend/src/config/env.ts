import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
import { MAX_EMAIL_LENGTH } from '../auth/authSchemas';
import { MAX_PASSWORD_UTF8_BYTES } from '../auth/passwordHasher';
import { assertTestDatabaseUrl, extractDatabaseName } from '../db/testGuard';

export const DEFAULT_PORT = 3000;
const JWT_EXPIRES_IN_PATTERN = /^[1-9]\d*[smhd]?$/;

export type NodeEnv = 'development' | 'test' | 'production';

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  adminEmail?: string;
}

export interface SeedConfig {
  nodeEnv: NodeEnv;
  databaseUrl: string;
  adminEmail: string;
  adminPassword: string;
}

const emptyToUndefined = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
};

const nodeEnvSchema = z.preprocess(
  (val) => (typeof val === 'string' ? emptyToUndefined(val) : val),
  z.enum(['development', 'test', 'production']).default('development'),
);

const databaseUrlSchema = z.preprocess(
  (val) => (typeof val === 'string' ? emptyToUndefined(val) : val),
  z
    .string({ error: 'Missing required environment variable: DATABASE_URL' })
    .superRefine((url, ctx) => {
      try {
        extractDatabaseName(url);
      } catch (err) {
        ctx.addIssue({
          code: 'custom',
          message: err instanceof Error ? err.message : 'Invalid DATABASE_URL',
        });
      }
    }),
);

const requiredAdminEmailSchema = z.preprocess(
  (val) => (typeof val === 'string' ? emptyToUndefined(val)?.toLowerCase() : val),
  z.string({ error: 'Missing required environment variable: ADMIN_EMAIL' }).pipe(
    z.email({ error: 'Invalid ADMIN_EMAIL: must be a valid email address' }).max(MAX_EMAIL_LENGTH, {
      error: `Invalid ADMIN_EMAIL: must be at most ${MAX_EMAIL_LENGTH} characters`,
    }),
  ),
);

const optionalAdminEmailSchema = z.preprocess(
  (val) => (typeof val === 'string' ? emptyToUndefined(val)?.toLowerCase() : val),
  z
    .email({ error: 'Invalid ADMIN_EMAIL: must be a valid email address' })
    .max(MAX_EMAIL_LENGTH, {
      error: `Invalid ADMIN_EMAIL: must be at most ${MAX_EMAIL_LENGTH} characters`,
    })
    .optional(),
);

const formatZodErrorSummary = (issues: readonly z.core.$ZodIssue[]): string =>
  issues
    .map((issue) => {
      const key = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${key}${issue.message}`;
    })
    .join('; ');

const envSchema = z.object({
  NODE_ENV: nodeEnvSchema,
  PORT: z.preprocess(
    (val) => (typeof val === 'string' ? emptyToUndefined(val) : val),
    z
      .string()
      .regex(/^\d+$/, 'Invalid PORT: must be an integer between 1 and 65535')
      .transform((val) => Number(val))
      .refine((port) => Number.isInteger(port) && port >= 1 && port <= 65535, {
        message: 'Invalid PORT: must be an integer between 1 and 65535',
      })
      .default(DEFAULT_PORT),
  ),
  DATABASE_URL: databaseUrlSchema,
  JWT_SECRET: z.preprocess(
    (val) => (typeof val === 'string' ? emptyToUndefined(val) : val),
    z.string({ error: 'Missing required environment variable: JWT_SECRET' }),
  ),
  JWT_EXPIRES_IN: z.preprocess(
    (val) => (typeof val === 'string' ? emptyToUndefined(val) : val),
    z
      .string({ error: 'Missing required environment variable: JWT_EXPIRES_IN' })
      .regex(
        JWT_EXPIRES_IN_PATTERN,
        'Invalid JWT_EXPIRES_IN: must be a positive duration such as 60s, 15m, 1h, 7d, or integer seconds',
      ),
  ),
  ADMIN_EMAIL: optionalAdminEmailSchema,
});

const seedEnvSchema = z.object({
  NODE_ENV: nodeEnvSchema,
  DATABASE_URL: databaseUrlSchema,
  ADMIN_EMAIL: requiredAdminEmailSchema,
  ADMIN_PASSWORD: z
    .string({ error: 'Missing required environment variable: ADMIN_PASSWORD' })
    .refine((val) => val.trim().length > 0, {
      message: 'Missing required environment variable: ADMIN_PASSWORD',
    })
    .refine((val) => Buffer.byteLength(val, 'utf8') <= MAX_PASSWORD_UTF8_BYTES, {
      message: `Invalid ADMIN_PASSWORD: must be at most ${MAX_PASSWORD_UTF8_BYTES} bytes`,
    }),
});

/**
 * Parses and validates raw environment variables into a typed AppConfig.
 */
export const parseConfig = (rawEnv: Record<string, string | undefined>): AppConfig => {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    throw new Error(
      `Invalid environment configuration: ${formatZodErrorSummary(result.error.issues)}`,
    );
  }

  const config: AppConfig = {
    nodeEnv: result.data.NODE_ENV,
    port: result.data.PORT,
    databaseUrl: result.data.DATABASE_URL,
    jwtSecret: result.data.JWT_SECRET,
    jwtExpiresIn: result.data.JWT_EXPIRES_IN,
    ...(result.data.ADMIN_EMAIL !== undefined ? { adminEmail: result.data.ADMIN_EMAIL } : {}),
  };

  if (config.nodeEnv === 'test') {
    assertTestDatabaseUrl(config.databaseUrl);
  }

  return config;
};

/**
 * Parses and validates environment variables required for running the admin seed script.
 */
export const parseSeedConfig = (rawEnv: Record<string, string | undefined>): SeedConfig => {
  const result = seedEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    throw new Error(`Invalid seed configuration: ${formatZodErrorSummary(result.error.issues)}`);
  }

  const config: SeedConfig = {
    nodeEnv: result.data.NODE_ENV,
    databaseUrl: result.data.DATABASE_URL,
    adminEmail: result.data.ADMIN_EMAIL,
    adminPassword: result.data.ADMIN_PASSWORD,
  };

  if (config.nodeEnv === 'test') {
    assertTestDatabaseUrl(config.databaseUrl);
  }

  return config;
};

const loadEnvironmentFile = (): void => {
  const envFileName = process.env.NODE_ENV === 'test' ? '.env.test' : '.env';
  dotenv.config({
    path: path.resolve(__dirname, '../../', envFileName),
    quiet: true,
  });
};

/**
 * Loads the appropriate dotenv file (.env.test in test mode, .env otherwise) and validates config.
 */
export const loadConfig = (): AppConfig => {
  loadEnvironmentFile();
  return parseConfig(process.env);
};

/**
 * Loads the appropriate dotenv file and validates admin seed configuration.
 */
export const loadSeedConfig = (): SeedConfig => {
  loadEnvironmentFile();
  return parseSeedConfig(process.env);
};
