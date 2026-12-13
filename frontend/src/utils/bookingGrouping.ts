import type { MyBookingItem } from '../api/bookingsApi';

export interface GroupedBookings {
  upcoming: MyBookingItem[];
  past: MyBookingItem[];
  cancelled: MyBookingItem[];
}

/**
 * Splits a user's bookings into Upcoming (confirmed & future), Past (confirmed & started),
 * and Cancelled tabs matching the Encore tickets UI.
 */
export const groupBookings = (
  bookings: readonly MyBookingItem[],
  now: Date = new Date(),
): GroupedBookings => {
  const nowMs = now.getTime();
  const upcoming: MyBookingItem[] = [];
  const past: MyBookingItem[] = [];
  const cancelled: MyBookingItem[] = [];

  for (const booking of bookings) {
    if (booking.status === 'CANCELLED') {
      cancelled.push(booking);
      continue;
    }

    const startsAtMs = new Date(booking.event.startsAt).getTime();
    if (Number.isNaN(startsAtMs) || startsAtMs > nowMs) {
      upcoming.push(booking);
    } else {
      past.push(booking);
    }
  }

  return { upcoming, past, cancelled };
};
