import { ValidationError } from '../errors/AppError';
import type { EventQueryRepository, EventQueryResult } from '../repositories/eventRepository';
import type { Clock } from '../utils/clock';
import {
  buildEventQuery,
  normalizeEventCategory,
  type EventSearchInput,
} from './eventQueryBuilder';
import { MAX_EVENT_NAME_LENGTH, MAX_EVENT_VENUE_LENGTH, MAX_PRICE_IN_PAISE } from './eventSchemas';

export interface EventQueryServiceDependencies {
  eventRepository: EventQueryRepository;
  clock: Clock;
}

const validateTextFilter = (field: 'name' | 'venue', value: string, maxLength: number): void => {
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

/**
 * Upcoming event query service depending strictly on EventQueryRepository and Clock.
 */
export class EventQueryService {
  private readonly eventRepository: EventQueryRepository;
  private readonly clock: Clock;

  constructor(deps: EventQueryServiceDependencies) {
    this.eventRepository = deps.eventRepository;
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
}
