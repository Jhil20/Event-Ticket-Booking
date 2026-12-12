import { ConflictError, UnauthorizedError } from '../errors/AppError';
import type { PublicUser, UserRecord, UserRepository } from '../repositories/userRepository';
import type { PasswordHasher } from './passwordHasher';
import { hashAuthToken, type TokenRevocationStore } from './tokenRevocationStore';
import type { TokenService } from './tokenService';

export interface RegisterInput {
  email: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface LoginResult {
  token: string;
  user: PublicUser;
}

export interface AuthServiceDependencies {
  userRepository: UserRepository;
  passwordHasher: PasswordHasher;
  tokenService: TokenService;
  tokenRevocationStore?: TokenRevocationStore;
  reservedAdminEmail?: string;
}

// Precomputed dummy bcrypt hash used when an email is unknown to reduce timing differences.
const DUMMY_BCRYPT_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const toPublicUser = (user: UserRecord): PublicUser => ({
  id: user.id,
  email: user.email,
  role: user.role,
  createdAt: user.createdAt,
});

/**
 * Authentication domain service depending exclusively on repository, crypto, and token interfaces.
 */
export class AuthService {
  private readonly userRepository: UserRepository;
  private readonly passwordHasher: PasswordHasher;
  private readonly tokenService: TokenService;
  private readonly tokenRevocationStore?: TokenRevocationStore;
  private readonly reservedAdminEmail?: string;

  constructor(deps: AuthServiceDependencies) {
    this.userRepository = deps.userRepository;
    this.passwordHasher = deps.passwordHasher;
    this.tokenService = deps.tokenService;
    this.tokenRevocationStore = deps.tokenRevocationStore;
    this.reservedAdminEmail = deps.reservedAdminEmail
      ? normalizeEmail(deps.reservedAdminEmail)
      : undefined;
  }

  /**
   * Registers a new user after normalizing email and verifying uniqueness.
   */
  async register(input: RegisterInput): Promise<PublicUser> {
    const email = normalizeEmail(input.email);

    if (this.reservedAdminEmail && email === this.reservedAdminEmail) {
      throw new ConflictError('An account with this email already exists');
    }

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

  /**
   * Verifies user credentials and issues a signed authentication token.
   */
  async login(input: LoginInput): Promise<LoginResult> {
    const email = normalizeEmail(input.email);
    const user = await this.userRepository.findByEmail(email);

    if (!user) {
      await this.passwordHasher.verify(input.password, DUMMY_BCRYPT_HASH);
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const passwordMatches = await this.passwordHasher.verify(input.password, user.passwordHash);
    if (!passwordMatches) {
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const token = this.tokenService.sign({
      sub: user.id,
      role: user.role,
    });

    return {
      token,
      user: toPublicUser(user),
    };
  }

  /**
   * Revokes a verified authentication token so subsequent requests reject it until expiry.
   */
  async logout(token: string): Promise<void> {
    if (!this.tokenRevocationStore) {
      throw new Error('Token revocation store is not configured');
    }

    const verified = this.tokenService.verify(token);
    await this.tokenRevocationStore.revoke(hashAuthToken(token), new Date(verified.exp * 1000));
  }
}
