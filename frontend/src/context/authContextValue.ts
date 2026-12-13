import { createContext } from 'react';
import type { ApiRequestOptions } from '../api/apiClient';
import type { AuthSessionUser, LoginPayload, RegisterPayload } from '../api/authApi';

export type AuthStatus = 'restoring' | 'authenticated' | 'unauthenticated';

export interface AuthContextValue {
  user: AuthSessionUser | null;
  status: AuthStatus;
  isLoading: boolean;
  sessionMessage: string | null;
  login: (input: LoginPayload) => Promise<AuthSessionUser>;
  register: (input: RegisterPayload) => Promise<void>;
  logout: () => Promise<void>;
  clearSessionMessage: () => void;
  apiFetch: <T>(path: string, options?: ApiRequestOptions) => Promise<T>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
