import type { AuthenticatedUser } from '../auth/tokenService';

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}
