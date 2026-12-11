import express, { Router, type Express, type Request, type Response } from 'express';
import type { DatabaseClient } from './db/prisma';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import type { Clock } from './utils/clock';

/**
 * Explicit runtime dependencies injected into the Express application factory.
 */
export interface AppDependencies {
  db: DatabaseClient;
  clock: Clock;
  testRouter?: Router;
}

/**
 * Creates and configures the Express application instance without binding a network port.
 */
export const createApp = (deps: AppDependencies): Express => {
  const app = express();
  const apiRouter = Router();

  app.use(express.json());

  apiRouter.get('/health', async (_req: Request, res: Response): Promise<void> => {
    await deps.db.ping();
    res.status(200).json({
      status: 'ok',
      database: 'up',
      timestamp: deps.clock.now().toISOString(),
    });
  });

  if (deps.testRouter) {
    apiRouter.use('/_test', deps.testRouter);
  }

  app.use('/api', apiRouter);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};
