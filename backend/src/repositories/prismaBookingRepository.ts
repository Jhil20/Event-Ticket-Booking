import type { Booking as PrismaBooking, PrismaClient } from '@prisma/client';
import {
  AlreadyCancelledError,
  BookingNotFoundError,
  BookingUserNotFoundError,
  EventNotFoundError,
  EventStartedError,
  InsufficientSeatsError,
  SoldOutError,
} from '../errors/domainErrors';
import type {
  BookingListQuery,
  BookingListResult,
  BookingOperationsRepository,
  BookingRepository,
  BookingStatus,
  BookingWithEvent,
  BookingWithEventSummary,
  CancelBookingRepositoryInput,
  CreateBookingRepositoryInput,
} from './bookingRepository';
import { isForeignKeyConstraintError, isRecordNotFoundError } from './prismaErrors';

const USER_FOREIGN_KEY_CONSTRAINT = 'bookings_user_id_fkey';
const CANCEL_EVENT_STARTED_MESSAGE =
  'Cannot cancel a booking for an event that has already started';

const toBookingWithEvent = (
  booking: PrismaBooking,
  event: { name: string; startsAt: Date },
): BookingWithEvent => ({
  id: booking.id,
  userId: booking.userId,
  eventId: booking.eventId,
  tickets: booking.tickets,
  totalInPaise: booking.totalInPaise,
  status: booking.status,
  bookedAt: booking.bookedAt,
  createdAt: booking.createdAt,
  event: {
    name: event.name,
    startsAt: event.startsAt,
  },
});

const toBookingWithEventSummary = (
  booking: {
    id: string;
    tickets: number;
    totalInPaise: number;
    status: BookingStatus;
    bookedAt: Date;
    cancelledAt: Date | null;
  },
  event: {
    id: string;
    code: string;
    name: string;
    venue: string;
    startsAt: Date;
  },
): BookingWithEventSummary => ({
  id: booking.id,
  tickets: booking.tickets,
  totalInPaise: booking.totalInPaise,
  status: booking.status,
  bookedAt: booking.bookedAt,
  cancelledAt: booking.cancelledAt,
  event: {
    id: event.id,
    code: event.code,
    name: event.name,
    venue: event.venue,
    startsAt: event.startsAt,
  },
});

/**
 * PostgreSQL-backed BookingRepository executing atomic booking creation, listing, and cancellation.
 */
export class PrismaBookingRepository implements BookingRepository, BookingOperationsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async bookTickets(input: CreateBookingRepositoryInput): Promise<BookingWithEvent> {
    if (!Number.isSafeInteger(input.tickets) || input.tickets < 1) {
      throw new Error('tickets must be a positive safe integer');
    }

    return this.prisma.$transaction(async (tx) => {
      let updatedEvent: {
        id: string;
        name: string;
        startsAt: Date;
        priceInPaise: number;
        seatsAvailable: number;
      };

      try {
        updatedEvent = await tx.event.update({
          where: {
            id: input.eventId,
            seatsAvailable: { gte: input.tickets },
            startsAt: { gt: input.bookedAt },
          },
          data: {
            seatsAvailable: { decrement: input.tickets },
          },
          select: {
            id: true,
            name: true,
            startsAt: true,
            priceInPaise: true,
            seatsAvailable: true,
          },
        });
      } catch (err: unknown) {
        if (isRecordNotFoundError(err)) {
          const existing = await tx.event.findUnique({
            where: { id: input.eventId },
            select: { startsAt: true, seatsAvailable: true },
          });
          if (!existing) {
            throw new EventNotFoundError(input.eventId);
          }
          if (existing.startsAt.getTime() <= input.bookedAt.getTime()) {
            throw new EventStartedError(input.eventId);
          }
          if (existing.seatsAvailable === 0) {
            throw new SoldOutError(input.eventId);
          }
          throw new InsufficientSeatsError(input.eventId);
        }
        throw err;
      }

      const totalInPaise = updatedEvent.priceInPaise * input.tickets;

      try {
        const createdBooking = await tx.booking.create({
          data: {
            userId: input.userId,
            eventId: updatedEvent.id,
            tickets: input.tickets,
            totalInPaise,
            status: 'CONFIRMED',
            bookedAt: input.bookedAt,
          },
        });

        return toBookingWithEvent(createdBooking, updatedEvent);
      } catch (err: unknown) {
        if (isForeignKeyConstraintError(err, USER_FOREIGN_KEY_CONSTRAINT)) {
          throw new BookingUserNotFoundError(input.userId);
        }
        throw err;
      }
    });
  }

  async findByUserId(query: BookingListQuery): Promise<BookingListResult> {
    const rows = await this.prisma.booking.findMany({
      where: { userId: query.userId },
      orderBy: [{ bookedAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: {
        id: true,
        tickets: true,
        totalInPaise: true,
        status: true,
        bookedAt: true,
        cancelledAt: true,
        event: {
          select: {
            id: true,
            code: true,
            name: true,
            venue: true,
            startsAt: true,
          },
        },
      },
    });

    const truncated = rows.length > query.limit;
    const sliced = truncated ? rows.slice(0, query.limit) : rows;
    return {
      bookings: sliced.map((row) => toBookingWithEventSummary(row, row.event)),
      truncated,
    };
  }

  async cancelBooking(input: CancelBookingRepositoryInput): Promise<BookingWithEventSummary> {
    return this.prisma.$transaction(async (tx) => {
      let updatedBooking: {
        id: string;
        userId: string;
        eventId: string;
        tickets: number;
        totalInPaise: number;
        status: BookingStatus;
        bookedAt: Date;
        cancelledAt: Date | null;
      };

      try {
        updatedBooking = await tx.booking.update({
          where: {
            id: input.bookingId,
            userId: input.userId,
            status: 'CONFIRMED',
            event: {
              startsAt: { gt: input.cancelledAt },
            },
          },
          data: {
            status: 'CANCELLED',
            cancelledAt: input.cancelledAt,
          },
          select: {
            id: true,
            userId: true,
            eventId: true,
            tickets: true,
            totalInPaise: true,
            status: true,
            bookedAt: true,
            cancelledAt: true,
          },
        });
      } catch (err: unknown) {
        if (isRecordNotFoundError(err)) {
          const existing = await tx.booking.findUnique({
            where: { id: input.bookingId },
            select: {
              userId: true,
              status: true,
              event: {
                select: {
                  id: true,
                  startsAt: true,
                },
              },
            },
          });

          if (!existing || existing.userId !== input.userId) {
            throw new BookingNotFoundError(input.bookingId);
          }
          if (existing.status === 'CANCELLED') {
            throw new AlreadyCancelledError(input.bookingId);
          }
          if (existing.event.startsAt.getTime() <= input.cancelledAt.getTime()) {
            throw new EventStartedError(existing.event.id, CANCEL_EVENT_STARTED_MESSAGE);
          }
          throw new EventStartedError(existing.event.id, CANCEL_EVENT_STARTED_MESSAGE);
        }
        throw err;
      }

      if (!Number.isSafeInteger(updatedBooking.tickets) || updatedBooking.tickets < 1) {
        throw new Error('tickets must be a positive safe integer');
      }

      const updatedEvent = await tx.event.update({
        where: { id: updatedBooking.eventId },
        data: {
          seatsAvailable: { increment: updatedBooking.tickets },
        },
        select: {
          id: true,
          code: true,
          name: true,
          venue: true,
          startsAt: true,
        },
      });

      return toBookingWithEventSummary(
        {
          ...updatedBooking,
          cancelledAt: updatedBooking.cancelledAt ?? input.cancelledAt,
        },
        updatedEvent,
      );
    });
  }
}
