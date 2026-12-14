import type { PrismaClient } from '@prisma/client';
import 'express';
import type { Express } from 'express';
import { loadConfig, parseConfig, type AppConfig } from './config/env';
import { createConfiguredApp } from './createConfiguredApp';
import { createPrismaClient, type DatabaseClient } from './db/prisma';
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

const app = createVercelApp();

export default app;
