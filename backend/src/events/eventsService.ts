import { ConflictError, NotFoundError, ValidationError } from '../errors/AppError';
import {
  EventAlreadyStartedError,
  EventHasBookingsError,
  EventNotFoundError,
  SeatLimitExceededError,
} from '../errors/domainErrors';
import type {
  EventCategory,
  EventRecord,
  EventRepository,
  UpdateEventRepositoryInput,
} from '../repositories/eventRepository';
import type { Clock } from '../utils/clock';
import { MAX_ADD_SEATS_PER_REQUEST } from './eventConstants';

export interface CreateEventInput {
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: Date;
  priceInPaise: number;
  seatsAvailable: number;
}

export interface UpdateEventInput {
  code?: string;
  name?: string;
  venue?: string;
  category?: EventCategory;
  startsAt?: Date;
  priceInPaise?: number;
}

export interface EventsServiceDependencies {
  eventRepository: EventRepository;
  clock: Clock;
}

const normalizeCode = (code: string): string => code.trim().toUpperCase();
const normalizeText = (value: string): string => value.trim();

/**
 * Event management domain service depending strictly on EventRepository and Clock.
 */
export class EventsService {
  private readonly eventRepository: EventRepository;
  private readonly clock: Clock;

  constructor(deps: EventsServiceDependencies) {
    this.eventRepository = deps.eventRepository;
    this.clock = deps.clock;
  }

  private assertStartsAtInFuture(startsAt: Date): void {
    if (startsAt.getTime() <= this.clock.now().getTime()) {
      throw new ValidationError('startsAt: startsAt must be in the future');
    }
  }

  /**
   * Validates future start time, normalizes text fields, and persists a new event.
   */
  async create(input: CreateEventInput): Promise<EventRecord> {
    this.assertStartsAtInFuture(input.startsAt);

    return this.eventRepository.create({
      code: normalizeCode(input.code),
      name: normalizeText(input.name),
      venue: normalizeText(input.venue),
      category: input.category,
      startsAt: input.startsAt,
      priceInPaise: input.priceInPaise,
      seatsAvailable: input.seatsAvailable,
    });
  }

  /**
   * Updates mutable metadata for an upcoming event without modifying seatsAvailable.
   */
  async update(id: string, input: UpdateEventInput): Promise<EventRecord> {
    if (input.startsAt !== undefined) {
      this.assertStartsAtInFuture(input.startsAt);
    }

    const updateData: UpdateEventRepositoryInput = {
      ...(input.code !== undefined ? { code: normalizeCode(input.code) } : {}),
      ...(input.name !== undefined ? { name: normalizeText(input.name) } : {}),
      ...(input.venue !== undefined ? { venue: normalizeText(input.venue) } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.startsAt !== undefined ? { startsAt: input.startsAt } : {}),
      ...(input.priceInPaise !== undefined ? { priceInPaise: input.priceInPaise } : {}),
    };

    const existing = await this.eventRepository.findById(id);
    if (!existing) {
      throw new NotFoundError('Event not found');
    }

    if (existing.startsAt.getTime() <= this.clock.now().getTime()) {
      throw new ConflictError(
        'Cannot edit an event that has already started',
        'EVENT_ALREADY_STARTED',
      );
    }

    const updated = await this.eventRepository.update(id, updateData);
    if (!updated) {
      throw new NotFoundError('Event not found');
    }

    return updated;
  }

  /**
   * Deletes an existing event by ID or throws NotFoundError / ConflictError if booked.
   */
  async delete(id: string): Promise<void> {
    try {
      const deleted = await this.eventRepository.delete(id);
      if (!deleted) {
        throw new NotFoundError('Event not found');
      }
    } catch (err: unknown) {
      if (err instanceof EventHasBookingsError) {
        throw new ConflictError(
          'Cannot delete an event with existing bookings',
          'EVENT_HAS_BOOKINGS',
        );
      }
      throw err;
    }
  }

  /**
   * Atomically increments seatsAvailable for an upcoming event and maps domain errors to AppErrors.
   */
  async addSeats(id: string, seats: number): Promise<EventRecord> {
    if (id.trim().length < 1) {
      throw new ValidationError('id: Invalid event ID format');
    }

    if (!Number.isSafeInteger(seats) || seats < 1 || seats > MAX_ADD_SEATS_PER_REQUEST) {
      throw new ValidationError(
        `seats: seats must be a whole number between 1 and ${MAX_ADD_SEATS_PER_REQUEST}`,
      );
    }

    try {
      return await this.eventRepository.addSeats(id, seats, this.clock.now());
    } catch (err: unknown) {
      if (err instanceof EventNotFoundError) {
        throw new NotFoundError('Event not found');
      }
      if (err instanceof SeatLimitExceededError) {
        throw new ConflictError(
          'Adding seats would exceed the maximum seat capacity',
          'SEAT_LIMIT_EXCEEDED',
        );
      }
      if (err instanceof EventAlreadyStartedError) {
        throw new ConflictError(
          'Cannot add seats to an event that has already started',
          'EVENT_ALREADY_STARTED',
        );
      }
      throw err;
    }
  }
}
