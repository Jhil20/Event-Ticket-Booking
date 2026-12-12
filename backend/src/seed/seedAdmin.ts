import type { PasswordHasher } from '../auth/passwordHasher';
import { ConflictError } from '../errors/AppError';
import type { PublicUser, SeedUserRepository, UserRecord } from '../repositories/userRepository';

/**
 * Raised when ADMIN_EMAIL already belongs to a non-admin USER account.
 */
export class AdminSeedConflictError extends Error {
  constructor(email: string) {
    super(`Cannot seed admin: a non-admin user already exists with email "${email}"`);
    this.name = new.target.name;
  }
}

export interface SeedAdminDependencies {
  userRepository: SeedUserRepository;
  passwordHasher: PasswordHasher;
  adminEmail: string;
  adminPassword: string;
}

export interface SeedAdminResult {
  status: 'created' | 'unchanged';
  user: PublicUser;
}

const toPublicUser = (user: UserRecord): PublicUser => ({
  id: user.id,
  email: user.email,
  role: user.role,
  createdAt: user.createdAt,
});

const resolveExistingUser = (existing: UserRecord, email: string): SeedAdminResult => {
  if (existing.role !== 'ADMIN') {
    throw new AdminSeedConflictError(email);
  }
  return {
    status: 'unchanged',
    user: toPublicUser(existing),
  };
};

/**
 * Idempotently creates the configured ADMIN user without overwriting existing credentials or promoting USER accounts.
 */
export const seedAdmin = async (deps: SeedAdminDependencies): Promise<SeedAdminResult> => {
  const email = deps.adminEmail.trim().toLowerCase();

  const existing = await deps.userRepository.findByEmail(email);
  if (existing) {
    return resolveExistingUser(existing, email);
  }

  const passwordHash = await deps.passwordHasher.hash(deps.adminPassword);
  try {
    const created = await deps.userRepository.createAdmin({
      email,
      passwordHash,
    });

    return {
      status: 'created',
      user: toPublicUser(created),
    };
  } catch (err: unknown) {
    if (err instanceof ConflictError) {
      const raced = await deps.userRepository.findByEmail(email);
      if (raced) {
        return resolveExistingUser(raced, email);
      }
    }
    throw err;
  }
};
