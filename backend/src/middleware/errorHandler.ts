import type { NextFunction, Request, Response } from 'express';
import { AppError, NotFoundError, type ErrorResponse } from '../errors/AppError';
import {
  AlreadyCancelledError,
  BookingNotFoundError,
  BookingUserNotFoundError,
  DuplicateEventCodeError,
  EventAlreadyStartedError,
  EventHasBookingsError,
  EventNotFoundError,
  EventStartedError,
  InsufficientSeatsError,
  SeatLimitExceededError,
  SoldOutError,
} from '../errors/domainErrors';

const isJsonSyntaxError = (err: unknown): err is SyntaxError =>
  err instanceof SyntaxError && 'body' in err && 'status' in err && err.status === 400;

const isPayloadTooLargeError = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  (('type' in err && err.type === 'entity.too.large') || ('status' in err && err.status === 413));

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

  if (err instanceof DuplicateEventCodeError) {
    sendError(res, {
      statusCode: 409,
      code: 'EVENT_CODE_EXISTS',
      message: err.message,
    });
    return;
  }

  if (err instanceof EventNotFoundError) {
    sendError(res, {
      statusCode: 404,
      code: 'NOT_FOUND',
      message: err.message,
    });
    return;
  }

  if (err instanceof SeatLimitExceededError) {
    sendError(res, {
      statusCode: 409,
      code: 'SEAT_LIMIT_EXCEEDED',
      message: err.message,
    });
    return;
  }

  if (err instanceof EventAlreadyStartedError) {
    sendError(res, {
      statusCode: 409,
      code: 'EVENT_ALREADY_STARTED',
      message: err.message,
    });
    return;
  }

  if (err instanceof EventStartedError) {
    sendError(res, {
      statusCode: 409,
      code: 'EVENT_ALREADY_STARTED',
      message: err.message,
    });
    return;
  }

  if (err instanceof InsufficientSeatsError) {
    sendError(res, {
      statusCode: 409,
      code: 'INSUFFICIENT_SEATS',
      message: err.message,
    });
    return;
  }

  if (err instanceof SoldOutError) {
    sendError(res, {
      statusCode: 409,
      code: 'SOLD_OUT',
      message: err.message,
    });
    return;
  }

  if (err instanceof EventHasBookingsError) {
    sendError(res, {
      statusCode: 409,
      code: 'EVENT_HAS_BOOKINGS',
      message: err.message,
    });
    return;
  }

  if (err instanceof BookingUserNotFoundError) {
    sendError(res, {
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
    return;
  }

  if (err instanceof BookingNotFoundError) {
    sendError(res, {
      statusCode: 404,
      code: 'NOT_FOUND',
      message: err.message,
    });
    return;
  }

  if (err instanceof AlreadyCancelledError) {
    sendError(res, {
      statusCode: 409,
      code: 'ALREADY_CANCELLED',
      message: err.message,
    });
    return;
  }

  if (isPayloadTooLargeError(err)) {
    sendError(res, {
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request payload too large',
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
