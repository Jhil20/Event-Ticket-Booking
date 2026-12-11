import { z } from 'zod';
import { MAX_PASSWORD_UTF8_BYTES } from './passwordHasher';

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_EMAIL_LENGTH = 254;

const UPPERCASE_REGEX = /[A-Z]/;
const DIGIT_REGEX = /[0-9]/;
const SPECIAL_CHAR_REGEX = /[^A-Za-z0-9\s]/;

const normalizedEmailSchema = z
  .string({ error: 'Email must be a string' })
  .trim()
  .toLowerCase()
  .pipe(
    z
      .email({ error: 'Invalid email address' })
      .max(MAX_EMAIL_LENGTH, { error: `Email must be at most ${MAX_EMAIL_LENGTH} characters` }),
  );

const registerPasswordSchema = z
  .string({ error: 'Password must be a string' })
  .superRefine((password, ctx) => {
    if (password.length < MIN_PASSWORD_LENGTH) {
      ctx.addIssue({
        code: 'custom',
        message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
      });
    }

    if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_UTF8_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `Password must be at most ${MAX_PASSWORD_UTF8_BYTES} bytes`,
      });
    }

    if (!UPPERCASE_REGEX.test(password)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Password must include at least one uppercase letter',
      });
    }

    if (!DIGIT_REGEX.test(password)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Password must include at least one numeric digit',
      });
    }

    if (!SPECIAL_CHAR_REGEX.test(password)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Password must include at least one special character',
      });
    }
  });

/**
 * Strict validation schema for POST /api/auth/register.
 */
export const registerSchema = z.strictObject({
  email: normalizedEmailSchema,
  password: registerPasswordSchema,
});

export type RegisterBody = z.infer<typeof registerSchema>;

/**
 * Strict validation schema for POST /api/auth/login.
 */
export const loginSchema = z.strictObject({
  email: normalizedEmailSchema,
  password: z
    .string({ error: 'Password must be a string' })
    .min(1, { error: 'Password is required' }),
});

export type LoginBody = z.infer<typeof loginSchema>;
