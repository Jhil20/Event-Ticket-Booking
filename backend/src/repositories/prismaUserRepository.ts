import { Prisma, type PrismaClient, type User as PrismaUser } from '@prisma/client';
import { ConflictError } from '../errors/AppError';
import type {
  CreateUserInput,
  SeedUserRepository,
  UserRecord,
  UserRepository,
  UserRole,
} from './userRepository';

const toUserRecord = (user: PrismaUser): UserRecord => ({
  id: user.id,
  email: user.email,
  passwordHash: user.passwordHash,
  role: user.role,
  createdAt: user.createdAt,
});

const isUniqueConstraintError = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/**
 * PostgreSQL-backed UserRepository and SeedUserRepository implemented with PrismaClient.
 */
export class PrismaUserRepository implements UserRepository, SeedUserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findByEmail(email: string): Promise<UserRecord | null> {
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    return user ? toUserRecord(user) : null;
  }

  private async insertUser(input: CreateUserInput, role?: UserRole): Promise<UserRecord> {
    try {
      const created = await this.prisma.user.create({
        data: {
          email: input.email,
          passwordHash: input.passwordHash,
          ...(role !== undefined ? { role } : {}),
        },
      });

      return toUserRecord(created);
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        throw new ConflictError('An account with this email already exists');
      }
      throw err;
    }
  }

  async create(input: CreateUserInput): Promise<UserRecord> {
    return this.insertUser(input);
  }

  async createAdmin(input: CreateUserInput): Promise<UserRecord> {
    return this.insertUser(input, 'ADMIN');
  }
}
