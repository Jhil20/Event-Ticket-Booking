import { bookTicketsSchema, MAX_TICKETS_PER_BOOKING } from '../src/bookings/bookingSchemas';

describe('bookTicketsSchema validation', () => {
  it('accepts valid whole integer tickets between 1 and MAX_TICKETS_PER_BOOKING', () => {
    expect(MAX_TICKETS_PER_BOOKING).toBe(10);

    for (const validCount of [1, 2, 5, MAX_TICKETS_PER_BOOKING]) {
      const result = bookTicketsSchema.safeParse({ tickets: validCount });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual({ tickets: validCount });
      }
    }
  });

  it('21-31: rejects missing, <=0, decimal, string, null/bool/array/object, >max, huge, non-object, and unknown fields without echoing raw input', () => {
    const invalidInputs: unknown[] = [
      undefined,
      null,
      '2',
      2,
      [],
      [2],
      {},
      { tickets: 0 },
      { tickets: -1 },
      { tickets: 1.5 },
      { tickets: '2' },
      { tickets: ' 2 ' },
      { tickets: null },
      { tickets: true },
      { tickets: false },
      { tickets: [2] },
      { tickets: { count: 2 } },
      { tickets: MAX_TICKETS_PER_BOOKING + 1 },
      { tickets: 1e21 },
      { tickets: Number.MAX_SAFE_INTEGER },
      { tickets: Number.POSITIVE_INFINITY },
      { tickets: Number.NaN },
      { tickets: 2, userId: '550e8400-e29b-41d4-a716-446655440000' },
      { tickets: 2, eventId: '550e8400-e29b-41d4-a716-446655440001' },
      { tickets: 2, status: 'CANCELLED' },
      { tickets: 2, totalInPaise: 0 },
      { tickets: 2, bookedAt: '2026-12-12T10:00:00.000Z' },
    ];

    for (const input of invalidInputs) {
      const result = bookTicketsSchema.safeParse(input);
      expect(result.success).toBe(false);
    }

    const sentinelResult = bookTicketsSchema.safeParse({ tickets: 'RAW_SENTINEL_VALUE_999' });
    expect(sentinelResult.success).toBe(false);
    if (!sentinelResult.success) {
      const message = sentinelResult.error.issues.map((i) => i.message).join('; ');
      expect(message).toContain('tickets');
      expect(message).not.toContain('RAW_SENTINEL_VALUE_999');
    }
  });
});
