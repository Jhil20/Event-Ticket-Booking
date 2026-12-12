import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ForbiddenError, UnauthorizedError } from '../errors/AppError';
import type { UserRole } from '../repositories/userRepository';
import { UNAUTHENTICATED_MESSAGE } from './authenticate';

export const FORBIDDEN_MESSAGE = 'Forbidden';

/**
 * Enforces an exact authenticated user role without revealing the required role in 403 responses.
 */
export const requireRole = (requiredRole: UserRole): RequestHandler => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError(UNAUTHENTICATED_MESSAGE));
      return;
    }

    if (req.user.role !== requiredRole) {
      next(new ForbiddenError(FORBIDDEN_MESSAGE));
      return;
    }

    next();
  };
};
