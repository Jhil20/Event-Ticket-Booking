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

const ensureStrictObjectSchema = <T>(schema: z.ZodType<T>): z.ZodType<unknown> => {
  if (schema instanceof z.ZodObject && !(schema.def.catchall instanceof z.ZodNever)) {
    return schema.strict();
  }
  return schema;
};

/**
 * Validates req.body against a Zod schema, rejecting unknown fields on object schemas.
 */
export const validateBody = <T>(schema: z.ZodType<T>): RequestHandler => {
  const strictSchema = ensureStrictObjectSchema(schema);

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

/**
 * Validates req.params against a Zod schema without mutating Express 5 read-only getters.
 */
export const validateParams = <T>(schema: z.ZodType<T>): RequestHandler => {
  const strictSchema = ensureStrictObjectSchema(schema);

  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = strictSchema.safeParse(req.params);
    if (!result.success) {
      next(new ValidationError(formatZodIssues(result.error.issues)));
      return;
    }

    next();
  };
};

/**
 * Validates req.query against a Zod schema and stores parsed output on res.locals.validatedQuery
 * without mutating Express 5's read-only req.query getter.
 */
export const validateQuery = <T>(schema: z.ZodType<T>): RequestHandler => {
  const strictSchema = ensureStrictObjectSchema(schema);

  return (req: Request, res: Response, next: NextFunction): void => {
    const result = strictSchema.safeParse(req.query);
    if (!result.success) {
      next(new ValidationError(formatZodIssues(result.error.issues)));
      return;
    }

    res.locals.validatedQuery = result.data;
    next();
  };
};
