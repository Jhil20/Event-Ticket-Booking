export type BookingStatus = 'CONFIRMED' | 'CANCELLED';

/**
 * Minimal event summary returned alongside a newly created booking.
 */
export interface BookingEventSummary {
  name: string;
  startsAt: Date;
}

/**
 * Event summary returned in user booking history and cancellation responses.
 */
export interface MyBookingEventSummary {
  id: string;
  code: string;
  name: string;
  venue: string;
  startsAt: Date;
}

/**
 * Persisted booking entity returned from the repository layer.
 */
export interface BookingRecord {
  id: string;
  userId: string;
  eventId: string;
  tickets: number;
  seats: string[];
  totalInPaise: number;
  status: BookingStatus;
  bookedAt: Date;
  createdAt: Date;
}

/**
 * Booking entity paired with its event summary.
 */
export interface BookingWithEvent extends BookingRecord {
  event: BookingEventSummary;
}

/**
 * Booking detail projection paired with its live event summary for list & cancel views.
 */
export interface BookingWithEventSummary {
  id: string;
  tickets: number;
  seats: string[];
  totalInPaise: number;
  status: BookingStatus;
  bookedAt: Date;
  cancelledAt: Date | null;
  event: MyBookingEventSummary;
}

/**
 * Normalized input passed into BookingRepository.bookTickets.
 */
export interface CreateBookingRepositoryInput {
  userId: string;
  eventId: string;
  tickets: number;
  seats?: string[];
  bookedAt: Date;
}

/**
 * Query parameters passed to BookingOperationsRepository.findByUserId.
 */
export interface BookingListQuery {
  userId: string;
  limit: number;
}

/**
 * Result returned by BookingOperationsRepository.findByUserId.
 */
export interface BookingListResult {
  bookings: BookingWithEventSummary[];
  truncated: boolean;
}

/**
 * Input passed into BookingOperationsRepository.cancelBooking.
 */
export interface CancelBookingRepositoryInput {
  bookingId: string;
  userId: string;
  cancelledAt: Date;
}

/**
 * Persistence contract used by BookingsService (write-first transactional booking).
 */
export interface BookingRepository {
  bookTickets(input: CreateBookingRepositoryInput): Promise<BookingWithEvent>;
}

/**
 * Persistence contract for listing caller bookings and atomic transactional cancellation.
 */
export interface BookingOperationsRepository {
  findByUserId(query: BookingListQuery): Promise<BookingListResult>;
  cancelBooking(input: CancelBookingRepositoryInput): Promise<BookingWithEventSummary>;
}

/**
 * Query parameters passed to EventSeatsRepository.getEventSeats.
 */
export interface GetEventSeatsQuery {
  eventId: string;
  userId: string;
}

/**
 * Live seat occupancy snapshot partitioned relative to the authenticated caller.
 */
export interface EventSeatsResult {
  eventId: string;
  seatsAvailable: number;
  takenSeats: string[];
  mySeats: string[];
}

/**
 * Persistence contract for querying live seat occupancy for an event.
 */
export interface EventSeatsRepository {
  getEventSeats(query: GetEventSeatsQuery): Promise<EventSeatsResult>;
}
