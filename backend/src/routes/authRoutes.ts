import { Router } from 'express';
import { loginSchema, registerSchema } from '../auth/authSchemas';
import type { TokenRevocationStore } from '../auth/tokenRevocationStore';
import type { TokenVerifier } from '../auth/tokenService';
import type { AuthController } from '../controllers/authController';
import { authenticate, failClosedTokenVerifier } from '../middleware/authenticate';
import { validateBody } from '../middleware/validate';

/**
 * Mounts authentication routes under /api/auth.
 */
export const createAuthRouter = (
  controller: AuthController,
  tokenVerifier: TokenVerifier = failClosedTokenVerifier,
  tokenRevocationStore?: TokenRevocationStore,
): Router => {
  const router = Router();
  const requireAuth = authenticate(tokenVerifier, tokenRevocationStore);

  router.post('/register', validateBody(registerSchema), controller.register);
  router.post('/login', validateBody(loginSchema), controller.login);
  router.get('/me', requireAuth, controller.me);
  router.post('/logout', requireAuth, controller.logout);

  return router;
};
