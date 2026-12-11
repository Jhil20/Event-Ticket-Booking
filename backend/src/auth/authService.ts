import { ConflictError } from '../errors/AppError';
import type { PublicUser, UserRecord, UserRepository } from '../repositories/userRepository';
import type { PasswordHasher } from './passwordHasher';

export interface RegisterInput {
  email: string;
  password: string;
}

export interface AuthServiceDependencies {
  userRepository: UserRepository;
  passwordHasher: PasswordHasher;
}

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const toPublicUser = (user: UserRecord): PublicUser => ({
  id: user.id,
  email: user.email,
  role: user.role,
  createdAt: user.createdAt,
});

/**
 * Authentication domain service depending exclusively on repository and crypto interfaces.
 */
export class AuthService {
  private readonly userRepository: UserRepository;
  private readonly passwordHasher: PasswordHasher;

  constructor(deps: AuthServiceDependencies) {
    this.userRepository = deps.userRepository;
    this.passwordHasher = deps.passwordHasher;
  }

  /**
   * Registers a new user after normalizing email and verifying uniqueness.
   */
  async register(input: RegisterInput): Promise<PublicUser> {
    const email = normalizeEmail(input.email);

    const existingUser = await this.userRepository.findByEmail(email);
    if (existingUser) {
      throw new ConflictError('An account with this email already exists');
    }

    const passwordHash = await this.passwordHasher.hash(input.password);
    const createdUser = await this.userRepository.create({
      email,
      passwordHash,
    });

    return toPublicUser(createdUser);
  }
}
