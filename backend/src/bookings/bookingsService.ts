import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../errors/AppError';
import {
  BookingUserNotFoundError,
  EventNotFoundError,
  EventStartedError,
  InsufficientSeatsError,
  SoldOutError,
} from '../errors/domainErrors';
import type { BookingRepository, BookingWithEvent } from '../repositories/bookingRepository';
import type { Clock } from '../utils/clock';
import { MAX_TICKETS_PER_BOOKING } from './bookingConstants';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BookTicketsInput {
  tickets: number;
}

export interface BookingsServiceDependencies {
  bookingRepository: BookingRepository;
  clock: Clock;
}

/**
 * Ticket booking domain service depending strictly on BookingRepository and Clock interfaces.
 */
export class BookingsService {
  private readonly bookingRepository: BookingRepository;
  private readonly clock: Clock;

  constructor(deps: BookingsServiceDependencies) {
    this.bookingRepository = deps.bookingRepository;
    this.clock = deps.clock;
  }

  /**
   * Validates caller identity, event ID, and ticket count, then atomically reserves tickets.
   */
  async bookTickets(
    userId: string,
    eventId: string,
    input: BookTicketsInput,
  ): Promise<BookingWithEvent> {
    if (userId.trim().length < 1) {
      throw new UnauthorizedError('Unauthorized');
    }

    if (!UUID_REGEX.test(eventId)) {
      throw new ValidationError('id: Invalid event ID format');
    }

    if (
      !Number.isSafeInteger(input.tickets) ||
      input.tickets < 1 ||
      input.tickets > MAX_TICKETS_PER_BOOKING
    ) {
      throw new ValidationError(
        `tickets: tickets must be a whole number between 1 and ${MAX_TICKETS_PER_BOOKING}`,
      );
    }

    const bookedAt = this.clock.now();

    try {
      return await this.bookingRepository.bookTickets({
        userId,
        eventId,
        tickets: input.tickets,
        bookedAt,
      });
    } catch (err: unknown) {
      if (err instanceof EventNotFoundError) {
        throw new NotFoundError('Event not found');
      }
      if (err instanceof EventStartedError) {
        throw new ConflictError(
          'Cannot book tickets for an event that has already started',
          'EVENT_ALREADY_STARTED',
        );
      }
      if (err instanceof InsufficientSeatsError) {
        throw new ConflictError(
          'Not enough seats available for this booking',
          'INSUFFICIENT_SEATS',
        );
      }
      if (err instanceof SoldOutError) {
        throw new ConflictError('Event is sold out', 'SOLD_OUT');
      }
      if (err instanceof BookingUserNotFoundError) {
        throw new UnauthorizedError('Unauthorized');
      }
      throw err;
    }
  }
}
