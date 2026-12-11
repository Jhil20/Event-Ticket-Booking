import { BcryptPasswordHasher } from '../src/auth/bcryptPasswordHasher';
import type { PasswordHasher } from '../src/auth/passwordHasher';

const BCRYPT_HASH_PATTERN = /^\$2[aby]\$\d{2}\$.{53}$/;
const BCRYPT_DEFAULT_COST_PATTERN = /^\$2[aby]\$10\$.{53}$/;

describe('BcryptPasswordHasher', () => {
  it('hashes passwords with bcrypt default rounds and verifies matching vs wrong passwords', async () => {
    const hasher: PasswordHasher = new BcryptPasswordHasher();
    const plain = 'Password123!';

    const hash = await hasher.hash(plain);

    expect(hash).not.toBe(plain);
    expect(hash).toMatch(BCRYPT_DEFAULT_COST_PATTERN);
    await expect(hasher.verify(plain, hash)).resolves.toBe(true);
    await expect(hasher.verify('WrongPassword123!', hash)).resolves.toBe(false);
  });

  it('produces distinct salted hashes for the same plaintext', async () => {
    const hasher = new BcryptPasswordHasher(4);
    const plain = 'Password123!';

    const hash1 = await hasher.hash(plain);
    const hash2 = await hasher.hash(plain);

    expect(hash1).toMatch(BCRYPT_HASH_PATTERN);
    expect(hash2).toMatch(BCRYPT_HASH_PATTERN);
    expect(hash1).not.toBe(hash2);
    await expect(hasher.verify(plain, hash1)).resolves.toBe(true);
    await expect(hasher.verify(plain, hash2)).resolves.toBe(true);
  });

  it('allows exactly 72 UTF-8 bytes and rejects passwords over 72 UTF-8 bytes in hash()', async () => {
    const hasher = new BcryptPasswordHasher(4);
    const exact72Bytes = `Ab1!${'é'.repeat(34)}`; // 4 + 68 = 72 bytes
    const over72Ascii = `Ab1!${'a'.repeat(69)}`; // 73 bytes
    const over72Utf8 = `Ab1!${'é'.repeat(35)}`; // 4 + 70 = 74 bytes

    expect(Buffer.byteLength(exact72Bytes, 'utf8')).toBe(72);
    expect(Buffer.byteLength(over72Ascii, 'utf8')).toBe(73);
    expect(Buffer.byteLength(over72Utf8, 'utf8')).toBe(74);

    const hash = await hasher.hash(exact72Bytes);
    await expect(hasher.verify(exact72Bytes, hash)).resolves.toBe(true);
    await expect(hasher.hash(over72Ascii)).rejects.toThrow(/72/);
    await expect(hasher.hash(over72Utf8)).rejects.toThrow(/72/);
  });

  it('returns false in verify() when candidate exceeds 72 UTF-8 bytes sharing the same 72-byte prefix', async () => {
    const hasher = new BcryptPasswordHasher(4);
    const exact72Ascii = `Ab1!${'a'.repeat(68)}`; // 72 bytes
    const candidate73Ascii = `${exact72Ascii}x`; // 73 bytes sharing identical 72-byte prefix

    const hash = await hasher.hash(exact72Ascii);

    await expect(hasher.verify(exact72Ascii, hash)).resolves.toBe(true);
    await expect(hasher.verify(candidate73Ascii, hash)).resolves.toBe(false);
  });
});
