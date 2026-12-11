import bcrypt from 'bcrypt';
import { MAX_PASSWORD_UTF8_BYTES, type PasswordHasher } from './passwordHasher';

export const DEFAULT_BCRYPT_SALT_ROUNDS = 10;

/**
 * Bcrypt-backed PasswordHasher enforcing bcrypt's 72 UTF-8 byte input limit.
 */
export class BcryptPasswordHasher implements PasswordHasher {
  constructor(private readonly saltRounds: number = DEFAULT_BCRYPT_SALT_ROUNDS) {
    if (!Number.isInteger(saltRounds) || saltRounds < 4 || saltRounds > 31) {
      throw new Error('Bcrypt saltRounds must be an integer between 4 and 31');
    }
  }

  async hash(plainText: string): Promise<string> {
    if (Buffer.byteLength(plainText, 'utf8') > MAX_PASSWORD_UTF8_BYTES) {
      throw new Error(`Password must not exceed ${MAX_PASSWORD_UTF8_BYTES} UTF-8 bytes`);
    }

    return bcrypt.hash(plainText, this.saltRounds);
  }

  async verify(plainText: string, hash: string): Promise<boolean> {
    if (Buffer.byteLength(plainText, 'utf8') > MAX_PASSWORD_UTF8_BYTES) {
      return false;
    }

    return bcrypt.compare(plainText, hash);
  }
}
