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

  it('M11: accepts optional unique seat labels normalized to uppercase matching tickets length', () => {
    const result = bookTicketsSchema.safeParse({ tickets: 2, seats: ['a1', 'B12'] });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ tickets: 2, seats: ['A1', 'B12'] });
    }

    const noSeats = bookTicketsSchema.safeParse({ tickets: 3 });
    expect(noSeats.success).toBe(true);
    if (noSeats.success) {
      expect(noSeats.data).toEqual({ tickets: 3 });
    }
  });

  it('M11: rejects invalid seat labels, case-insensitive duplicates, and length mismatches', () => {
    const invalidPayloads: unknown[] = [
      { tickets: 2, seats: ['A1'] },
      { tickets: 1, seats: ['A1', 'A2'] },
      { tickets: 2, seats: ['a1', 'A1'] },
      { tickets: 1, seats: ['A0'] },
      { tickets: 1, seats: ['1A'] },
      { tickets: 1, seats: ['AA1'] },
      { tickets: 1, seats: ['A1234'] },
      { tickets: 1, seats: [''] },
      { tickets: 1, seats: [' A1 '] },
      { tickets: 0, seats: [] },
    ];

    for (const payload of invalidPayloads) {
      const result = bookTicketsSchema.safeParse(payload);
      expect(result.success).toBe(false);
    }
  });
});
