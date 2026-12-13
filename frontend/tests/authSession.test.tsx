import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App';
import {
  AUTH_TOKEN_STORAGE_KEY,
  clearStoredToken,
  getStoredToken,
  saveStoredToken,
} from '../src/auth/tokenStorage';

const createJsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as unknown as Response;

describe('Frontend revisit session continuity and logout (Group H)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('37. revisit with valid token in localStorage restores session via GET /api/auth/me without login', async () => {
    saveStoredToken('valid.persisted.token');

    const mockFetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit | undefined]>(
      async () =>
        createJsonResponse(200, {
          user: { id: '550e8400-e29b-41d4-a716-446655440000', role: 'USER' },
        }),
    );

    render(<App fetchFn={mockFetch} />);

    expect(await screen.findByRole('button', { name: /log out/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^admin$/i })).not.toBeInTheDocument();
    expect(getStoredToken()).toBe('valid.persisted.token');

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/auth/me',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer valid.persisted.token',
        }),
      }),
    );
  });

  it('38. revisit with invalid or logged-out token clears localStorage and stays signed out', async () => {
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'revoked.or.expired.token');

    const mockFetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit | undefined]>(
      async () =>
        createJsonResponse(401, {
          statusCode: 401,
          code: 'UNAUTHORIZED',
          message: 'Unauthorized',
        }),
    );

    render(<App fetchFn={mockFetch} />);

    expect(await screen.findByRole('link', { name: /^sign in$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /log out/i })).not.toBeInTheDocument();
    expect(getStoredToken()).toBeNull();
  });

  it('38b. revisit with no token in localStorage does not call /api/auth/me and shows signed-out state', () => {
    const mockFetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit | undefined]>();

    render(<App fetchFn={mockFetch} />);

    expect(screen.getByRole('link', { name: /^sign in$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /log out/i })).not.toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('39. clicking Log out sends POST /api/auth/logout, clears localStorage, and returns to signed-out state', async () => {
    saveStoredToken('active.admin.token');
    const user = userEvent.setup();

    const mockFetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit | undefined]>(
      async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === '/api/auth/me') {
          return createJsonResponse(200, {
            user: { id: '550e8400-e29b-41d4-a716-446655440001', role: 'ADMIN' },
          });
        }
        return createJsonResponse(200, { message: 'Logged out successfully' });
      },
    );

    render(<App fetchFn={mockFetch} />);

    const logoutButton = await screen.findByRole('button', { name: /log out/i });
    expect(screen.getByRole('link', { name: /^events$/i })).toHaveAttribute('href', '/admin');
    expect(screen.getByRole('link', { name: /^add event$/i })).toHaveAttribute(
      'href',
      '/admin/new',
    );
    expect(screen.queryByRole('link', { name: /get tickets/i })).not.toBeInTheDocument();

    await user.click(logoutButton);

    await waitFor(() => {
      expect(screen.getByRole('link', { name: /^sign in$/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /log out/i })).not.toBeInTheDocument();

    expect(getStoredToken()).toBeNull();
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer active.admin.token',
        }),
      }),
    );

    clearStoredToken();
    expect(getStoredToken()).toBeNull();
  });
});
