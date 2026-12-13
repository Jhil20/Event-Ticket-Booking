import { z } from 'zod';
import { ValidationError } from '../errors/AppError';
import {
  EVENT_AVAILABILITY_STATUSES,
  MAX_PAGINATION_LIMIT,
  MAX_PAGINATION_PAGE,
  type EventSearchInput,
  type PaginatedEventSearchInput,
} from './eventQueryBuilder';
import {
  EVENT_CATEGORIES,
  MAX_EVENT_NAME_LENGTH,
  MAX_EVENT_VENUE_LENGTH,
  MAX_PRICE_IN_PAISE,
  parseIsoDatetimeWithTimezone,
} from './eventSchemas';

const WHOLE_NUMBER_REGEX = /^\d+$/;
export const MAX_UNIFIED_SEARCH_LENGTH = MAX_EVENT_VENUE_LENGTH;

const singleStringField = (field: string) =>
  z.string({ error: `${field} must be a single string value` });

const textQueryField = (field: 'name' | 'venue' | 'q', maxLength: number) =>
  singleStringField(field)
    .trim()
    .min(1, { error: `${field} must not be empty` })
    .max(maxLength, { error: `${field} must be at most ${maxLength} characters` });

const categoryQueryField = singleStringField('category')
  .trim()
  .toLowerCase()
  .pipe(
    z.enum(EVENT_CATEGORIES, {
      error: `category must be one of: ${EVENT_CATEGORIES.join(', ')}`,
    }),
  );

const statusQueryField = singleStringField('status')
  .trim()
  .toLowerCase()
  .pipe(
    z.enum(EVENT_AVAILABILITY_STATUSES, {
      error: `status must be one of: ${EVENT_AVAILABILITY_STATUSES.join(', ')}`,
    }),
  );

const isoDateQueryField = (field: 'from' | 'to') =>
  singleStringField(field).transform((val, ctx): Date => {
    const parsed = parseIsoDatetimeWithTimezone(val);
    if (!parsed) {
      ctx.addIssue({
        code: 'custom',
        message: `${field} must be a valid ISO 8601 datetime with timezone`,
      });
      return z.NEVER;
    }
    return parsed;
  });

const wholeNumberQueryField = (field: string, min: number, max: number) =>
  singleStringField(field).transform((val, ctx): number => {
    const errMsg = `${field} must be a whole number between ${min} and ${max}`;
    if (!WHOLE_NUMBER_REGEX.test(val)) {
      ctx.addIssue({ code: 'custom', message: errMsg });
      return z.NEVER;
    }
    const parsed = Number(val);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      ctx.addIssue({ code: 'custom', message: errMsg });
      return z.NEVER;
    }
    return parsed;
  });

const priceQueryField = (field: 'minPrice' | 'maxPrice') =>
  wholeNumberQueryField(field, 0, MAX_PRICE_IN_PAISE);

const addRangeRefinements = (
  data: { from?: Date; to?: Date; minPrice?: number; maxPrice?: number },
  ctx: z.RefinementCtx,
): void => {
  if (data.from !== undefined && data.to !== undefined && data.from.getTime() > data.to.getTime()) {
    ctx.addIssue({
      code: 'custom',
      path: ['from'],
      message: 'from must not be after to',
    });
  }

  if (data.minPrice !== undefined && data.maxPrice !== undefined && data.minPrice > data.maxPrice) {
    ctx.addIssue({
      code: 'custom',
      path: ['minPrice'],
      message: 'minPrice must not be greater than maxPrice',
    });
  }
};

/**
 * Strict query parameter schema for GET /api/events (accepts no query parameters).
 */
export const listEventsQuerySchema = z.strictObject({});

export type ListEventsQuery = z.infer<typeof listEventsQuerySchema>;

const sharedSearchFilterShape = {
  name: textQueryField('name', MAX_EVENT_NAME_LENGTH).optional(),
  venue: textQueryField('venue', MAX_EVENT_VENUE_LENGTH).optional(),
  category: categoryQueryField.optional(),
  from: isoDateQueryField('from').optional(),
  to: isoDateQueryField('to').optional(),
  minPrice: priceQueryField('minPrice').optional(),
  maxPrice: priceQueryField('maxPrice').optional(),
};

/**
 * Strict query parameter schema for GET /api/events/search.
 */
export const eventSearchQuerySchema = z
  .strictObject(sharedSearchFilterShape)
  .superRefine(addRangeRefinements);

export type EventSearchFilters = z.infer<typeof eventSearchQuerySchema>;

/**
 * Strict query parameter schema for GET /api/events/paginated.
 */
export const paginatedEventsQuerySchema = z
  .strictObject({
    ...sharedSearchFilterShape,
    page: wholeNumberQueryField('page', 1, MAX_PAGINATION_PAGE).optional(),
    limit: wholeNumberQueryField('limit', 1, MAX_PAGINATION_LIMIT).optional(),
    q: textQueryField('q', MAX_UNIFIED_SEARCH_LENGTH).optional(),
    status: statusQueryField.optional(),
  })
  .superRefine(addRangeRefinements);

export type PaginatedEventFilters = z.infer<typeof paginatedEventsQuerySchema>;

/**
 * Safely narrows validated res.locals.validatedQuery into EventSearchInput without type assertions.
 */
export const extractValidatedSearchInput = (raw: unknown): EventSearchInput => {
  if (typeof raw !== 'object' || raw === null) {
    throw new ValidationError('Invalid query parameters');
  }

  const record: Record<string, unknown> = Object.fromEntries(Object.entries(raw));
  return {
    ...(typeof record['name'] === 'string' ? { name: record['name'] } : {}),
    ...(typeof record['venue'] === 'string' ? { venue: record['venue'] } : {}),
    ...(typeof record['category'] === 'string' ? { category: record['category'] } : {}),
    ...(record['from'] instanceof Date ? { from: record['from'] } : {}),
    ...(record['to'] instanceof Date ? { to: record['to'] } : {}),
    ...(typeof record['minPrice'] === 'number' ? { minPrice: record['minPrice'] } : {}),
    ...(typeof record['maxPrice'] === 'number' ? { maxPrice: record['maxPrice'] } : {}),
  };
};

/**
 * Safely narrows validated res.locals.validatedQuery into PaginatedEventSearchInput.
 */
export const extractValidatedPaginatedInput = (raw: unknown): PaginatedEventSearchInput => {
  const base = extractValidatedSearchInput(raw);
  const record: Record<string, unknown> = Object.fromEntries(
    Object.entries(raw as Record<string, unknown>),
  );
  return {
    ...base,
    ...(typeof record['page'] === 'number' ? { page: record['page'] } : {}),
    ...(typeof record['limit'] === 'number' ? { limit: record['limit'] } : {}),
    ...(typeof record['q'] === 'string' ? { q: record['q'] } : {}),
    ...(typeof record['status'] === 'string' ? { status: record['status'] } : {}),
  };
};
