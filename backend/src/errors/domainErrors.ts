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
