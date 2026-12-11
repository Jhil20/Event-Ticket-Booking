import express, { type Express, type NextFunction, type Request, type Response } from 'express';

const isJsonSyntaxError = (err: unknown): err is SyntaxError =>
  err instanceof SyntaxError && 'body' in err;

/**
 * Creates and configures the Express application instance without binding a port.
 */
export const createApp = (): Express => {
  const app = express();

  app.use(express.json());

  app.get('/health', (_req: Request, res: Response): void => {
    res.status(200).json({ status: 'ok' });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction): void => {
    if (isJsonSyntaxError(err)) {
      res.status(400).json({ error: 'Invalid JSON payload' });
      return;
    }

    next(err);
  });

  return app;
};
