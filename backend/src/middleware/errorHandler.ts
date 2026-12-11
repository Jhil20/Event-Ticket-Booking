import type { NextFunction, Request, Response } from 'express';
import { AppError, NotFoundError, type ErrorResponse } from '../errors/AppError';

const isJsonSyntaxError = (err: unknown): err is SyntaxError =>
  err instanceof SyntaxError && 'body' in err && 'status' in err && err.status === 400;

const sendError = (res: Response, payload: ErrorResponse): void => {
  res.status(payload.statusCode).json(payload);
};

/**
 * Catch-all middleware forwarding unmatched routes to the central error handler.
 */
export const notFoundHandler = (_req: Request, _res: Response, next: NextFunction): void => {
  next(new NotFoundError());
};

/**
 * Central Express error middleware returning one consistent { statusCode, code, message } shape.
 */
export const errorHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof AppError) {
    sendError(res, {
      statusCode: err.statusCode,
      code: err.code,
      message: err.message,
    });
    return;
  }

  if (isJsonSyntaxError(err)) {
    sendError(res, {
      statusCode: 400,
      code: 'INVALID_JSON',
      message: 'Invalid JSON payload',
    });
    return;
  }

  sendError(res, {
    statusCode: 500,
    code: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected error occurred',
  });
};
