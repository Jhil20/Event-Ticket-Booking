import { createApiClient } from '../src/api/apiClient';
import { ApiError, NetworkError } from '../src/api/errors';
import type { FetchLike } from '../src/auth/authClient';
import { getApiBaseUrl } from '../src/config/env';

const createMockResponse = (
  status: number,
  body: unknown,
  contentType = 'application/json',
): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': contentType }),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body,
  }) as unknown as Response;

describe('Group A — API client unit tests', () => {
  const originalApiBaseUrl = process.env['VITE_API_BASE_URL'];

  afterEach(() => {
    if (originalApiBaseUrl === undefined) {
      delete process.env['VITE_API_BASE_URL'];
    } else {
      process.env['VITE_API_BASE_URL'] = originalApiBaseUrl;
    }
    jest.restoreAllMocks();
  });

  it('1. adds Authorization: Bearer <token> when a token exists', async () => {
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(200, { ok: true }),
    );
    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => 'jwt.token.value',
      fetchFn: fetchMock,
    });

    await client.request<{ ok: boolean }>('/auth/me', { method: 'GET' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestInit = fetchMock.mock.calls[0]?.[1];
    const headers = new Headers(requestInit?.headers);
    expect(headers.get('Authorization')).toBe('Bearer jwt.token.value');
  });

  it('2. sends no Authorization header when no token exists', async () => {
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(200, { ok: true }),
    );
    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => null,
      fetchFn: fetchMock,
    });

    await client.request<{ ok: boolean }>('/events', { method: 'GET' });

    const requestInit = fetchMock.mock.calls[0]?.[1];
    const headers = new Headers(requestInit?.headers);
    expect(headers.has('Authorization')).toBe(false);
  });

  it('3. returns parsed JSON body on a successful response', async () => {
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(200, { user: { id: 'u1', role: 'USER' } }),
    );
    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => null,
      fetchFn: fetchMock,
    });

    const result = await client.request<{ user: { id: string; role: string } }>('/auth/me', {
      method: 'GET',
    });

    expect(result).toEqual({ user: { id: 'u1', role: 'USER' } });
  });

  it('4. turns a backend error response into a typed ApiError with statusCode, code, and message', async () => {
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(409, {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'An account with this email already exists',
      }),
    );
    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => null,
      fetchFn: fetchMock,
    });

    await expect(
      client.request('/auth/register', {
        method: 'POST',
        body: { email: 'a@b.com', password: 'x' },
      }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      statusCode: 409,
      code: 'CONFLICT',
      message: 'An account with this email already exists',
      isServerError: false,
    });
  });

  it('5. turns a network failure into a NetworkError distinct from ApiError', async () => {
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () => {
      throw new TypeError('Failed to fetch');
    });
    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => null,
      fetchFn: fetchMock,
    });

    try {
      await client.request('/auth/login', {
        method: 'POST',
        body: { email: 'a@b.com', password: 'x' },
      });
      throw new Error('Expected request to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(NetworkError);
      expect(error).not.toBeInstanceOf(ApiError);
    }
  });

  it('6. handles a non-JSON response without crashing the app', async () => {
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(502, '<html>Bad Gateway</html>', 'text/html'),
    );
    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => null,
      fetchFn: fetchMock,
    });

    await expect(client.request('/auth/me', { method: 'GET' })).rejects.toBeInstanceOf(ApiError);
  });

  it('7. invokes the shared 401 session-expired handler once even when multiple requests fail concurrently', async () => {
    const onUnauthorized = jest.fn();
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(401, {
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      }),
    );
    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => 'expired.jwt.token',
      onUnauthorized,
      fetchFn: fetchMock,
    });

    const results = await Promise.allSettled([
      client.request('/auth/me', { method: 'GET' }),
      client.request('/events', { method: 'GET' }),
      client.request('/bookings/me', { method: 'GET' }),
    ]);

    expect(results.every((entry) => entry.status === 'rejected')).toBe(true);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('8. hides raw SQL/stack internals behind a generic message on 500 errors', async () => {
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(500, {
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message:
          'SELECT * FROM users WHERE password_hash = ... at Object.<anonymous> (/srv/app.ts:42)',
      }),
    );
    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => null,
      fetchFn: fetchMock,
    });

    try {
      await client.request('/auth/login', {
        method: 'POST',
        body: { email: 'a@b.com', password: 'x' },
      });
      throw new Error('Expected 500 error');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      const apiErr = error as ApiError;
      expect(apiErr.statusCode).toBe(500);
      expect(apiErr.userMessage).not.toMatch(/SELECT|password_hash|app\.ts/i);
      expect(apiErr.message).not.toMatch(/SELECT|password_hash|app\.ts/i);
    }
  });

  it('9. reads the base URL from the VITE_API_BASE_URL environment variable', async () => {
    process.env['VITE_API_BASE_URL'] = 'https://tickets.encore.test/api/';
    const resolvedBase = getApiBaseUrl();
    expect(resolvedBase).toBe('https://tickets.encore.test/api');

    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(200, { ok: true }),
    );
    const client = createApiClient({
      baseUrl: resolvedBase,
      getToken: () => null,
      fetchFn: fetchMock,
    });

    await client.request('/auth/me', { method: 'GET' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://tickets.encore.test/api/auth/me',
      expect.anything(),
    );
  });

  it('10. never logs tokens or passwords to console', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});

    const secretToken = 'secret.jwt.token.xyz';
    const secretPassword = 'SuperSecretPassword!99';
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createMockResponse(401, {
        statusCode: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      }),
    );

    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => secretToken,
      fetchFn: fetchMock,
    });

    await expect(
      client.request('/auth/login', {
        method: 'POST',
        body: { email: 'user@example.com', password: secretPassword },
        skipUnauthorizedHandler: true,
      }),
    ).rejects.toBeInstanceOf(ApiError);

    const allLogged = [
      ...logSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
      ...infoSpy.mock.calls,
    ]
      .flat()
      .map(String)
      .join(' ');

    expect(allLogged).not.toContain(secretToken);
    expect(allLogged).not.toContain(secretPassword);
  });
});
