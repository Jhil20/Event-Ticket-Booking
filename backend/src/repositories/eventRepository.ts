import type { EventQuery } from '../events/eventQueryBuilder';

export type EventCategory = 'concert' | 'conference' | 'sports' | 'theatre';

/**
 * Public event projection returned by listing and search queries (excludes internal audit timestamps).
 */
export interface EventListItem {
  id: string;
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: Date;
  priceInPaise: number;
  seatsAvailable: number;
}

/**
 * Repository result for upcoming event listing and search queries.
 */
export interface EventQueryResult {
  events: EventListItem[];
  truncated: boolean;
}

/**
 * Read-only query persistence contract used by EventQueryService.
 */
export interface EventQueryRepository {
  find(query: EventQuery): Promise<EventQueryResult>;
}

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
 * Persistence contract used by EventsService and EventQueryService.
 */
export interface EventRepository extends EventQueryRepository {
  create(input: CreateEventRepositoryInput): Promise<EventRecord>;
  findById(id: string): Promise<EventRecord | null>;
  update(id: string, input: UpdateEventRepositoryInput): Promise<EventRecord | null>;
  delete(id: string): Promise<boolean>;
  addSeats(id: string, seats: number, startsAfter: Date): Promise<EventRecord>;
}

/**
 * Atomic relative seat mutation contract kept separate from EventsService.
 */
export interface EventSeatMutationRepository {
  decrementSeats(id: string, quantity: number): Promise<EventRecord>;
}
