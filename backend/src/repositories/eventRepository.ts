export type EventCategory = 'concert' | 'conference' | 'sports' | 'theatre';

/**
 * Persisted event entity returned from the repository layer.
 */
export interface EventRecord {
  id: string;
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: Date;
  priceInPaise: number;
  seatsAvailable: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Normalized input required to persist a new event.
 */
export interface CreateEventRepositoryInput {
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: Date;
  priceInPaise: number;
  seatsAvailable: number;
}

/**
 * Normalized metadata fields allowed during event updates (seatsAvailable excluded by design).
 */
export interface UpdateEventRepositoryInput {
  code?: string;
  name?: string;
  venue?: string;
  category?: EventCategory;
  startsAt?: Date;
  priceInPaise?: number;
}

/**
 * Persistence contract used by EventsService; excludes direct seat mutation methods.
 */
export interface EventRepository {
  create(input: CreateEventRepositoryInput): Promise<EventRecord>;
  findById(id: string): Promise<EventRecord | null>;
  update(id: string, input: UpdateEventRepositoryInput): Promise<EventRecord | null>;
  delete(id: string): Promise<boolean>;
}

/**
 * Atomic relative seat mutation contract kept separate from EventsService.
 */
export interface EventSeatMutationRepository {
  decrementSeats(id: string, quantity: number): Promise<EventRecord>;
}
