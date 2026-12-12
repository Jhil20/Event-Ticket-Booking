import { eventSearchQuerySchema, listEventsQuerySchema } from '../src/events/eventQuerySchemas';

describe('Event query Zod schemas (Group E unit checks)', () => {
  it('45 & 47: eventSearchQuerySchema rejects from > to and minPrice > maxPrice directly at schema validation', () => {
    const invertedDates = eventSearchQuerySchema.safeParse({
      from: '2027-06-10T00:00:00Z',
      to: '2027-06-09T23:59:59Z',
    });
    expect(invertedDates.success).toBe(false);
    if (!invertedDates.success) {
      const msg = invertedDates.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      expect(msg).toContain('from');
      expect(msg).not.toContain('2027-06-10');
    }

    const invertedPrices = eventSearchQuerySchema.safeParse({
      minPrice: '5000',
      maxPrice: '1000',
    });
    expect(invertedPrices.success).toBe(false);
    if (!invertedPrices.success) {
      const msg = invertedPrices.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      expect(msg).toContain('minPrice');
      expect(msg).not.toContain('5000');
      expect(msg).not.toContain('1000');
    }
  });

  it('48, 49, 51: rejects unknown keys, array values, and object-style values without echoing raw values', () => {
    expect(listEventsQuerySchema.safeParse({ sort: 'desc' }).success).toBe(false);
    expect(eventSearchQuerySchema.safeParse({ page: '2' }).success).toBe(false);
    expect(eventSearchQuerySchema.safeParse({ category: ['sports', 'concert'] }).success).toBe(
      false,
    );
    expect(eventSearchQuerySchema.safeParse({ name: { a: 'RAW_OBJECT_VAL' } }).success).toBe(false);
  });
});
