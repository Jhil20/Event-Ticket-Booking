import type { Request, Response } from 'express';
import type { AddSeatsBody, CreateEventBody, UpdateEventBody } from '../events/eventSchemas';
import type { EventsService } from '../events/eventsService';
import type { EventCategory, EventRecord } from '../repositories/eventRepository';

export interface SerializedEvent {
  id: string;
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  startsAt: string;
  priceInPaise: number;
  seatsAvailable: number;
  createdAt: string;
  updatedAt: string;
}

const serializeEvent = (event: EventRecord): SerializedEvent => ({
  id: event.id,
  code: event.code,
  name: event.name,
  venue: event.venue,
  category: event.category,
  startsAt: event.startsAt.toISOString(),
  priceInPaise: event.priceInPaise,
  seatsAvailable: event.seatsAvailable,
  createdAt: event.createdAt.toISOString(),
  updatedAt: event.updatedAt.toISOString(),
});

const getParamId = (req: Request): string => {
  const rawId = req.params['id'];
  return typeof rawId === 'string' ? rawId : '';
};

/**
 * HTTP controller handling admin event management endpoints.
 */
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  /**
   * Handles POST /api/events.
   */
  create = async (req: Request, res: Response): Promise<void> => {
    const input = req.body as CreateEventBody;
    const created = await this.eventsService.create(input);

    res.status(201).json({
      event: serializeEvent(created),
    });
  };

  /**
   * Handles PUT /api/events/:id.
   */
  update = async (req: Request, res: Response): Promise<void> => {
    const input = req.body as UpdateEventBody;
    const updated = await this.eventsService.update(getParamId(req), input);

    res.status(200).json({
      event: serializeEvent(updated),
    });
  };

  /**
   * Handles DELETE /api/events/:id.
   */
  delete = async (req: Request, res: Response): Promise<void> => {
    await this.eventsService.delete(getParamId(req));

    res.status(204).send();
  };

  /**
   * Handles POST /api/events/:id/add-seats.
   */
  addSeats = async (req: Request, res: Response): Promise<void> => {
    const { seats } = req.body as AddSeatsBody;
    const updated = await this.eventsService.addSeats(getParamId(req), seats);

    res.status(200).json({
      event: serializeEvent(updated),
    });
  };
}
