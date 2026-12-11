import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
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
}

const emptyToUndefined = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
};

const envSchema = z.object({
  NODE_ENV: z.preprocess(
    (val) => (typeof val === 'string' ? emptyToUndefined(val) : val),
    z.enum(['development', 'test', 'production']).default('development'),
  ),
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
  DATABASE_URL: z.preprocess(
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
  ),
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
});

/**
 * Parses and validates raw environment variables into a typed AppConfig.
 */
export const parseConfig = (rawEnv: Record<string, string | undefined>): AppConfig => {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const summary = result.error.issues
      .map((issue) => {
        const key = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${key}${issue.message}`;
      })
      .join('; ');
    throw new Error(`Invalid environment configuration: ${summary}`);
  }

  const config: AppConfig = {
    nodeEnv: result.data.NODE_ENV,
    port: result.data.PORT,
    databaseUrl: result.data.DATABASE_URL,
    jwtSecret: result.data.JWT_SECRET,
    jwtExpiresIn: result.data.JWT_EXPIRES_IN,
  };

  if (config.nodeEnv === 'test') {
    assertTestDatabaseUrl(config.databaseUrl);
  }

  return config;
};

/**
 * Loads the appropriate dotenv file (.env.test in test mode, .env otherwise) and validates config.
 */
export const loadConfig = (): AppConfig => {
  const envFileName = process.env.NODE_ENV === 'test' ? '.env.test' : '.env';
  dotenv.config({
    path: path.resolve(__dirname, '../../', envFileName),
    quiet: true,
  });

  return parseConfig(process.env);
};
