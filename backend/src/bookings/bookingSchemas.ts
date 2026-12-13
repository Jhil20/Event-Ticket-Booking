import { z } from 'zod';
import { MAX_BOOKING_QUERY_LIMIT, MAX_TICKETS_PER_BOOKING } from './bookingConstants';

export { MAX_BOOKING_QUERY_LIMIT, MAX_TICKETS_PER_BOOKING };

const strictObjectError = (issue: { code?: string }): string | undefined =>
  issue.code === 'invalid_type' ? 'Request body must be a JSON object' : undefined;

const ticketsCountError = `tickets must be a whole number between 1 and ${MAX_TICKETS_PER_BOOKING}`;

const ticketsCountSchema = z
  .number({ error: ticketsCountError })
  .int({ error: ticketsCountError })
  .min(1, { error: ticketsCountError })
  .max(MAX_TICKETS_PER_BOOKING, { error: ticketsCountError });

const SEAT_LABEL_REGEX = /^[A-Z][1-9]\d{0,2}$/;
const seatLabelError = 'Each seat label must match format like A1 or B12';

const seatLabelSchema = z
  .string({ error: seatLabelError })
  .transform((value) => value.toUpperCase())
  .refine((value) => SEAT_LABEL_REGEX.test(value), { error: seatLabelError });

/**
 * Strict validation schema for POST /api/events/:id/book.
 */
export const bookTicketsSchema = z
  .strictObject(
    {
      tickets: ticketsCountSchema,
      seats: z
        .array(seatLabelSchema, { error: 'seats must be an array of seat labels' })
        .max(MAX_TICKETS_PER_BOOKING, {
          error: `seats cannot contain more than ${MAX_TICKETS_PER_BOOKING} labels`,
        })
        .optional(),
    },
    { error: strictObjectError },
  )
  .superRefine((data, ctx) => {
    if (data.seats === undefined) {
      return;
    }

    if (data.seats.length !== data.tickets) {
      ctx.addIssue({
        code: 'custom',
        path: ['seats'],
        message: 'seats length must match tickets count',
      });
    }

    const seen = new Set<string>();
    for (const seat of data.seats) {
      if (seen.has(seat)) {
        ctx.addIssue({
          code: 'custom',
          path: ['seats'],
          message: 'seats must contain unique labels',
        });
        break;
      }
      seen.add(seat);
    }
  });

export type BookTicketsBody = z.infer<typeof bookTicketsSchema>;

/**
 * Strict route parameter schema validating booking UUIDs.
 */
export const bookingIdParamSchema = z.strictObject({
  id: z.uuid({ error: 'Invalid booking ID format' }),
});

export type BookingIdParams = z.infer<typeof bookingIdParamSchema>;

/**
 * Strict optional empty-object body schema for POST /api/bookings/:id/cancel.
 */
export const cancelBookingBodySchema = z.strictObject({}, { error: strictObjectError }).optional();

export type CancelBookingBody = z.infer<typeof cancelBookingBodySchema>;

/**
 * Strict empty query-parameter schema for booking endpoints accepting no filters.
 */
export const emptyBookingQuerySchema = z.strictObject({});
