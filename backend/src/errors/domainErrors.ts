/**
 * Pure domain error thrown when an operation violates unique event code persistence.
 */
export class DuplicateEventCodeError extends Error {
  public readonly eventCode?: string;

  constructor(eventCode?: string, message = 'An event with this code already exists') {
    super(message);
    this.name = new.target.name;
    this.eventCode = eventCode;
  }
}

/**
 * Pure domain error thrown when a target event cannot be found in persistence.
 */
export class EventNotFoundError extends Error {
  public readonly eventId?: string;

  constructor(eventId?: string, message = 'Event not found') {
    super(message);
    this.name = new.target.name;
    this.eventId = eventId;
  }
}

/**
 * Pure domain error thrown when mutating seats on an event that has already started or finished.
 */
export class EventAlreadyStartedError extends Error {
  public readonly eventId?: string;

  constructor(eventId?: string, message = 'Cannot add seats to an event that has already started') {
    super(message);
    this.name = new.target.name;
    this.eventId = eventId;
  }
}

/**
 * Pure domain error thrown when adding seats would exceed the event's maximum seat capacity.
 */
export class SeatLimitExceededError extends Error {
  public readonly eventId?: string;

  constructor(eventId?: string, message = 'Adding seats would exceed the maximum seat capacity') {
    super(message);
    this.name = new.target.name;
    this.eventId = eventId;
  }
}

/**
 * Pure domain error thrown when attempting to book an event that has already started.
 */
export class EventStartedError extends Error {
  public readonly eventId?: string;

  constructor(
    eventId?: string,
    message = 'Cannot book tickets for an event that has already started',
  ) {
    super(message);
    this.name = new.target.name;
    this.eventId = eventId;
  }
}

/**
 * Pure domain error thrown when an event has seats left, but fewer than requested.
 */
export class InsufficientSeatsError extends Error {
  public readonly eventId?: string;

  constructor(eventId?: string, message = 'Not enough seats available for this booking') {
    super(message);
    this.name = new.target.name;
    this.eventId = eventId;
  }
}

/**
 * Pure domain error thrown when an event has zero seats available.
 */
export class SoldOutError extends Error {
  public readonly eventId?: string;

  constructor(eventId?: string, message = 'Event is sold out') {
    super(message);
    this.name = new.target.name;
    this.eventId = eventId;
  }
}

/**
 * Pure domain error thrown when deleting an event that still has associated bookings.
 */
export class EventHasBookingsError extends Error {
  public readonly eventId?: string;

  constructor(eventId?: string, message = 'Cannot delete an event with existing bookings') {
    super(message);
    this.name = new.target.name;
    this.eventId = eventId;
  }
}

/**
 * Pure domain error thrown when booking persistence rejects a missing user foreign key.
 */
export class BookingUserNotFoundError extends Error {
  public readonly userId?: string;

  constructor(userId?: string, message = 'Unauthorized') {
    super(message);
    this.name = new.target.name;
    this.userId = userId;
  }
}

/**
 * Pure domain error thrown when a booking does not exist or is not owned by the caller.
 */
export class BookingNotFoundError extends Error {
  public readonly bookingId?: string;

  constructor(bookingId?: string, message = 'Booking not found') {
    super(message);
    this.name = new.target.name;
    this.bookingId = bookingId;
  }
}

/**
 * Pure domain error thrown when attempting to cancel an already cancelled booking.
 */
export class AlreadyCancelledError extends Error {
  public readonly bookingId?: string;

  constructor(bookingId?: string, message = 'Booking is already cancelled') {
    super(message);
    this.name = new.target.name;
    this.bookingId = bookingId;
  }
}

/**
 * Pure domain error thrown when one or more requested seats are already reserved for an event.
 */
export class SeatAlreadyTakenError extends Error {
  public readonly eventId?: string;

  constructor(eventId?: string, message = 'One or more selected seats are already taken') {
    super(message);
    this.name = new.target.name;
    this.eventId = eventId;
  }
}
