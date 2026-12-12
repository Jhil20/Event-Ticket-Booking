import type { Booking as PrismaBooking, PrismaClient } from '@prisma/client';
import {
  BookingUserNotFoundError,
  EventNotFoundError,
  EventStartedError,
  InsufficientSeatsError,
  SoldOutError,
} from '../errors/domainErrors';
import type {
  BookingRepository,
  BookingWithEvent,
  CreateBookingRepositoryInput,
} from './bookingRepository';
import { isForeignKeyConstraintError, isRecordNotFoundError } from './prismaErrors';

const USER_FOREIGN_KEY_CONSTRAINT = 'bookings_user_id_fkey';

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

/**
 * PostgreSQL-backed BookingRepository executing atomic conditional seat reservation and booking creation.
 */
export class PrismaBookingRepository implements BookingRepository {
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
}
