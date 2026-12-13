import { http, HttpResponse } from 'msw';
import { createTestJwt } from './jwtHelper';

const DEFAULT_USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const DEFAULT_ADMIN_ID = '550e8400-e29b-41d4-a716-446655440001';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decodeTestPayload = (
  token: string,
): { sub?: unknown; role?: unknown; exp?: unknown } | null => {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }
  try {
    const decoded = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const handlers = [
  http.post('/api/auth/register', async ({ request }) => {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return HttpResponse.json(
        { statusCode: 400, code: 'INVALID_JSON', message: 'Invalid JSON payload' },
        { status: 400 },
      );
    }

    if (!isRecord(rawBody)) {
      return HttpResponse.json(
        {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Request body must be a JSON object',
        },
        { status: 400 },
      );
    }

    const keys = Object.keys(rawBody);
    const extraKey = keys.find((key) => key !== 'email' && key !== 'password');
    if (extraKey) {
      return HttpResponse.json(
        { statusCode: 400, code: 'VALIDATION_ERROR', message: `Unrecognized key: "${extraKey}"` },
        { status: 400 },
      );
    }

    const email = typeof rawBody['email'] === 'string' ? rawBody['email'].trim().toLowerCase() : '';
    const password = typeof rawBody['password'] === 'string' ? rawBody['password'] : '';

    if (!email || !password) {
      return HttpResponse.json(
        { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Invalid registration input' },
        { status: 400 },
      );
    }

    if (email === 'existing@example.com') {
      return HttpResponse.json(
        {
          statusCode: 409,
          code: 'CONFLICT',
          message: 'An account with this email already exists',
        },
        { status: 409 },
      );
    }

    return HttpResponse.json(
      {
        user: {
          id: DEFAULT_USER_ID,
          email,
          role: 'USER',
          createdAt: '2026-12-12T10:00:00.000Z',
        },
      },
      { status: 201 },
    );
  }),

  http.post('/api/auth/login', async ({ request }) => {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return HttpResponse.json(
        { statusCode: 400, code: 'INVALID_JSON', message: 'Invalid JSON payload' },
        { status: 400 },
      );
    }

    if (!isRecord(rawBody)) {
      return HttpResponse.json(
        {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Request body must be a JSON object',
        },
        { status: 400 },
      );
    }

    const email = typeof rawBody['email'] === 'string' ? rawBody['email'].trim().toLowerCase() : '';
    const password = typeof rawBody['password'] === 'string' ? rawBody['password'] : '';

    if (email === 'admin@example.com' && password === 'AdminPass123!') {
      const token = createTestJwt({ sub: DEFAULT_ADMIN_ID, role: 'ADMIN' });
      return HttpResponse.json(
        {
          token,
          user: {
            id: DEFAULT_ADMIN_ID,
            email,
            role: 'ADMIN',
            createdAt: '2026-12-12T10:00:00.000Z',
          },
        },
        { status: 200 },
      );
    }

    if (email === 'user@example.com' && password === 'StrongPass123!') {
      const token = createTestJwt({ sub: DEFAULT_USER_ID, role: 'USER' });
      return HttpResponse.json(
        {
          token,
          user: {
            id: DEFAULT_USER_ID,
            email,
            role: 'USER',
            createdAt: '2026-12-12T10:00:00.000Z',
          },
        },
        { status: 200 },
      );
    }

    return HttpResponse.json(
      {
        statusCode: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      },
      { status: 401 },
    );
  }),

  http.get('/api/auth/me', ({ request }) => {
    const authHeader = request.headers.get('authorization');
    if (!authHeader || !authHeader.toLowerCase().startsWith('bearer ')) {
      return HttpResponse.json(
        { statusCode: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' },
        { status: 401 },
      );
    }

    const token = authHeader.slice(7).trim();
    const payload = decodeTestPayload(token);
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      !payload ||
      typeof payload.sub !== 'string' ||
      (payload.role !== 'USER' && payload.role !== 'ADMIN') ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec
    ) {
      return HttpResponse.json(
        { statusCode: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' },
        { status: 401 },
      );
    }

    return HttpResponse.json(
      {
        user: {
          id: payload.sub,
          role: payload.role,
        },
      },
      { status: 200 },
    );
  }),

  http.post('/api/auth/logout', ({ request }) => {
    const authHeader = request.headers.get('authorization');
    if (!authHeader || !authHeader.toLowerCase().startsWith('bearer ')) {
      return HttpResponse.json(
        { statusCode: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' },
        { status: 401 },
      );
    }

    return HttpResponse.json({ message: 'Logged out successfully' }, { status: 200 });
  }),

  http.get('/api/events', () =>
    HttpResponse.json({ events: [], truncated: false, limit: 500 }, { status: 200 }),
  ),

  http.get('/api/events/search', () =>
    HttpResponse.json({ events: [], truncated: false, limit: 500 }, { status: 200 }),
  ),

  http.get('/api/events/paginated', () =>
    HttpResponse.json(
      {
        events: [],
        pagination: {
          page: 1,
          limit: 6,
          totalItems: 0,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
        stats: {
          totalEvents: 0,
          onSaleCount: 0,
          soldOutCount: 0,
          totalSeatsAvailable: 0,
        },
      },
      { status: 200 },
    ),
  ),

  http.get('/api/bookings/me', () =>
    HttpResponse.json({ bookings: [], truncated: false, limit: 500 }, { status: 200 }),
  ),
];
