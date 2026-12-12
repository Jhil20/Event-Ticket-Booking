import type { Request, Response } from 'express';
import type { LoginBody, RegisterBody } from '../auth/authSchemas';
import type { AuthService } from '../auth/authService';
import { UnauthorizedError } from '../errors/AppError';
import { extractBearerToken, UNAUTHENTICATED_MESSAGE } from '../middleware/authenticate';
import type { PublicUser, UserRole } from '../repositories/userRepository';

export interface SerializedUser {
  id: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

const serializeUser = (user: PublicUser): SerializedUser => ({
  id: user.id,
  email: user.email,
  role: user.role,
  createdAt: user.createdAt.toISOString(),
});

/**
 * HTTP controller handling authentication requests.
 */
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /**
   * Handles POST /api/auth/register.
   */
  register = async (req: Request, res: Response): Promise<void> => {
    const input = req.body as RegisterBody;
    const user = await this.authService.register(input);

    res.status(201).json({
      user: serializeUser(user),
    });
  };

  /**
   * Handles POST /api/auth/login.
   */
  login = async (req: Request, res: Response): Promise<void> => {
    const input = req.body as LoginBody;
    const result = await this.authService.login(input);

    res.status(200).json({
      token: result.token,
      user: serializeUser(result.user),
    });
  };

  /**
   * Handles GET /api/auth/me.
   */
  me = (req: Request, res: Response): void => {
    if (!req.user) {
      throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
    }

    res.status(200).json({
      user: req.user,
    });
  };

  /**
   * Handles POST /api/auth/logout.
   */
  logout = async (req: Request, res: Response): Promise<void> => {
    const token = extractBearerToken(req.get('authorization'));
    await this.authService.logout(token);

    res.status(200).json({
      message: 'Logged out successfully',
    });
  };
}
