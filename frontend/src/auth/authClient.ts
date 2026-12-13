import { buildApiUrl } from '../config/env';
import { clearStoredToken } from './tokenStorage';

export type UserRole = 'USER' | 'ADMIN';

export interface AuthenticatedUser {
  id: string;
  role: UserRole;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const parseMeUser = (payload: unknown): AuthenticatedUser | null => {
  if (!isRecord(payload) || !isRecord(payload['user'])) {
    return null;
  }

  const user = payload['user'];
  const id = user['id'];
  const role = user['role'];

  if (typeof id !== 'string' || id.length === 0 || (role !== 'USER' && role !== 'ADMIN')) {
    return null;
  }

  return { id, role };
};

/**
 * Validates a persisted token with GET /api/auth/me on site revisit, clearing stale tokens on failure.
 */
export const restoreSession = async (
  token: string,
  fetchFn: FetchLike = globalThis.fetch,
): Promise<AuthenticatedUser | null> => {
  try {
    const response = await fetchFn(buildApiUrl('/auth/me'), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!response.ok) {
      clearStoredToken();
      return null;
    }

    const body: unknown = await response.json();
    const user = parseMeUser(body);
    if (!user) {
      clearStoredToken();
      return null;
    }

    return user;
  } catch {
    clearStoredToken();
    return null;
  }
};

/**
 * Revokes the current token on the backend and clears local persistence.
 */
export const logoutSession = async (
  token: string,
  fetchFn: FetchLike = globalThis.fetch,
): Promise<void> => {
  try {
    await fetchFn(buildApiUrl('/auth/logout'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } finally {
    clearStoredToken();
  }
};
