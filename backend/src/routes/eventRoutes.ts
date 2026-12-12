import { Router } from 'express';
import type { TokenRevocationStore } from '../auth/tokenRevocationStore';
import type { TokenVerifier } from '../auth/tokenService';
import type { EventsController } from '../controllers/eventsController';
import { createEventSchema, eventIdParamSchema, updateEventSchema } from '../events/eventSchemas';
import { authenticate, failClosedTokenVerifier } from '../middleware/authenticate';
import { requireRole } from '../middleware/requireRole';
import { validateBody, validateParams } from '../middleware/validate';

/**
 * Mounts admin-only event management routes under /api/events.
 */
export const createEventsRouter = (
  controller: EventsController,
  tokenVerifier: TokenVerifier = failClosedTokenVerifier,
  tokenRevocationStore?: TokenRevocationStore,
): Router => {
  const router = Router();
  const requireAuth = authenticate(tokenVerifier, tokenRevocationStore);
  const requireAdmin = requireRole('ADMIN');

  router.post('/', requireAuth, requireAdmin, validateBody(createEventSchema), controller.create);
  router.put(
    '/:id',
    requireAuth,
    requireAdmin,
    validateParams(eventIdParamSchema),
    validateBody(updateEventSchema),
    controller.update,
  );
  router.delete(
    '/:id',
    requireAuth,
    requireAdmin,
    validateParams(eventIdParamSchema),
    controller.delete,
  );

  return router;
};
