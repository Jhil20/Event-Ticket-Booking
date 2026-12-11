import { AuthService } from '../src/auth/authService';
import type { PasswordHasher } from '../src/auth/passwordHasher';
import { ConflictError } from '../src/errors/AppError';
import type {
  CreateUserInput,
  UserRecord,
  UserRepository,
} from '../src/repositories/userRepository';

describe('AuthService.register (unit tests with mocked interfaces)', () => {
  const createDependencies = () => {
    const findByEmail = jest.fn<Promise<UserRecord | null>, [string]>();
    const create = jest.fn<Promise<UserRecord>, [CreateUserInput]>();
    const hash = jest.fn<Promise<string>, [string]>();
    const verify = jest.fn<Promise<boolean>, [string, string]>();

    const userRepository: UserRepository = {
      findByEmail,
      create,
    };

    const passwordHasher: PasswordHasher = {
      hash,
      verify,
    };

    const authService = new AuthService({
      userRepository,
      passwordHasher,
    });

    return {
      authService,
      mocks: { findByEmail, create, hash, verify },
    };
  };

  it('normalizes email, hashes raw password without trimming, persists user, and omits passwordHash', async () => {
    const { authService, mocks } = createDependencies();
    const createdAt = new Date('2026-12-11T12:00:00.000Z');
    const createdRecord: UserRecord = {
      id: '550e8400-e29b-41d4-a716-446655440000',
      email: 'alice@example.com',
      passwordHash: '$2b$10$hashedpasswordvalue',
      role: 'USER',
      createdAt,
    };

    mocks.findByEmail.mockResolvedValue(null);
    mocks.hash.mockResolvedValue('$2b$10$hashedpasswordvalue');
    mocks.create.mockResolvedValue(createdRecord);

    const result = await authService.register({
      email: '  Alice@Example.COM  ',
      password: '  Passw0rd!  ',
    });

    expect(mocks.findByEmail).toHaveBeenCalledWith('alice@example.com');
    expect(mocks.hash).toHaveBeenCalledWith('  Passw0rd!  ');
    expect(mocks.create).toHaveBeenCalledWith({
      email: 'alice@example.com',
      passwordHash: '$2b$10$hashedpasswordvalue',
    });
    expect(result).toEqual({
      id: '550e8400-e29b-41d4-a716-446655440000',
      email: 'alice@example.com',
      role: 'USER',
      createdAt,
    });
    expect('passwordHash' in result).toBe(false);
  });

  it('throws ConflictError without hashing when email already exists', async () => {
    const { authService, mocks } = createDependencies();

    mocks.findByEmail.mockResolvedValue({
      id: '550e8400-e29b-41d4-a716-446655440000',
      email: 'alice@example.com',
      passwordHash: '$2b$10$existinghash',
      role: 'USER',
      createdAt: new Date('2026-12-11T12:00:00.000Z'),
    });

    await expect(
      authService.register({
        email: 'ALICE@example.com',
        password: 'Password123!',
      }),
    ).rejects.toThrow(ConflictError);

    expect(mocks.hash).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('propagates ConflictError when concurrent userRepository.create hits duplicate constraint', async () => {
    const { authService, mocks } = createDependencies();

    mocks.findByEmail.mockResolvedValue(null);
    mocks.hash.mockResolvedValue('$2b$10$hashedpasswordvalue');
    mocks.create.mockRejectedValue(new ConflictError('An account with this email already exists'));

    await expect(
      authService.register({
        email: 'RaceUser@Example.com',
        password: 'Password123!',
      }),
    ).rejects.toThrow(ConflictError);
  });
});
