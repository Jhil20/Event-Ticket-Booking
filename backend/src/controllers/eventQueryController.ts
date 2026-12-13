import type { Request, Response } from 'express';
import { MAX_EVENT_QUERY_LIMIT } from '../events/eventQueryBuilder';
import {
  extractValidatedPaginatedInput,
  extractValidatedSearchInput,
} from '../events/eventQuerySchemas';
import type { EventQueryService } from '../events/eventQueryService';
import type {
  EventCategory,
  EventListItem,
  EventQueryResult,
} from '../repositories/eventRepository';

/**
 * Public serialized event representation returned by listing and search endpoints.
 */
export interface PublicSerializedEvent {
  id: string;
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: string;
  priceInPaise: number;
  seatsAvailable: number;
}

const serializePublicEvent = (event: EventListItem): PublicSerializedEvent => ({
  id: event.id,
  code: event.code,
  name: event.name,
  venue: event.venue,
  category: event.category,
  startsAt: event.startsAt.toISOString(),
  priceInPaise: event.priceInPaise,
  seatsAvailable: event.seatsAvailable,
});

const sendQueryResult = (res: Response, result: EventQueryResult): void => {
  res.status(200).json({
    events: result.events.map(serializePublicEvent),
    truncated: result.truncated,
    limit: MAX_EVENT_QUERY_LIMIT,
  });
};

/**
 * HTTP controller handling authenticated event listing and search queries.
 */
export class EventQueryController {
  constructor(private readonly eventQueryService: EventQueryService) {}

  /**
   * Handles GET /api/events.
   */
  list = async (_req: Request, res: Response): Promise<void> => {
    const result = await this.eventQueryService.findUpcoming({});
    sendQueryResult(res, result);
  };

  /**
   * Handles GET /api/events/search.
   */
  search = async (_req: Request, res: Response): Promise<void> => {
    const filters = extractValidatedSearchInput(res.locals.validatedQuery);
    const result = await this.eventQueryService.findUpcoming(filters);
    sendQueryResult(res, result);
  };

  /**
   * Handles GET /api/events/paginated.
   */
  listPaginated = async (_req: Request, res: Response): Promise<void> => {
    const filters = extractValidatedPaginatedInput(res.locals.validatedQuery);
    const result = await this.eventQueryService.findUpcomingPaginated(filters);
    res.status(200).json({
      events: result.events.map(serializePublicEvent),
      pagination: result.pagination,
      stats: result.stats,
    });
  };
}
