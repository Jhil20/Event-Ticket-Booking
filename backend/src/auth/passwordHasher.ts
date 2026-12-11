export const MAX_PASSWORD_UTF8_BYTES = 72;

/**
 * Contract for one-way password hashing and verification.
 */
export interface PasswordHasher {
  hash(plainText: string): Promise<string>;
  verify(plainText: string, hash: string): Promise<boolean>;
}
