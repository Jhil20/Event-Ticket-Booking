import { ValidationError } from '../errors/AppError';
import type {
  EventQueryRepository,
  EventQueryResult,
  PaginatedEventQueryRepository,
  PaginatedEventQueryResult,
} from '../repositories/eventRepository';
import type { Clock } from '../utils/clock';
import {
  buildEventQuery,
  buildPaginatedEventQuery,
  MAX_PAGINATION_LIMIT,
  MAX_PAGINATION_PAGE,
  normalizeAvailabilityStatus,
  normalizeEventCategory,
  type EventSearchInput,
  type PaginatedEventSearchInput,
} from './eventQueryBuilder';
import { MAX_UNIFIED_SEARCH_LENGTH } from './eventQuerySchemas';
import { MAX_EVENT_NAME_LENGTH, MAX_EVENT_VENUE_LENGTH, MAX_PRICE_IN_PAISE } from './eventSchemas';

export interface EventQueryServiceDependencies {
  eventRepository: EventQueryRepository;
  paginatedRepository?: PaginatedEventQueryRepository;
  clock: Clock;
}

const isPaginatedRepository = (
  repo: EventQueryRepository,
): repo is EventQueryRepository & PaginatedEventQueryRepository =>
  'findPaginated' in repo && typeof repo.findPaginated === 'function';

const validateTextFilter = (
  field: 'name' | 'venue' | 'q',
  value: string,
  maxLength: number,
): void => {
  const trimmed = value.trim();
  if (trimmed.length < 1) {
    throw new ValidationError(`${field}: ${field} must not be empty`);
  }
  if (trimmed.length > maxLength) {
    throw new ValidationError(`${field}: ${field} must be at most ${maxLength} characters`);
  }
};

const validateDateFilter = (field: 'from' | 'to', value: Date): void => {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new ValidationError(`${field}: ${field} must be a valid date`);
  }
};

const validatePriceFilter = (field: 'minPrice' | 'maxPrice', value: number): void => {
  if (!Number.isInteger(value) || value < 0 || value > MAX_PRICE_IN_PAISE) {
    throw new ValidationError(
      `${field}: ${field} must be a whole number between 0 and ${MAX_PRICE_IN_PAISE}`,
    );
  }
};

const validateSearchFilters = (filters: EventSearchInput): void => {
  if (filters.name !== undefined) {
    validateTextFilter('name', filters.name, MAX_EVENT_NAME_LENGTH);
  }
  if (filters.venue !== undefined) {
    validateTextFilter('venue', filters.venue, MAX_EVENT_VENUE_LENGTH);
  }
  if (filters.category !== undefined) {
    normalizeEventCategory(filters.category);
  }
  if (filters.from !== undefined) {
    validateDateFilter('from', filters.from);
  }
  if (filters.to !== undefined) {
    validateDateFilter('to', filters.to);
  }
  if (
    filters.from !== undefined &&
    filters.to !== undefined &&
    filters.from.getTime() > filters.to.getTime()
  ) {
    throw new ValidationError('from: from must not be after to');
  }
  if (filters.minPrice !== undefined) {
    validatePriceFilter('minPrice', filters.minPrice);
  }
  if (filters.maxPrice !== undefined) {
    validatePriceFilter('maxPrice', filters.maxPrice);
  }
  if (
    filters.minPrice !== undefined &&
    filters.maxPrice !== undefined &&
    filters.minPrice > filters.maxPrice
  ) {
    throw new ValidationError('minPrice: minPrice must not be greater than maxPrice');
  }
};

const validatePaginatedFilters = (filters: PaginatedEventSearchInput): void => {
  validateSearchFilters(filters);

  if (filters.page !== undefined) {
    if (
      !Number.isSafeInteger(filters.page) ||
      filters.page < 1 ||
      filters.page > MAX_PAGINATION_PAGE
    ) {
      throw new ValidationError(
        `page: page must be a whole number between 1 and ${MAX_PAGINATION_PAGE}`,
      );
    }
  }

  if (filters.limit !== undefined) {
    if (
      !Number.isSafeInteger(filters.limit) ||
      filters.limit < 1 ||
      filters.limit > MAX_PAGINATION_LIMIT
    ) {
      throw new ValidationError(
        `limit: limit must be a whole number between 1 and ${MAX_PAGINATION_LIMIT}`,
      );
    }
  }

  if (filters.q !== undefined) {
    validateTextFilter('q', filters.q, MAX_UNIFIED_SEARCH_LENGTH);
  }

  if (filters.status !== undefined) {
    normalizeAvailabilityStatus(filters.status);
  }
};

/**
 * Upcoming event query service depending strictly on EventQueryRepository and Clock.
 */
export class EventQueryService {
  private readonly eventRepository: EventQueryRepository;
  private readonly paginatedRepository?: PaginatedEventQueryRepository;
  private readonly clock: Clock;

  constructor(deps: EventQueryServiceDependencies) {
    this.eventRepository = deps.eventRepository;
    this.paginatedRepository =
      deps.paginatedRepository ??
      (isPaginatedRepository(deps.eventRepository) ? deps.eventRepository : undefined);
    this.clock = deps.clock;
  }

  /**
   * Validates search filters defensively, builds an EventQuery, and delegates unchanged to repository.
   */
  async findUpcoming(filters: EventSearchInput = {}): Promise<EventQueryResult> {
    validateSearchFilters(filters);
    const query = buildEventQuery(filters, this.clock);
    return this.eventRepository.find(query);
  }

  /**
   * Validates paginated search filters, builds a PaginatedEventQuery, and fetches one backend page.
   */
  async findUpcomingPaginated(
    filters: PaginatedEventSearchInput = {},
  ): Promise<PaginatedEventQueryResult> {
    validatePaginatedFilters(filters);
    const query = buildPaginatedEventQuery(filters, this.clock);
    if (!this.paginatedRepository) {
      throw new Error('Paginated event query repository is not configured');
    }
    return this.paginatedRepository.findPaginated(query);
  }
}
