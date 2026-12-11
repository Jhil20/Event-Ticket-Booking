import { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { loginSchema, registerSchema } from '../src/auth/authSchemas';
import { validateBody } from '../src/middleware/validate';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

const buildValidationTestApp = () => {
  const testRouter = Router();
  testRouter.post(
    '/register-schema',
    validateBody(registerSchema),
    (req: Request, res: Response) => {
      res.status(200).json({ body: req.body });
    },
  );
  testRouter.post('/login-schema', validateBody(loginSchema), (req: Request, res: Response) => {
    res.status(200).json({ body: req.body });
  });

  return createApp({
    db: { ping: async () => undefined },
    clock: { now: () => new Date('2026-12-11T10:00:00.000Z') },
    testRouter,
  });
};

describe('registerSchema validation and normalization', () => {
  it('trims and lower-cases email while preserving untrimmed password', () => {
    const result = registerSchema.safeParse({
      email: '  Alice.Example+1@Domain.COM  ',
      password: '  Passw0rd!  ',
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({
        email: 'alice.example+1@domain.com',
        password: '  Passw0rd!  ',
      });
    }
  });

  it('accepts valid 8-char and 72-byte passwords', () => {
    const min8 = registerSchema.safeParse({
      email: 'user@example.com',
      password: 'Abcd123!',
    });
    expect(min8.success).toBe(true);

    const max72Ascii = `Ab1!${'a'.repeat(68)}`;
    expect(Buffer.byteLength(max72Ascii, 'utf8')).toBe(72);
    expect(
      registerSchema.safeParse({
        email: 'user@example.com',
        password: max72Ascii,
      }).success,
    ).toBe(true);

    const max72Utf8 = `Ab1!${'é'.repeat(34)}`;
    expect(Buffer.byteLength(max72Utf8, 'utf8')).toBe(72);
    expect(
      registerSchema.safeParse({
        email: 'user@example.com',
        password: max72Utf8,
      }).success,
    ).toBe(true);
  });

  it('rejects invalid or missing emails with 400 VALIDATION_ERROR', async () => {
    const app = buildValidationTestApp();

    for (const badEmail of ['not-an-email', 'a@', '@example.com', '', '   ']) {
      const response = await request(app)
        .post('/api/_test/register-schema')
        .send({ email: badEmail, password: 'Password123!' });
      const body = response.body as ErrorBody;

      expect(response.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message.toLowerCase()).toContain('email');
    }
  });

  it('rejects passwords shorter than 8 characters or exceeding 72 UTF-8 bytes', async () => {
    const app = buildValidationTestApp();

    const shortRes = await request(app)
      .post('/api/_test/register-schema')
      .send({ email: 'user@example.com', password: 'Ab1!567' });
    const shortBody = shortRes.body as ErrorBody;
    expect(shortRes.status).toBe(400);
    expect(shortBody.code).toBe('VALIDATION_ERROR');
    expect(shortBody.message).toMatch(/8/);

    const over72Cases = [
      `Ab1!${'a'.repeat(69)}`, // 73 bytes
      `Ab1!${'é'.repeat(35)}`, // 74 UTF-8 bytes
      `Ab1!${'🔒'.repeat(18)}`, // 76 UTF-8 bytes
    ];

    for (const password of over72Cases) {
      const response = await request(app)
        .post('/api/_test/register-schema')
        .send({ email: 'user@example.com', password });
      const body = response.body as ErrorBody;

      expect(response.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).toMatch(/72/);
    }
  });

  it('returns specific descriptive messages for missing uppercase, digit, or special character', async () => {
    const app = buildValidationTestApp();

    const noUpper = await request(app)
      .post('/api/_test/register-schema')
      .send({ email: 'user@example.com', password: 'password123!' });
    expect(noUpper.status).toBe(400);
    expect((noUpper.body as ErrorBody).message).toMatch(/uppercase/i);

    const noDigit = await request(app)
      .post('/api/_test/register-schema')
      .send({ email: 'user@example.com', password: 'Password!@#' });
    expect(noDigit.status).toBe(400);
    expect((noDigit.body as ErrorBody).message).toMatch(/digit|number/i);

    const noSpecial = await request(app)
      .post('/api/_test/register-schema')
      .send({ email: 'user@example.com', password: 'Password123' });
    expect(noSpecial.status).toBe(400);
    expect((noSpecial.body as ErrorBody).message).toMatch(/special/i);

    const spaceOnlySymbol = await request(app)
      .post('/api/_test/register-schema')
      .send({ email: 'user@example.com', password: 'Password 123' });
    expect(spaceOnlySymbol.status).toBe(400);
    expect((spaceOnlySymbol.body as ErrorBody).message).toMatch(/special/i);

    const multipleViolations = await request(app)
      .post('/api/_test/register-schema')
      .send({ email: 'user@example.com', password: 'short' });
    const multiMsg = (multipleViolations.body as ErrorBody).message;
    expect(multipleViolations.status).toBe(400);
    expect(multiMsg).toMatch(/8/);
    expect(multiMsg).toMatch(/uppercase/i);
    expect(multiMsg).toMatch(/digit|number/i);
    expect(multiMsg).toMatch(/special/i);
  });

  it('strictly rejects role, confirmEmail, confirmPassword, and unknown fields with 400', async () => {
    const app = buildValidationTestApp();

    const payloads: Array<{ payload: Record<string, unknown>; expectedKey: string }> = [
      {
        payload: { email: 'user@example.com', password: 'Password123!', role: 'ADMIN' },
        expectedKey: 'role',
      },
      {
        payload: { email: 'user@example.com', password: 'Password123!', role: 'USER' },
        expectedKey: 'role',
      },
      {
        payload: {
          email: 'user@example.com',
          confirmEmail: 'user@example.com',
          password: 'Password123!',
        },
        expectedKey: 'confirmEmail',
      },
      {
        payload: {
          email: 'user@example.com',
          password: 'Password123!',
          confirmPassword: 'Password123!',
        },
        expectedKey: 'confirmPassword',
      },
      {
        payload: { email: 'user@example.com', password: 'Password123!', isAdmin: true },
        expectedKey: 'isAdmin',
      },
    ];

    for (const { payload, expectedKey } of payloads) {
      const response = await request(app).post('/api/_test/register-schema').send(payload);
      const body = response.body as ErrorBody;

      expect(response.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).toContain(expectedKey);
    }
  });
});

describe('loginSchema validation and normalization', () => {
  it('trims and lower-cases email, preserves untrimmed password, and allows short non-empty passwords', () => {
    const result = loginSchema.safeParse({
      email: '  ALICE@Example.COM  ',
      password: '  bad  ',
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({
        email: 'alice@example.com',
        password: '  bad  ',
      });
    }
  });

  it('rejects invalid email, missing/empty password, and extra fields with 400 VALIDATION_ERROR', async () => {
    const app = buildValidationTestApp();

    const invalidCases: Array<{ payload: Record<string, unknown>; expectedMatch: RegExp }> = [
      { payload: { email: 'bad-email', password: 'Password123!' }, expectedMatch: /email/i },
      { payload: { email: '   ', password: 'Password123!' }, expectedMatch: /email/i },
      { payload: { email: 'alice@example.com', password: '' }, expectedMatch: /password/i },
      { payload: { email: 'alice@example.com' }, expectedMatch: /password/i },
      {
        payload: { email: 'alice@example.com', password: 'Password123!', role: 'ADMIN' },
        expectedMatch: /role/,
      },
      {
        payload: { email: 'alice@example.com', password: 'Password123!', extraField: 123 },
        expectedMatch: /extraField/,
      },
    ];

    for (const { payload, expectedMatch } of invalidCases) {
      const response = await request(app).post('/api/_test/login-schema').send(payload);
      const body = response.body as ErrorBody;

      expect(response.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.message).toMatch(expectedMatch);
    }
  });
});
