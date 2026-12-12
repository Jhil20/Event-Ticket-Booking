import { z } from 'zod';
import { MAX_ADD_SEATS_PER_REQUEST, MAX_TOTAL_SEATS } from './eventConstants';

export { MAX_ADD_SEATS_PER_REQUEST, MAX_TOTAL_SEATS };
export const EVENT_CATEGORIES = ['concert', 'conference', 'sports', 'theatre'] as const;
export const MAX_EVENT_CODE_LENGTH = 32;
export const MAX_EVENT_NAME_LENGTH = 120;
export const MAX_EVENT_VENUE_LENGTH = 200;
export const MAX_PRICE_IN_PAISE = 10_000_000;
export const MAX_SEATS_AVAILABLE = MAX_TOTAL_SEATS;

const EVENT_CODE_REGEX = /^[A-Z0-9-]+$/;
const ISO_DATETIME_TZ_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * Parses an ISO 8601 datetime string with an explicit timezone (Z or +/-HH:MM),
 * rejecting calendar rollovers such as Feb 30 or out-of-range offsets.
 */
export const parseIsoDatetimeWithTimezone = (value: string): Date | null => {
  const match = ISO_DATETIME_TZ_REGEX.exec(value);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tz = match[7];

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  if (tz !== 'Z') {
    const offsetHours = Number(match[9]);
    const offsetMinutes = Number(match[10]);
    if (offsetHours > 23 || offsetMinutes > 59) {
      return null;
    }
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const codeSchema = z
  .string({ error: 'code must be a string' })
  .trim()
  .toUpperCase()
  .superRefine((val, ctx) => {
    if (val.length < 1) {
      ctx.addIssue({ code: 'custom', message: 'code is required' });
      return;
    }
    if (val.length > MAX_EVENT_CODE_LENGTH) {
      ctx.addIssue({
        code: 'custom',
        message: `code must be at most ${MAX_EVENT_CODE_LENGTH} characters`,
      });
    }
    if (!EVENT_CODE_REGEX.test(val)) {
      ctx.addIssue({
        code: 'custom',
        message: 'code may only contain letters, digits, and hyphens',
      });
    }
  });

const nameSchema = z
  .string({ error: 'name must be a string' })
  .trim()
  .min(1, { error: 'name is required' })
  .max(MAX_EVENT_NAME_LENGTH, {
    error: `name must be at most ${MAX_EVENT_NAME_LENGTH} characters`,
  });

const venueSchema = z
  .string({ error: 'venue must be a string' })
  .trim()
  .min(1, { error: 'venue is required' })
  .max(MAX_EVENT_VENUE_LENGTH, {
    error: `venue must be at most ${MAX_EVENT_VENUE_LENGTH} characters`,
  });

const categorySchema = z.enum(EVENT_CATEGORIES, {
  error: `category must be one of: ${EVENT_CATEGORIES.join(', ')}`,
});

const startsAtSchema = z
  .string({ error: 'startsAt must be a valid ISO 8601 datetime with timezone' })
  .transform((val, ctx): Date => {
    const parsed = parseIsoDatetimeWithTimezone(val);
    if (!parsed) {
      ctx.addIssue({
        code: 'custom',
        message: 'startsAt must be a valid ISO 8601 datetime with timezone',
      });
      return z.NEVER;
    }
    return parsed;
  });

const priceInPaiseSchema = z
  .number({ error: 'priceInPaise must be an integer' })
  .int({ error: 'priceInPaise must be an integer' })
  .min(0, { error: 'priceInPaise must be at least 0' })
  .max(MAX_PRICE_IN_PAISE, { error: `priceInPaise must be at most ${MAX_PRICE_IN_PAISE}` });

const seatsAvailableSchema = z
  .number({ error: 'seatsAvailable must be an integer' })
  .int({ error: 'seatsAvailable must be an integer' })
  .min(1, { error: 'seatsAvailable must be at least 1' })
  .max(MAX_SEATS_AVAILABLE, { error: `seatsAvailable must be at most ${MAX_SEATS_AVAILABLE}` });

const strictObjectError = (issue: { code?: string }): string | undefined =>
  issue.code === 'invalid_type' ? 'Request body must be a JSON object' : undefined;

/**
 * Strict validation schema for POST /api/events.
 */
export const createEventSchema = z.strictObject(
  {
    code: codeSchema,
    name: nameSchema,
    venue: venueSchema,
    category: categorySchema,
    startsAt: startsAtSchema,
    priceInPaise: priceInPaiseSchema,
    seatsAvailable: seatsAvailableSchema,
  },
  { error: strictObjectError },
);

export type CreateEventBody = z.infer<typeof createEventSchema>;

/**
 * Strict partial-update validation schema for PUT /api/events/:id (never accepts seatsAvailable).
 */
export const updateEventSchema = z
  .strictObject(
    {
      code: codeSchema.optional(),
      name: nameSchema.optional(),
      venue: venueSchema.optional(),
      category: categorySchema.optional(),
      startsAt: startsAtSchema.optional(),
      priceInPaise: priceInPaiseSchema.optional(),
    },
    { error: strictObjectError },
  )
  .refine((data) => Object.keys(data).length > 0, {
    error: 'At least one updatable field is required',
  });

export type UpdateEventBody = z.infer<typeof updateEventSchema>;

const addSeatsCountSchema = z
  .number({
    error: `seats must be a whole number between 1 and ${MAX_ADD_SEATS_PER_REQUEST}`,
  })
  .int({
    error: `seats must be a whole number between 1 and ${MAX_ADD_SEATS_PER_REQUEST}`,
  })
  .min(1, {
    error: `seats must be a whole number between 1 and ${MAX_ADD_SEATS_PER_REQUEST}`,
  })
  .max(MAX_ADD_SEATS_PER_REQUEST, {
    error: `seats must be a whole number between 1 and ${MAX_ADD_SEATS_PER_REQUEST}`,
  });

/**
 * Strict validation schema for POST /api/events/:id/add-seats.
 */
export const addSeatsSchema = z.strictObject(
  {
    seats: addSeatsCountSchema,
  },
  { error: strictObjectError },
);

export type AddSeatsBody = z.infer<typeof addSeatsSchema>;

/**
 * Strict route parameter schema validating event UUIDs.
 */
export const eventIdParamSchema = z.strictObject({
  id: z.uuid({ error: 'Invalid event ID format' }),
});

export type EventIdParams = z.infer<typeof eventIdParamSchema>;
