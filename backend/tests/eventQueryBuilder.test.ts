import {
  MAX_EVENT_QUERY_LIMIT,
  buildEventQuery,
  type EventQuery,
} from '../src/events/eventQueryBuilder';
import type { Clock } from '../src/utils/clock';

describe('buildEventQuery unit tests (no database, no HTTP)', () => {
  const baseNow = new Date('2026-12-12T10:00:00.000Z');
  const makeClock = (now: Date = baseNow): Clock => ({
    now: () => now,
  });

  it('58: each filter alone produces the expected EventQuery object, and all seven together combine cleanly', () => {
    const clock = makeClock();

    expect(buildEventQuery({ name: 'Rock' }, clock)).toEqual<EventQuery>({
      startsAfter: baseNow,
      nameContains: 'Rock',
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });

    expect(buildEventQuery({ venue: 'NSCI Dome' }, clock)).toEqual<EventQuery>({
      startsAfter: baseNow,
      venueContains: 'NSCI Dome',
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });

    expect(buildEventQuery({ category: 'concert' }, clock)).toEqual<EventQuery>({
      startsAfter: baseNow,
      category: 'concert',
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });

    const from = new Date('2027-01-01T00:00:00.000Z');
    expect(buildEventQuery({ from }, clock)).toEqual<EventQuery>({
      startsAfter: baseNow,
      startsFrom: from,
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });

    const to = new Date('2027-02-01T00:00:00.000Z');
    expect(buildEventQuery({ to }, clock)).toEqual<EventQuery>({
      startsAfter: baseNow,
      startsTo: to,
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });

    expect(buildEventQuery({ minPrice: 0 }, clock)).toEqual<EventQuery>({
      startsAfter: baseNow,
      minPriceInPaise: 0,
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });

    expect(buildEventQuery({ maxPrice: 250000 }, clock)).toEqual<EventQuery>({
      startsAfter: baseNow,
      maxPriceInPaise: 250000,
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });

    expect(
      buildEventQuery(
        {
          name: 'Rock',
          venue: 'Dome',
          category: 'concert',
          from,
          to,
          minPrice: 0,
          maxPrice: 250000,
        },
        clock,
      ),
    ).toEqual<EventQuery>({
      startsAfter: baseNow,
      nameContains: 'Rock',
      venueContains: 'Dome',
      category: 'concert',
      startsFrom: from,
      startsTo: to,
      minPriceInPaise: 0,
      maxPriceInPaise: 250000,
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });
  });

  it('59: always includes the startsAfter condition using the injected Clock value, even when from is provided', () => {
    let current = new Date('2026-12-12T10:00:00.000Z');
    const mutableClock: Clock = { now: () => current };

    const emptyQuery = buildEventQuery({}, mutableClock);
    expect(emptyQuery.startsAfter).toEqual(new Date('2026-12-12T10:00:00.000Z'));

    const pastFrom = new Date('2026-01-01T00:00:00.000Z');
    const queryWithPastFrom = buildEventQuery({ from: pastFrom }, mutableClock);
    expect(queryWithPastFrom.startsAfter).toEqual(new Date('2026-12-12T10:00:00.000Z'));
    expect(queryWithPastFrom.startsFrom).toEqual(pastFrom);

    current = new Date('2027-03-01T12:00:00.000Z');
    const laterQuery = buildEventQuery({}, mutableClock);
    expect(laterQuery.startsAfter).toEqual(new Date('2027-03-01T12:00:00.000Z'));
  });

  it('60: normalizes name, venue, and category before building the query without altering literal %, _, or \\', () => {
    const query = buildEventQuery(
      {
        name: '  Summer 50%_\\Show  ',
        venue: '  NSCI Dome, Mumbai  ',
        category: '  CONCERT  ',
      },
      makeClock(),
    );

    expect(query.nameContains).toBe('Summer 50%_\\Show');
    expect(query.venueContains).toBe('NSCI Dome, Mumbai');
    expect(query.category).toBe('concert');
  });

  it('61: omits filters that were not sent from the resulting query object', () => {
    const emptyQuery = buildEventQuery({}, makeClock());

    expect('nameContains' in emptyQuery).toBe(false);
    expect('venueContains' in emptyQuery).toBe(false);
    expect('category' in emptyQuery).toBe(false);
    expect('startsFrom' in emptyQuery).toBe(false);
    expect('startsTo' in emptyQuery).toBe(false);
    expect('minPriceInPaise' in emptyQuery).toBe(false);
    expect('maxPriceInPaise' in emptyQuery).toBe(false);
    expect(Object.keys(emptyQuery).sort()).toEqual(['limit', 'orderBy', 'startsAfter']);

    const nameOnly = buildEventQuery({ name: 'Jazz' }, makeClock());
    expect(Object.keys(nameOnly).sort()).toEqual([
      'limit',
      'nameContains',
      'orderBy',
      'startsAfter',
    ]);
  });
});
