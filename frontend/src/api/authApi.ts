import type { UserRole } from '../auth/authClient';
import type { ApiClient } from './apiClient';
import { ApiError } from './errors';

export interface AuthSessionUser {
  id: string;
  role: UserRole;
  email?: string;
  createdAt?: string;
}

export interface RegisterPayload {
  email: string;
  password: string;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface RegisterResponse {
  user: AuthSessionUser;
}

export interface LoginResponse {
  token: string;
  user: AuthSessionUser;
}

export interface MeResponse {
  user: {
    id: string;
    role: UserRole;
  };
}

export interface LogoutResponse {
  message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sanitizeUser = (raw: unknown): AuthSessionUser | null => {
  if (!isRecord(raw)) {
    return null;
  }

  const id = raw['id'];
  const role = raw['role'];
  if (typeof id !== 'string' || id.length === 0 || (role !== 'USER' && role !== 'ADMIN')) {
    return null;
  }

  const email =
    typeof raw['email'] === 'string' && raw['email'].length > 0 ? raw['email'] : undefined;
  const createdAt =
    typeof raw['createdAt'] === 'string' && raw['createdAt'].length > 0
      ? raw['createdAt']
      : undefined;

  return {
    id,
    role,
    ...(email !== undefined ? { email } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
  };
};

/**
 * Typed authentication API calls routed strictly through the shared `ApiClient`.
 */
export const createAuthApi = (client: ApiClient) => ({
  async register(input: RegisterPayload): Promise<RegisterResponse> {
    const raw = await client.request<unknown>('/auth/register', {
      method: 'POST',
      body: {
        email: input.email.trim(),
        password: input.password,
      },
      skipUnauthorizedHandler: true,
    });

    if (!isRecord(raw)) {
      throw new ApiError(500, 'INVALID_RESPONSE', '');
    }

    const user = sanitizeUser(raw['user']);
    if (!user) {
      throw new ApiError(500, 'INVALID_RESPONSE', '');
    }

    return { user };
  },

  async login(input: LoginPayload): Promise<LoginResponse> {
    const raw = await client.request<unknown>('/auth/login', {
      method: 'POST',
      body: {
        email: input.email.trim(),
        password: input.password,
      },
      skipUnauthorizedHandler: true,
    });

    if (!isRecord(raw) || typeof raw['token'] !== 'string' || raw['token'].trim().length === 0) {
      throw new ApiError(500, 'INVALID_RESPONSE', '');
    }

    const user = sanitizeUser(raw['user']);
    if (!user) {
      throw new ApiError(500, 'INVALID_RESPONSE', '');
    }

    return { token: raw['token'], user };
  },

  async getMe(): Promise<MeResponse> {
    const raw = await client.request<unknown>('/auth/me', {
      method: 'GET',
      skipUnauthorizedHandler: true,
    });

    if (!isRecord(raw)) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Unauthorized');
    }

    const user = sanitizeUser(raw['user']);
    if (!user) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Unauthorized');
    }

    return { user: { id: user.id, role: user.role } };
  },

  async logout(): Promise<LogoutResponse> {
    const raw = await client.request<unknown>('/auth/logout', {
      method: 'POST',
      skipUnauthorizedHandler: true,
    });

    const message =
      isRecord(raw) && typeof raw['message'] === 'string'
        ? raw['message']
        : 'Logged out successfully';

    return { message };
  },
});
