import type { PrismaClient } from '@prisma/client';
import type { Express } from 'express';
import { createApp } from './app';
import { AuthService } from './auth/authService';
import { BcryptPasswordHasher } from './auth/bcryptPasswordHasher';
import { JwtTokenService } from './auth/jwtTokenService';
import { BookingsService } from './bookings/bookingsService';
import type { AppConfig } from './config/env';
import { createDatabaseClient, type DatabaseClient } from './db/prisma';
import { EventsService } from './events/eventsService';
import { EventQueryService } from './events/eventQueryService';
import { PrismaBookingRepository } from './repositories/prismaBookingRepository';
import { PrismaEventRepository } from './repositories/prismaEventRepository';
import { PrismaTokenRevocationStore } from './repositories/prismaTokenRevocationStore';
import { PrismaUserRepository } from './repositories/prismaUserRepository';
import { systemClock, type Clock } from './utils/clock';

export interface ConfiguredAppOverrides {
  db?: DatabaseClient;
  clock?: Clock;
}

/**
 * Wires domain services, Prisma repositories, and auth dependencies into an Express app.
 */
export const createConfiguredApp = (
  config: AppConfig,
  prisma: PrismaClient,
  overrides: ConfiguredAppOverrides = {},
): Express => {
  const clock = overrides.clock ?? systemClock;
  const db = overrides.db ?? createDatabaseClient(prisma);

  const tokenService = new JwtTokenService({
    secret: config.jwtSecret,
    expiresIn: config.jwtExpiresIn,
    clock,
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
    clock,
  });
  const eventQueryService = new EventQueryService({
    eventRepository,
    clock,
  });
  const bookingRepository = new PrismaBookingRepository(prisma);
  const bookingsService = new BookingsService({
    bookingRepository,
    bookingOperationsRepository: bookingRepository,
    clock,
  });

  return createApp({
    db,
    clock,
    authService,
    eventsService,
    eventQueryService,
    bookingsService,
    tokenVerifier: tokenService,
    tokenRevocationStore,
  });
};
