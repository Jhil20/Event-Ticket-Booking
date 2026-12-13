import { Router } from 'express';
import type { TokenRevocationStore } from '../auth/tokenRevocationStore';
import type { TokenVerifier } from '../auth/tokenService';
import type { BookingsController } from '../controllers/bookingsController';
import type { EventQueryController } from '../controllers/eventQueryController';
import type { EventsController } from '../controllers/eventsController';
import { bookTicketsSchema } from '../bookings/bookingSchemas';
import {
  eventSearchQuerySchema,
  listEventsQuerySchema,
  paginatedEventsQuerySchema,
} from '../events/eventQuerySchemas';
import {
  addSeatsSchema,
  createEventSchema,
  eventIdParamSchema,
  updateEventSchema,
} from '../events/eventSchemas';
import { authenticate, failClosedTokenVerifier } from '../middleware/authenticate';
import { requireRole } from '../middleware/requireRole';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';

export interface EventsRouterControllers {
  eventsController?: EventsController;
  eventQueryController?: EventQueryController;
  bookingsController?: BookingsController;
}

/**
 * Mounts event query and admin event management routes under /api/events.
 */
export const createEventsRouter = (
  controllers: EventsRouterControllers,
  tokenVerifier: TokenVerifier = failClosedTokenVerifier,
  tokenRevocationStore?: TokenRevocationStore,
): Router => {
  const router = Router();
  const requireAuth = authenticate(tokenVerifier, tokenRevocationStore);
  const requireAdmin = requireRole('ADMIN');

  if (controllers.eventQueryController) {
    router.get(
      '/',
      requireAuth,
      validateQuery(listEventsQuerySchema),
      controllers.eventQueryController.list,
    );
    router.get(
      '/search',
      requireAuth,
      validateQuery(eventSearchQuerySchema),
      controllers.eventQueryController.search,
    );
    router.get(
      '/paginated',
      requireAuth,
      validateQuery(paginatedEventsQuerySchema),
      controllers.eventQueryController.listPaginated,
    );
  }

  if (controllers.eventsController) {
    router.post(
      '/',
      requireAuth,
      requireAdmin,
      validateBody(createEventSchema),
      controllers.eventsController.create,
    );
    router.put(
      '/:id',
      requireAuth,
      requireAdmin,
      validateParams(eventIdParamSchema),
      validateBody(updateEventSchema),
      controllers.eventsController.update,
    );
    router.post(
      '/:id/add-seats',
      requireAuth,
      requireAdmin,
      validateParams(eventIdParamSchema),
      validateBody(addSeatsSchema),
      controllers.eventsController.addSeats,
    );
    router.delete(
      '/:id',
      requireAuth,
      requireAdmin,
      validateParams(eventIdParamSchema),
      controllers.eventsController.delete,
    );
  }

  if (controllers.bookingsController) {
    router.get(
      '/:id/seats',
      requireAuth,
      validateParams(eventIdParamSchema),
      controllers.bookingsController.getEventSeats,
    );
    router.post(
      '/:id/book',
      requireAuth,
      validateParams(eventIdParamSchema),
      validateBody(bookTicketsSchema),
      controllers.bookingsController.book,
    );
  }

  return router;
};
