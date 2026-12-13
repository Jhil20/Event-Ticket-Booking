import type { PrismaClient } from '@prisma/client';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { loadConfig, parseConfig, type AppConfig } from './config/env';
import { createConfiguredApp } from './createConfiguredApp';
import { createPrismaClient, type DatabaseClient } from './db/prisma';
import { errorHandler } from './middleware/errorHandler';
import type { Clock } from './utils/clock';

export interface VercelAppOptions {
  rawEnv?: Record<string, string | undefined>;
  db?: DatabaseClient;
  prisma?: PrismaClient;
  clock?: Clock;
}

interface GlobalPrismaCache {
  url: string;
  client: PrismaClient;
}

const PRISMA_CACHE_KEY = Symbol.for('encore.vercel.prismaCache');

const isGlobalPrismaCache = (value: unknown): value is GlobalPrismaCache =>
  typeof value === 'object' &&
  value !== null &&
  'url' in value &&
  typeof value.url === 'string' &&
  'client' in value &&
  typeof value.client === 'object' &&
  value.client !== null;

/**
 * Returns a cached PrismaClient singleton per DATABASE_URL across warm serverless invocations.
 */
export const getOrCreatePrismaClient = (databaseUrl: string): PrismaClient => {
  const existing: unknown = Reflect.get(globalThis, PRISMA_CACHE_KEY);
  if (isGlobalPrismaCache(existing) && existing.url === databaseUrl) {
    return existing.client;
  }

  const client = createPrismaClient(databaseUrl);
  Reflect.set(globalThis, PRISMA_CACHE_KEY, { url: databaseUrl, client });
  return client;
};

/**
 * Constructs a configured Express app from validated env config without binding a network port.
 */
export const createVercelApp = (options: VercelAppOptions = {}): Express => {
  const config: AppConfig = options.rawEnv ? parseConfig(options.rawEnv) : loadConfig();
  const prisma = options.prisma ?? getOrCreatePrismaClient(config.databaseUrl);

  return createConfiguredApp(config, prisma, {
    ...(options.db !== undefined ? { db: options.db } : {}),
    ...(options.clock !== undefined ? { clock: options.clock } : {}),
  });
};

/**
 * Creates a lazy Express wrapper that initializes the configured app once on first request.
 */
export const createLazyVercelApp = (getOptions?: () => VercelAppOptions): Express => {
  const app = express();
  let cachedApp: Express | undefined;

  app.use((req: Request, res: Response, next: NextFunction): void => {
    try {
      if (!cachedApp) {
        const options = getOptions ? getOptions() : {};
        cachedApp = createVercelApp(options);
      }
      cachedApp(req, res, next);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown initialization error';
      console.error(`Vercel app initialization failed: ${message}`);
      next(new Error('Application configuration error'));
    }
  });

  app.use(errorHandler);
  return app;
};

const app = createLazyVercelApp();

export default app;
