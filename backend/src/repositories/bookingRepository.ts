export type BookingStatus = 'CONFIRMED' | 'CANCELLED';

/**
 * Minimal event summary returned alongside a booking.
 */
export interface BookingEventSummary {
  name: string;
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
 * Normalized input passed into BookingRepository.bookTickets.
 */
export interface CreateBookingRepositoryInput {
  userId: string;
  eventId: string;
  tickets: number;
  bookedAt: Date;
}

/**
 * Persistence contract used by BookingsService (write-first transactional booking).
 */
export interface BookingRepository {
  bookTickets(input: CreateBookingRepositoryInput): Promise<BookingWithEvent>;
}
