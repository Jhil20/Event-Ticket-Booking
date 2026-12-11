import { Router } from 'express';
import { loginSchema, registerSchema } from '../auth/authSchemas';
import type { AuthController } from '../controllers/authController';
import { validateBody } from '../middleware/validate';

/**
 * Mounts authentication routes under /api/auth.
 */
export const createAuthRouter = (controller: AuthController): Router => {
  const router = Router();

  router.post('/register', validateBody(registerSchema), controller.register);
  router.post('/login', validateBody(loginSchema), controller.login);

  return router;
};
