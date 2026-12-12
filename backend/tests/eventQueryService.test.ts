import { ValidationError } from '../src/errors/AppError';
import {
  MAX_EVENT_NAME_LENGTH,
  MAX_EVENT_VENUE_LENGTH,
  MAX_PRICE_IN_PAISE,
} from '../src/events/eventSchemas';
import { MAX_EVENT_QUERY_LIMIT, type EventQuery } from '../src/events/eventQueryBuilder';
import { EventQueryService } from '../src/events/eventQueryService';
import type { EventQueryRepository, EventQueryResult } from '../src/repositories/eventRepository';
import type { Clock } from '../src/utils/clock';

describe('EventQueryService unit tests (fake repository, no DB, no HTTP)', () => {
  const fixedNow = new Date('2026-12-12T10:00:00.000Z');
  const clock: Clock = { now: () => fixedNow };

  const makeFakeRepo = (result: EventQueryResult = { events: [], truncated: false }) => {
    const find = jest.fn<Promise<EventQueryResult>, [EventQuery]>().mockResolvedValue(result);
    const repo: EventQueryRepository = { find };
    return { repo, find };
  };

  it('62: passes the built query to the fake repository unchanged and returns what it gets', async () => {
    const expectedResult: EventQueryResult = {
      events: [
        {
          id: '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab',
          code: 'ROCK-2027',
          name: 'Rock Night',
          venue: 'NSCI Dome',
          category: 'concert',
          startsAt: new Date('2027-06-15T18:00:00.000Z'),
          priceInPaise: 150000,
          seatsAvailable: 0,
        },
      ],
      truncated: false,
    };
    const { repo, find } = makeFakeRepo(expectedResult);
    const service = new EventQueryService({ eventRepository: repo, clock });

    const from = new Date('2027-06-01T00:00:00.000Z');
    const to = new Date('2027-06-30T23:59:59.000Z');
    const actual = await service.findUpcoming({
      name: '  Rock  ',
      venue: '  NSCI  ',
      category: '  CONCERT  ',
      from,
      to,
      minPrice: 0,
      maxPrice: 200000,
    });

    expect(find).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith({
      startsAfter: fixedNow,
      nameContains: 'Rock',
      venueContains: 'NSCI',
      category: 'concert',
      startsFrom: from,
      startsTo: to,
      minPriceInPaise: 0,
      maxPriceInPaise: 200000,
      orderBy: [
        { field: 'startsAt', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      limit: MAX_EVENT_QUERY_LIMIT,
    });
    expect(actual).toBe(expectedResult);
  });

  it('63: never calls the repository when validation fails', async () => {
    const { repo, find } = makeFakeRepo();
    const service = new EventQueryService({ eventRepository: repo, clock });

    const invalidCases = [
      { name: '' },
      { name: '   ' },
      { name: 'N'.repeat(MAX_EVENT_NAME_LENGTH + 1) },
      { venue: '' },
      { venue: '   ' },
      { venue: 'V'.repeat(MAX_EVENT_VENUE_LENGTH + 1) },
      { category: '' },
      { category: 'music' },
      { from: new Date('invalid-date') },
      { to: new Date('invalid-date') },
      {
        from: new Date('2027-07-02T00:00:00.000Z'),
        to: new Date('2027-07-01T00:00:00.000Z'),
      },
      { minPrice: -1 },
      { maxPrice: -1 },
      { minPrice: 10.5 },
      { maxPrice: 99.9 },
      { minPrice: MAX_PRICE_IN_PAISE + 1 },
      { maxPrice: MAX_PRICE_IN_PAISE + 1 },
      { minPrice: 5000, maxPrice: 1000 },
    ];

    for (const invalidInput of invalidCases) {
      await expect(service.findUpcoming(invalidInput)).rejects.toBeInstanceOf(ValidationError);
    }

    expect(find).toHaveBeenCalledTimes(0);
  });
});
