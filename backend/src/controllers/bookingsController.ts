import type { Request, Response } from 'express';
import type { BookTicketsBody } from '../bookings/bookingSchemas';
import type { BookingsService, MyBookingItem } from '../bookings/bookingsService';
import { UnauthorizedError } from '../errors/AppError';
import { UNAUTHENTICATED_MESSAGE } from '../middleware/authenticate';
import type { BookingStatus, BookingWithEvent } from '../repositories/bookingRepository';

export interface SerializedBooking {
  id: string;
  userId: string;
  eventId: string;
  tickets: number;
  seats: string[];
  totalInPaise: number;
  status: BookingStatus;
  bookedAt: string;
  createdAt: string;
  event: {
    name: string;
    startsAt: string;
  };
}

export interface SerializedMyBooking {
  id: string;
  tickets: number;
  seats: string[];
  totalInPaise: number;
  status: BookingStatus;
  bookedAt: string;
  cancelledAt: string | null;
  canCancel: boolean;
  event: {
    id: string;
    code: string;
    name: string;
    venue: string;
    startsAt: string;
  };
}

const serializeBooking = (booking: BookingWithEvent): SerializedBooking => ({
  id: booking.id,
  userId: booking.userId,
  eventId: booking.eventId,
  tickets: booking.tickets,
  seats: booking.seats,
  totalInPaise: booking.totalInPaise,
  status: booking.status,
  bookedAt: booking.bookedAt.toISOString(),
  createdAt: booking.createdAt.toISOString(),
  event: {
    name: booking.event.name,
    startsAt: booking.event.startsAt.toISOString(),
  },
});

const serializeMyBooking = (booking: MyBookingItem): SerializedMyBooking => ({
  id: booking.id,
  tickets: booking.tickets,
  seats: booking.seats,
  totalInPaise: booking.totalInPaise,
  status: booking.status,
  bookedAt: booking.bookedAt.toISOString(),
  cancelledAt: booking.cancelledAt ? booking.cancelledAt.toISOString() : null,
  canCancel: booking.canCancel,
  event: {
    id: booking.event.id,
    code: booking.event.code,
    name: booking.event.name,
    venue: booking.event.venue,
    startsAt: booking.event.startsAt.toISOString(),
  },
});

const getParamId = (req: Request): string => {
  const rawId = req.params['id'];
  return typeof rawId === 'string' ? rawId : '';
};

/**
 * HTTP controller handling authenticated ticket booking, listing, and cancellation requests.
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

    const { tickets, seats } = req.body as BookTicketsBody;
    const booking = await this.bookingsService.bookTickets(req.user.id, getParamId(req), {
      tickets,
      ...(seats !== undefined ? { seats } : {}),
    });

    res.status(201).json({
      booking: serializeBooking(booking),
    });
  };

  /**
   * Handles GET /api/events/:id/seats.
   */
  getEventSeats = async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
    }

    const result = await this.bookingsService.getEventSeats(req.user.id, getParamId(req));
    res.status(200).json(result);
  };

  /**
   * Handles GET /api/bookings/me.
   */
  listMyBookings = async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
    }

    const result = await this.bookingsService.listMyBookings(req.user.id);

    res.status(200).json({
      bookings: result.bookings.map(serializeMyBooking),
      truncated: result.truncated,
      limit: result.limit,
    });
  };

  /**
   * Handles POST /api/bookings/:id/cancel.
   */
  cancel = async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
    }

    const cancelled = await this.bookingsService.cancelBooking(req.user.id, getParamId(req));

    res.status(200).json({
      booking: serializeMyBooking(cancelled),
    });
  };
}
