import { logoutSession, restoreSession, type FetchLike } from '../src/auth/authClient';
import { clearStoredToken } from '../src/auth/tokenStorage';

const createJsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as unknown as Response;

describe('authClient API base URL alignment', () => {
  const originalApiBaseUrl = process.env['VITE_API_BASE_URL'];

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    if (originalApiBaseUrl === undefined) {
      delete process.env['VITE_API_BASE_URL'];
    } else {
      process.env['VITE_API_BASE_URL'] = originalApiBaseUrl;
    }
    clearStoredToken();
  });

  it('defaults restoreSession and logoutSession to /api/auth/* when VITE_API_BASE_URL is unset', async () => {
    delete process.env['VITE_API_BASE_URL'];
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createJsonResponse(200, {
        user: { id: '550e8400-e29b-41d4-a716-446655440000', role: 'USER' },
      }),
    );

    const restored = await restoreSession('token.value.1', fetchMock);
    expect(restored).toEqual({
      id: '550e8400-e29b-41d4-a716-446655440000',
      role: 'USER',
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/auth/me',
      expect.objectContaining({ method: 'GET' }),
    );

    await logoutSession('token.value.1', fetchMock);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('routes restoreSession and logoutSession through configured VITE_API_BASE_URL', async () => {
    process.env['VITE_API_BASE_URL'] = '/backend-api/';
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      createJsonResponse(200, {
        user: { id: '550e8400-e29b-41d4-a716-446655440001', role: 'ADMIN' },
      }),
    );

    const restored = await restoreSession('token.value.2', fetchMock);
    expect(restored).toEqual({
      id: '550e8400-e29b-41d4-a716-446655440001',
      role: 'ADMIN',
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/backend-api/auth/me',
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: 'Bearer token.value.2' },
      }),
    );

    await logoutSession('token.value.2', fetchMock);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/backend-api/auth/logout',
      expect.objectContaining({
        method: 'POST',
        headers: { Authorization: 'Bearer token.value.2' },
      }),
    );
  });
});
