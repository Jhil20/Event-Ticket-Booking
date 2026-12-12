import { Router } from 'express';
import type { TokenRevocationStore } from '../auth/tokenRevocationStore';
import type { TokenVerifier } from '../auth/tokenService';
import {
  bookingIdParamSchema,
  cancelBookingBodySchema,
  emptyBookingQuerySchema,
} from '../bookings/bookingSchemas';
import type { BookingsController } from '../controllers/bookingsController';
import { authenticate, failClosedTokenVerifier } from '../middleware/authenticate';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';

/**
 * Mounts authenticated user booking routes under /api/bookings.
 */
export const createBookingsRouter = (
  controller: BookingsController,
  tokenVerifier: TokenVerifier = failClosedTokenVerifier,
  tokenRevocationStore?: TokenRevocationStore,
): Router => {
  const router = Router();
  const requireAuth = authenticate(tokenVerifier, tokenRevocationStore);

  // Static route registered before any parameterized /:id route so /me is never captured as :id
  router.get('/me', requireAuth, validateQuery(emptyBookingQuerySchema), controller.listMyBookings);

  router.post(
    '/:id/cancel',
    requireAuth,
    validateParams(bookingIdParamSchema),
    validateQuery(emptyBookingQuerySchema),
    validateBody(cancelBookingBodySchema),
    controller.cancel,
  );

  return router;
};
