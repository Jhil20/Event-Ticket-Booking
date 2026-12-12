import { ConflictError, NotFoundError, ValidationError } from '../src/errors/AppError';
import {
  DuplicateEventCodeError,
  EventAlreadyStartedError,
  EventNotFoundError,
  SeatLimitExceededError,
} from '../src/errors/domainErrors';
import { MAX_ADD_SEATS_PER_REQUEST } from '../src/events/eventSchemas';
import { EventsService, type UpdateEventInput } from '../src/events/eventsService';
import type {
  CreateEventRepositoryInput,
  EventQueryResult,
  EventRecord,
  EventRepository,
  UpdateEventRepositoryInput,
} from '../src/repositories/eventRepository';
import type { EventQuery } from '../src/events/eventQueryBuilder';
import type { Clock } from '../src/utils/clock';

const makeEvent = (overrides: Partial<EventRecord> = {}): EventRecord => ({
  id: '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab',
  code: 'FEST-2027',
  name: 'Summer Fest',
  venue: 'NSCI Dome',
  category: 'concert',
  startsAt: new Date('2027-06-15T18:00:00.000Z'),
  priceInPaise: 250000,
  seatsAvailable: 100,
  createdAt: new Date('2026-12-12T10:00:00.000Z'),
  updatedAt: new Date('2026-12-12T10:00:00.000Z'),
  ...overrides,
});

describe('EventsService unit tests (fake repository, no DB, no HTTP)', () => {
  const createFakeRepo = () => {
    const create = jest
      .fn<Promise<EventRecord>, [CreateEventRepositoryInput]>()
      .mockResolvedValue(makeEvent());
    const findById = jest
      .fn<Promise<EventRecord | null>, [string]>()
      .mockResolvedValue(makeEvent());
    const update = jest
      .fn<Promise<EventRecord | null>, [string, UpdateEventRepositoryInput]>()
      .mockResolvedValue(makeEvent());
    const deleteFn = jest.fn<Promise<boolean>, [string]>().mockResolvedValue(true);
    const addSeats = jest
      .fn<Promise<EventRecord>, [string, number, Date]>()
      .mockResolvedValue(makeEvent());
    const find = jest
      .fn<Promise<EventQueryResult>, [EventQuery]>()
      .mockResolvedValue({ events: [], truncated: false });

    const repo: EventRepository = {
      create,
      findById,
      find,
      update,
      delete: deleteFn,
      addSeats,
    };

    return {
      repo,
      mocks: { create, findById, find, update, delete: deleteFn, addSeats },
    };
  };

  it('54: propagates DuplicateEventCodeError from repository on create and update', async () => {
    const { repo, mocks } = createFakeRepo();
    mocks.create.mockRejectedValue(new DuplicateEventCodeError('FEST-2027'));
    mocks.update.mockRejectedValue(new DuplicateEventCodeError('OTHER-2027'));
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new EventsService({ eventRepository: repo, clock });

    await expect(
      service.create({
        code: 'FEST-2027',
        name: 'Summer Fest',
        venue: 'NSCI Dome',
        category: 'concert',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 250000,
        seatsAvailable: 100,
      }),
    ).rejects.toBeInstanceOf(DuplicateEventCodeError);

    await expect(
      service.update('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab', {
        code: 'OTHER-2027',
      }),
    ).rejects.toBeInstanceOf(DuplicateEventCodeError);
  });

  it('55: normalizes code (trim + upper-case) and trims name and venue before calling repository', async () => {
    const { repo, mocks } = createFakeRepo();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new EventsService({ eventRepository: repo, clock });

    await service.create({
      code: '  mixed-code-1  ',
      name: '  Concert Name  ',
      venue: '  Grand Hall  ',
      category: 'concert',
      startsAt: new Date('2027-06-15T18:00:00.000Z'),
      priceInPaise: 1000,
      seatsAvailable: 50,
    });

    expect(mocks.create).toHaveBeenCalledWith({
      code: 'MIXED-CODE-1',
      name: 'Concert Name',
      venue: 'Grand Hall',
      category: 'concert',
      startsAt: new Date('2027-06-15T18:00:00.000Z'),
      priceInPaise: 1000,
      seatsAvailable: 50,
    });

    await service.update('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab', {
      code: '  new-code-2  ',
      name: '  Updated Name  ',
      venue: '  Updated Venue  ',
    });

    expect(mocks.update).toHaveBeenCalledWith('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab', {
      code: 'NEW-CODE-2',
      name: 'Updated Name',
      venue: 'Updated Venue',
    });
  });

  it('56: uses injected Clock for past-date rule on create/update and already-started edit rejection', async () => {
    let currentTime = new Date('2027-06-15T17:59:59.000Z');
    const clock: Clock = { now: () => currentTime };
    const { repo, mocks } = createFakeRepo();
    mocks.findById.mockResolvedValue(makeEvent({ startsAt: new Date('2027-06-15T18:00:00.000Z') }));
    const service = new EventsService({ eventRepository: repo, clock });

    await expect(
      service.create({
        code: 'CLK-1',
        name: 'Clock Event',
        venue: 'Hall',
        category: 'conference',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 0,
        seatsAvailable: 10,
      }),
    ).resolves.toBeDefined();

    currentTime = new Date('2027-06-15T18:00:00.000Z');

    await expect(
      service.create({
        code: 'CLK-2',
        name: 'Clock Event',
        venue: 'Hall',
        category: 'conference',
        startsAt: new Date('2027-06-15T18:00:00.000Z'),
        priceInPaise: 0,
        seatsAvailable: 10,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      service.update('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab', {
        venue: 'New Hall',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('57: never reaches the repository when the startsAt rule check fails', async () => {
    const { repo, mocks } = createFakeRepo();
    const clock: Clock = { now: () => new Date('2027-01-01T12:00:00.000Z') };
    const service = new EventsService({ eventRepository: repo, clock });

    await expect(
      service.create({
        code: 'PAST-1',
        name: 'Past Event',
        venue: 'Hall',
        category: 'theatre',
        startsAt: new Date('2027-01-01T12:00:00.000Z'),
        priceInPaise: 500,
        seatsAvailable: 20,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      service.update('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab', {
        startsAt: new Date('2027-01-01T11:59:59.000Z'),
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.findById).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('64 & 67: update method has no seatsAvailable parameter in its type and passes no seatsAvailable to repository', async () => {
    type HasSeatsParam = 'seatsAvailable' extends keyof UpdateEventInput ? true : false;
    const hasSeatsParam: HasSeatsParam = false;
    expect(hasSeatsParam).toBe(false);

    const badUpdate: UpdateEventInput = {
      venue: 'Hall B',
      // @ts-expect-error seatsAvailable must not exist on UpdateEventInput
      seatsAvailable: 999,
    };
    expect(badUpdate.venue).toBe('Hall B');

    const { repo, mocks } = createFakeRepo();
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new EventsService({ eventRepository: repo, clock });

    await service.update('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab', {
      venue: 'Hall B',
      priceInPaise: 1500,
    });

    const updatePayload = mocks.update.mock.calls[0]?.[1];
    expect(updatePayload).toEqual({ venue: 'Hall B', priceInPaise: 1500 });
    expect(updatePayload).toBeDefined();
    expect('seatsAvailable' in (updatePayload as object)).toBe(false);
  });

  it('throws NotFoundError when updating or deleting a missing event', async () => {
    const { repo, mocks } = createFakeRepo();
    mocks.findById.mockResolvedValue(null);
    mocks.delete.mockResolvedValue(false);
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const service = new EventsService({ eventRepository: repo, clock });

    await expect(
      service.update('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab', { venue: 'Hall' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.delete('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('44 & 47: addSeats calls repository.addSeats once with event ID, seats, and clock.now() without reading first', async () => {
    const fixedNow = new Date('2026-12-12T10:00:00.000Z');
    const clock: Clock = { now: () => fixedNow };
    const updated = makeEvent({ seatsAvailable: 150 });
    const { repo, mocks } = createFakeRepo();
    mocks.addSeats.mockResolvedValue(updated);
    const service = new EventsService({ eventRepository: repo, clock });

    const result = await service.addSeats('8a4f2c10-6b3e-4d1a-9f5c-1234567890ab', 50);

    expect(mocks.findById).not.toHaveBeenCalled();
    expect(mocks.addSeats).toHaveBeenCalledTimes(1);
    expect(mocks.addSeats).toHaveBeenCalledWith(
      '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab',
      50,
      fixedNow,
    );
    expect(result).toBe(updated);
  });

  it('45: addSeats maps EventNotFoundError, SeatLimitExceededError, and EventAlreadyStartedError', async () => {
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const { repo, mocks } = createFakeRepo();
    const service = new EventsService({ eventRepository: repo, clock });
    const eventId = '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab';

    mocks.addSeats.mockRejectedValueOnce(new EventNotFoundError(eventId));
    await expect(service.addSeats(eventId, 10)).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Event not found',
    });

    mocks.addSeats.mockRejectedValueOnce(new SeatLimitExceededError(eventId));
    await expect(service.addSeats(eventId, 10)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SEAT_LIMIT_EXCEEDED',
      message: 'Adding seats would exceed the maximum seat capacity',
    });

    mocks.addSeats.mockRejectedValueOnce(new EventAlreadyStartedError(eventId));
    await expect(service.addSeats(eventId, 10)).rejects.toMatchObject({
      statusCode: 409,
      code: 'EVENT_ALREADY_STARTED',
      message: 'Cannot add seats to an event that has already started',
    });

    const unexpected = new Error('Unexpected failure');
    mocks.addSeats.mockRejectedValueOnce(unexpected);
    await expect(service.addSeats(eventId, 10)).rejects.toBe(unexpected);
  });

  it('46 & 47: addSeats never calls repository or reads seats when defensive rule check fails', async () => {
    const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
    const { repo, mocks } = createFakeRepo();
    const service = new EventsService({ eventRepository: repo, clock });
    const eventId = '8a4f2c10-6b3e-4d1a-9f5c-1234567890ab';

    for (const invalidSeats of [
      0,
      -1,
      -50,
      1.5,
      MAX_ADD_SEATS_PER_REQUEST + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      await expect(service.addSeats(eventId, invalidSeats)).rejects.toBeInstanceOf(ValidationError);
    }

    await expect(service.addSeats('', 10)).rejects.toBeInstanceOf(ValidationError);
    await expect(service.addSeats('   ', 10)).rejects.toBeInstanceOf(ValidationError);

    expect(mocks.findById).not.toHaveBeenCalled();
    expect(mocks.addSeats).not.toHaveBeenCalled();
  });
});
