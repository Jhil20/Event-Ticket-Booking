import type { Request, Response } from 'express';
import type { BookTicketsBody } from '../bookings/bookingSchemas';
import type { BookingsService } from '../bookings/bookingsService';
import { UnauthorizedError } from '../errors/AppError';
import { UNAUTHENTICATED_MESSAGE } from '../middleware/authenticate';
import type { BookingStatus, BookingWithEvent } from '../repositories/bookingRepository';

export interface SerializedBooking {
  id: string;
  userId: string;
  eventId: string;
  tickets: number;
  totalInPaise: number;
  status: BookingStatus;
  bookedAt: string;
  createdAt: string;
  event: {
    name: string;
    startsAt: string;
  };
}

const serializeBooking = (booking: BookingWithEvent): SerializedBooking => ({
  id: booking.id,
  userId: booking.userId,
  eventId: booking.eventId,
  tickets: booking.tickets,
  totalInPaise: booking.totalInPaise,
  status: booking.status,
  bookedAt: booking.bookedAt.toISOString(),
  createdAt: booking.createdAt.toISOString(),
  event: {
    name: booking.event.name,
    startsAt: booking.event.startsAt.toISOString(),
  },
});

const getParamId = (req: Request): string => {
  const rawId = req.params['id'];
  return typeof rawId === 'string' ? rawId : '';
};

/**
 * HTTP controller handling authenticated ticket booking requests.
 */
export class BookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  /**
   * Handles POST /api/events/:id/book.
   */
  book = async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
    }

    const { tickets } = req.body as BookTicketsBody;
    const booking = await this.bookingsService.bookTickets(req.user.id, getParamId(req), {
      tickets,
    });

    res.status(201).json({
      booking: serializeBooking(booking),
    });
  };
}
