import express, { Router, type Express, type Request, type Response } from 'express';
import type { AuthService } from './auth/authService';
import type { TokenRevocationStore } from './auth/tokenRevocationStore';
import type { TokenVerifier } from './auth/tokenService';
import type { BookingsService } from './bookings/bookingsService';
import { AuthController } from './controllers/authController';
import { BookingsController } from './controllers/bookingsController';
import { EventQueryController } from './controllers/eventQueryController';
import { EventsController } from './controllers/eventsController';
import type { DatabaseClient } from './db/prisma';
import type { EventQueryService } from './events/eventQueryService';
import type { EventsService } from './events/eventsService';
import { authenticate, failClosedTokenVerifier } from './middleware/authenticate';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { requireRole } from './middleware/requireRole';
import { createAuthRouter } from './routes/authRoutes';
import { createBookingsRouter } from './routes/bookingRoutes';
import { createEventsRouter } from './routes/eventRoutes';
import type { Clock } from './utils/clock';

/**
 * Explicit runtime dependencies injected into the Express application factory.
 */
export interface AppDependencies {
  db: DatabaseClient;
  clock: Clock;
  authService?: AuthService;
  eventsService?: EventsService;
  eventQueryService?: EventQueryService;
  bookingsService?: BookingsService;
  tokenVerifier?: TokenVerifier;
  tokenRevocationStore?: TokenRevocationStore;
  testRouter?: Router;
}

/**
 * Creates and configures the Express application instance without binding a network port.
 */
export const createApp = (deps: AppDependencies): Express => {
  const app = express();
  const apiRouter = Router();
  const tokenVerifier = deps.tokenVerifier ?? failClosedTokenVerifier;

  app.use(express.json({ limit: '100kb' }));

  apiRouter.get(
    '/health',
    authenticate(tokenVerifier, deps.tokenRevocationStore),
    requireRole('ADMIN'),
    async (_req: Request, res: Response): Promise<void> => {
      await deps.db.ping();
      res.status(200).json({
        status: 'ok',
        database: 'up',
        timestamp: deps.clock.now().toISOString(),
      });
    },
  );

  if (deps.authService) {
    const authController = new AuthController(deps.authService);
    apiRouter.use(
      '/auth',
      createAuthRouter(authController, tokenVerifier, deps.tokenRevocationStore),
    );
  }

  const bookingsController = deps.bookingsService
    ? new BookingsController(deps.bookingsService)
    : undefined;

  if (deps.eventsService || deps.eventQueryService || bookingsController) {
    const eventsController = deps.eventsService
      ? new EventsController(deps.eventsService)
      : undefined;
    const eventQueryController = deps.eventQueryService
      ? new EventQueryController(deps.eventQueryService)
      : undefined;
    apiRouter.use(
      '/events',
      createEventsRouter(
        { eventsController, eventQueryController, bookingsController },
        tokenVerifier,
        deps.tokenRevocationStore,
      ),
    );
  }

  if (bookingsController) {
    apiRouter.use(
      '/bookings',
      createBookingsRouter(bookingsController, tokenVerifier, deps.tokenRevocationStore),
    );
  }

  if (deps.testRouter) {
    apiRouter.use('/_test', deps.testRouter);
  }

  app.use('/api', apiRouter);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};
