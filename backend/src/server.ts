import type { Server } from 'node:http';
import type { Express } from 'express';
import { createApp } from './app';
import { AuthService } from './auth/authService';
import { BcryptPasswordHasher } from './auth/bcryptPasswordHasher';
import { JwtTokenService } from './auth/jwtTokenService';
import { loadConfig, parseConfig, type AppConfig } from './config/env';
import { BookingsService } from './bookings/bookingsService';
import { createDatabaseClient, createPrismaClient } from './db/prisma';
import { EventsService } from './events/eventsService';
import { EventQueryService } from './events/eventQueryService';
import { PrismaBookingRepository } from './repositories/prismaBookingRepository';
import { PrismaEventRepository } from './repositories/prismaEventRepository';
import { PrismaTokenRevocationStore } from './repositories/prismaTokenRevocationStore';
import { PrismaUserRepository } from './repositories/prismaUserRepository';
import { systemClock } from './utils/clock';

/**
 * Optional overrides used when testing server bootstrap without side effects.
 */
export interface BootstrapOptions {
  rawEnv?: Record<string, string | undefined>;
  listen?: (app: Express, port: number) => Server;
}

/**
 * Validates configuration, connects to PostgreSQL, constructs the Express app, and starts listening.
 */
export const bootstrapServer = async (
  options: BootstrapOptions = {},
): Promise<{ server: Server; config: AppConfig; shutdown: () => Promise<void> }> => {
  const config = options.rawEnv ? parseConfig(options.rawEnv) : loadConfig();
  const prisma = createPrismaClient(config.databaseUrl);

  try {
    await prisma.$connect();
  } catch (err) {
    await prisma.$disconnect().catch(() => undefined);
    throw err;
  }

  const tokenService = new JwtTokenService({
    secret: config.jwtSecret,
    expiresIn: config.jwtExpiresIn,
    clock: systemClock,
  });

  const tokenRevocationStore = new PrismaTokenRevocationStore(prisma);

  const authService = new AuthService({
    userRepository: new PrismaUserRepository(prisma),
    passwordHasher: new BcryptPasswordHasher(),
    tokenService,
    tokenRevocationStore,
    reservedAdminEmail: config.adminEmail,
  });

  const eventRepository = new PrismaEventRepository(prisma);
  const eventsService = new EventsService({
    eventRepository,
    clock: systemClock,
  });
  const eventQueryService = new EventQueryService({
    eventRepository,
    clock: systemClock,
  });
  const bookingRepository = new PrismaBookingRepository(prisma);
  const bookingsService = new BookingsService({
    bookingRepository,
    bookingOperationsRepository: bookingRepository,
    clock: systemClock,
  });

  const app = createApp({
    db: createDatabaseClient(prisma),
    clock: systemClock,
    authService,
    eventsService,
    eventQueryService,
    bookingsService,
    tokenVerifier: tokenService,
    tokenRevocationStore,
  });

  const listenFn =
    options.listen ??
    ((expressApp, port) =>
      expressApp.listen(port, () => {
        console.log(`Server listening on port ${port}`);
      }));

  const server = listenFn(app, config.port);

  const shutdown = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
    await prisma.$disconnect();
  };

  return { server, config, shutdown };
};

if (require.main === module) {
  bootstrapServer()
    .then(({ shutdown }) => {
      const handleSignal = (): void => {
        void shutdown()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };
      process.once('SIGINT', handleSignal);
      process.once('SIGTERM', handleSignal);
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'Unknown startup failure';
      console.error(`Failed to start server: ${message}`);
      process.exit(1);
    });
}
