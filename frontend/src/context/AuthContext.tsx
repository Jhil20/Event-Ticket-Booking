import { useCallback, useEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { createApiClient, type ApiRequestOptions } from '../api/apiClient';
import {
  createAuthApi,
  type AuthSessionUser,
  type LoginPayload,
  type RegisterPayload,
} from '../api/authApi';
import type { FetchLike } from '../auth/authClient';
import { isJwtExpired, parseUntrustedJwtPayload } from '../auth/jwtDecode';
import {
  AUTH_TOKEN_STORAGE_KEY,
  clearStoredToken,
  getStoredToken,
  saveStoredToken,
} from '../auth/tokenStorage';
import { AuthContext, type AuthContextValue, type AuthStatus } from './authContextValue';

export interface AuthProviderProps {
  children: ReactNode;
  fetchFn?: FetchLike;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

interface InitialAuthEvaluation {
  status: AuthStatus;
  needsCleanup: boolean;
  tokenToVerify: string | null;
}

const hasThreeNonEmptySegments = (token: string): boolean => {
  const parts = token.trim().split('.');
  return parts.length === 3 && Boolean(parts[0]) && Boolean(parts[1]) && Boolean(parts[2]);
};

const evaluateInitialToken = (): InitialAuthEvaluation => {
  const token = getStoredToken();
  if (!token) {
    return { status: 'unauthenticated', needsCleanup: false, tokenToVerify: null };
  }

  if (!hasThreeNonEmptySegments(token)) {
    return { status: 'unauthenticated', needsCleanup: true, tokenToVerify: null };
  }

  // Untrusted client pre-check only: when payload decodes as JWT JSON with an expired `exp`,
  // avoid flashing protected pages or sending doomed expired requests; otherwise let `/api/auth/me` decide.
  const payload = parseUntrustedJwtPayload(token);
  if (payload && isJwtExpired(payload)) {
    return { status: 'unauthenticated', needsCleanup: true, tokenToVerify: null };
  }

  return { status: 'restoring', needsCleanup: false, tokenToVerify: token };
};

/**
 * Provides authenticated user state, authoritative `/api/auth/me` session restoration,
 * active expiry scheduling, single-flight 401 session termination, and cross-tab logout sync.
 */
export const AuthProvider = ({ children, fetchFn }: AuthProviderProps): JSX.Element => {
  const navigate = useNavigate();
  const location = useLocation();
  const [initialEval] = useState<InitialAuthEvaluation>(evaluateInitialToken);

  const [status, setStatus] = useState<AuthStatus>(initialEval.status);
  const [user, setUser] = useState<AuthSessionUser | null>(null);
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);

  const expiryTimerRef = useRef<number | null>(null);
  const currentPathRef = useRef(`${location.pathname}${location.search}${location.hash}`);

  useEffect(() => {
    currentPathRef.current = `${location.pathname}${location.search}${location.hash}`;
  }, [location.hash, location.pathname, location.search]);

  const clearExpiryTimer = useCallback((): void => {
    if (expiryTimerRef.current !== null) {
      window.clearTimeout(expiryTimerRef.current);
      expiryTimerRef.current = null;
    }
  }, []);

  const handleUnauthorizedSession = useCallback((): void => {
    clearExpiryTimer();
    clearStoredToken();
    setUser(null);
    setStatus('unauthenticated');
    setSessionMessage('Your session has expired. Please log in again.');
  }, [clearExpiryTimer]);

  const scheduleExpiryCheck = useCallback(
    (initialToken: string): void => {
      const schedule = (token: string): void => {
        clearExpiryTimer();
        const payload = parseUntrustedJwtPayload(token);
        if (!payload) {
          return;
        }

        const msRemaining = payload.exp * 1000 - Date.now();
        if (msRemaining <= 0) {
          handleUnauthorizedSession();
          return;
        }

        const delay = Math.min(msRemaining, MAX_TIMEOUT_MS);
        expiryTimerRef.current = window.setTimeout(() => {
          const currentToken = getStoredToken();
          const latestPayload = currentToken ? parseUntrustedJwtPayload(currentToken) : null;
          if (!latestPayload || isJwtExpired(latestPayload)) {
            handleUnauthorizedSession();
          } else if (currentToken) {
            schedule(currentToken);
          }
        }, delay);
      };

      schedule(initialToken);
    },
    [clearExpiryTimer, handleUnauthorizedSession],
  );

  const apiClient = useMemo(
    () =>
      createApiClient({
        getToken: getStoredToken,
        fetchFn,
      }),
    [fetchFn],
  );

  const authApi = useMemo(() => createAuthApi(apiClient), [apiClient]);

  useEffect(() => {
    apiClient.setOnUnauthorized(handleUnauthorizedSession);
    return () => {
      apiClient.setOnUnauthorized(undefined);
    };
  }, [apiClient, handleUnauthorizedSession]);

  // Restore / validate stored session against GET /api/auth/me on initial mount.
  useEffect(() => {
    if (initialEval.needsCleanup) {
      clearStoredToken();
      return;
    }

    if (initialEval.status !== 'restoring' || !initialEval.tokenToVerify) {
      return;
    }

    let cancelled = false;
    const activeToken = initialEval.tokenToVerify;

    void authApi
      .getMe()
      .then((res) => {
        if (cancelled) {
          return;
        }
        apiClient.resetUnauthorizedGuard();
        setUser({ id: res.user.id, role: res.user.role });
        setStatus('authenticated');
        scheduleExpiryCheck(activeToken);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        clearExpiryTimer();
        clearStoredToken();
        setUser(null);
        setStatus('unauthenticated');
      });

    return () => {
      cancelled = true;
    };
  }, [apiClient, authApi, clearExpiryTimer, initialEval, scheduleExpiryCheck]);

  // Sync logouts across browser tabs via localStorage storage events.
  useEffect(() => {
    const handleStorage = (event: StorageEvent): void => {
      if (event.key !== AUTH_TOKEN_STORAGE_KEY) {
        return;
      }

      if (!event.newValue) {
        clearExpiryTimer();
        setUser(null);
        setStatus('unauthenticated');
        setSessionMessage('You were signed out in another tab.');
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, [clearExpiryTimer]);

  useEffect(() => clearExpiryTimer, [clearExpiryTimer]);

  const login = useCallback(
    async (input: LoginPayload): Promise<AuthSessionUser> => {
      const response = await authApi.login(input);
      saveStoredToken(response.token);
      apiClient.resetUnauthorizedGuard();
      setUser(response.user);
      setSessionMessage(null);
      setStatus('authenticated');
      scheduleExpiryCheck(response.token);
      return response.user;
    },
    [apiClient, authApi, scheduleExpiryCheck],
  );

  const register = useCallback(
    async (input: RegisterPayload): Promise<void> => {
      await authApi.register(input);
      setSessionMessage('Account created. Log in to continue.');
    },
    [authApi],
  );

  const logout = useCallback(async (): Promise<void> => {
    clearExpiryTimer();
    const activeToken = getStoredToken();
    try {
      if (activeToken) {
        await authApi.logout();
      }
    } catch {
      // Clear local session even if server revocation call fails or token already expired.
    } finally {
      clearStoredToken();
      setUser(null);
      setStatus('unauthenticated');
      setSessionMessage(null);
      if (!currentPathRef.current.startsWith('/login')) {
        void navigate('/login');
      }
    }
  }, [authApi, clearExpiryTimer, navigate]);

  const clearSessionMessage = useCallback((): void => {
    setSessionMessage(null);
  }, []);

  const apiFetch = useCallback(
    <T,>(path: string, options?: ApiRequestOptions): Promise<T> =>
      apiClient.request<T>(path, options),
    [apiClient],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      status,
      isLoading: status === 'restoring',
      sessionMessage,
      login,
      register,
      logout,
      clearSessionMessage,
      apiFetch,
    }),
    [apiFetch, clearSessionMessage, login, logout, register, sessionMessage, status, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
