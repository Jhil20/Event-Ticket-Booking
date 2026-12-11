export type UserRole = 'USER' | 'ADMIN';

/**
 * Internal persisted user record including the hashed password.
 */
export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  createdAt: Date;
}

/**
 * Publicly safe user projection omitting passwordHash.
 */
export interface PublicUser {
  id: string;
  email: string;
  role: UserRole;
  createdAt: Date;
}

/**
 * Minimal input accepted when creating a new user account.
 */
export interface CreateUserInput {
  email: string;
  passwordHash: string;
}

/**
 * Persistence contract for user lookup and creation.
 */
export interface UserRepository {
  findByEmail(email: string): Promise<UserRecord | null>;
  create(input: CreateUserInput): Promise<UserRecord>;
}
