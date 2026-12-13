import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../errors/AppError';
import {
  AlreadyCancelledError,
  BookingNotFoundError,
  BookingUserNotFoundError,
  EventNotFoundError,
  EventStartedError,
  InsufficientSeatsError,
  SeatAlreadyTakenError,
  SoldOutError,
} from '../errors/domainErrors';
import type {
  BookingOperationsRepository,
  BookingRepository,
  BookingStatus,
  BookingWithEvent,
  BookingWithEventSummary,
  EventSeatsRepository,
  EventSeatsResult,
} from '../repositories/bookingRepository';
import type { Clock } from '../utils/clock';
import { MAX_BOOKING_QUERY_LIMIT, MAX_TICKETS_PER_BOOKING } from './bookingConstants';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEAT_LABEL_REGEX = /^[A-Z][1-9]\d{0,2}$/;

export interface BookTicketsInput {
  tickets: number;
  seats?: string[];
}

export interface MyBookingItem extends BookingWithEventSummary {
  canCancel: boolean;
}

export interface MyBookingsResult {
  bookings: MyBookingItem[];
  truncated: boolean;
  limit: number;
}

export interface BookingsServiceDependencies {
  bookingRepository: BookingRepository;
  bookingOperationsRepository?: BookingOperationsRepository;
  eventSeatsRepository?: EventSeatsRepository;
  clock: Clock;
}

const isBookingOperationsRepository = (
  repo: BookingRepository,
): repo is BookingRepository & BookingOperationsRepository =>
  'findByUserId' in repo &&
  typeof repo.findByUserId === 'function' &&
  'cancelBooking' in repo &&
  typeof repo.cancelBooking === 'function';

const isEventSeatsRepository = (
  repo: BookingRepository,
): repo is BookingRepository & EventSeatsRepository =>
  'getEventSeats' in repo && typeof repo.getEventSeats === 'function';

const computeCanCancel = (status: BookingStatus, eventStartsAt: Date, now: Date): boolean =>
  status === 'CONFIRMED' && eventStartsAt.getTime() > now.getTime();

/**
 * Ticket booking domain service depending strictly on repository and Clock interfaces.
 */
export class BookingsService {
  private readonly bookingRepository: BookingRepository;
  private readonly bookingOperationsRepository?: BookingOperationsRepository;
  private readonly eventSeatsRepository?: EventSeatsRepository;
  private readonly clock: Clock;

  constructor(deps: BookingsServiceDependencies) {
    this.bookingRepository = deps.bookingRepository;
    this.bookingOperationsRepository =
      deps.bookingOperationsRepository ??
      (isBookingOperationsRepository(deps.bookingRepository) ? deps.bookingRepository : undefined);
    this.eventSeatsRepository =
      deps.eventSeatsRepository ??
      (isEventSeatsRepository(deps.bookingRepository) ? deps.bookingRepository : undefined);
    this.clock = deps.clock;
  }

  private getOperationsRepository(): BookingOperationsRepository {
    if (!this.bookingOperationsRepository) {
      throw new Error('BookingOperationsRepository is required for listing and cancellation');
    }
    return this.bookingOperationsRepository;
  }

  private getEventSeatsRepository(): EventSeatsRepository {
    if (!this.eventSeatsRepository) {
      throw new Error('EventSeatsRepository is required for seat occupancy queries');
    }
    return this.eventSeatsRepository;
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

    let normalizedSeats: string[] | undefined;
    if (input.seats !== undefined) {
      if (input.seats.length !== input.tickets) {
        throw new ValidationError('seats: seats length must match tickets count');
      }
      const seen = new Set<string>();
      normalizedSeats = [];
      for (const rawSeat of input.seats) {
        const seat = rawSeat.toUpperCase();
        if (!SEAT_LABEL_REGEX.test(seat)) {
          throw new ValidationError('seats: Each seat label must match format like A1 or B12');
        }
        if (seen.has(seat)) {
          throw new ValidationError('seats: seats must contain unique labels');
        }
        seen.add(seat);
        normalizedSeats.push(seat);
      }
    }

    const bookedAt = this.clock.now();

    try {
      return await this.bookingRepository.bookTickets({
        userId,
        eventId,
        tickets: input.tickets,
        ...(normalizedSeats !== undefined ? { seats: normalizedSeats } : {}),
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
      if (err instanceof SeatAlreadyTakenError) {
        throw new ConflictError(
          'One or more selected seats are already taken',
          'SEAT_ALREADY_TAKEN',
        );
      }
      if (err instanceof BookingUserNotFoundError) {
        throw new UnauthorizedError('Unauthorized');
      }
      throw err;
    }
  }

  /**
   * Returns live seat occupancy for an event partitioned into mySeats and takenSeats.
   */
  async getEventSeats(userId: string, eventId: string): Promise<EventSeatsResult> {
    if (userId.trim().length < 1) {
      throw new UnauthorizedError('Unauthorized');
    }

    if (!UUID_REGEX.test(eventId)) {
      throw new ValidationError('id: Invalid event ID format');
    }

    try {
      return await this.getEventSeatsRepository().getEventSeats({ eventId, userId });
    } catch (err: unknown) {
      if (err instanceof EventNotFoundError) {
        throw new NotFoundError('Event not found');
      }
      throw err;
    }
  }

  /**
   * Returns only the authenticated user's bookings newest-first with server-computed canCancel.
   */
  async listMyBookings(userId: string): Promise<MyBookingsResult> {
    if (userId.trim().length < 1) {
      throw new UnauthorizedError('Unauthorized');
    }

    const now = this.clock.now();
    const result = await this.getOperationsRepository().findByUserId({
      userId,
      limit: MAX_BOOKING_QUERY_LIMIT,
    });

    return {
      bookings: result.bookings.map((booking) => ({
        ...booking,
        canCancel: computeCanCancel(booking.status, booking.event.startsAt, now),
      })),
      truncated: result.truncated,
      limit: MAX_BOOKING_QUERY_LIMIT,
    };
  }

  /**
   * Validates caller and booking ID, then atomically cancels the booking and restores seats.
   */
  async cancelBooking(userId: string, bookingId: string): Promise<MyBookingItem> {
    if (userId.trim().length < 1) {
      throw new UnauthorizedError('Unauthorized');
    }

    if (!UUID_REGEX.test(bookingId)) {
      throw new ValidationError('id: Invalid booking ID format');
    }

    const now = this.clock.now();

    try {
      const cancelled = await this.getOperationsRepository().cancelBooking({
        bookingId,
        userId,
        cancelledAt: now,
      });

      return {
        ...cancelled,
        canCancel: computeCanCancel(cancelled.status, cancelled.event.startsAt, now),
      };
    } catch (err: unknown) {
      if (err instanceof BookingNotFoundError) {
        throw new NotFoundError('Booking not found');
      }
      if (err instanceof AlreadyCancelledError) {
        throw new ConflictError('Booking is already cancelled', 'ALREADY_CANCELLED');
      }
      if (err instanceof EventStartedError) {
        throw new ConflictError(
          'Cannot cancel a booking for an event that has already started',
          'EVENT_ALREADY_STARTED',
        );
      }
      throw err;
    }
  }
}
