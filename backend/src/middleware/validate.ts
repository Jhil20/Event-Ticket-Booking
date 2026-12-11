import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { ValidationError } from '../errors/AppError';

const formatZodIssues = (issues: readonly z.core.$ZodIssue[]): string =>
  issues
    .map((issue) => {
      const prefix = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${prefix}${issue.message}`;
    })
    .join('; ');

/**
 * Validates req.body against a Zod schema, rejecting unknown fields on object schemas.
 */
export const validateBody = <T>(schema: z.ZodType<T>): RequestHandler => {
  const strictSchema: z.ZodType<unknown> = schema instanceof z.ZodObject ? schema.strict() : schema;

  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = strictSchema.safeParse(req.body);
    if (!result.success) {
      next(new ValidationError(formatZodIssues(result.error.issues)));
      return;
    }

    req.body = result.data;
    next();
  };
};
