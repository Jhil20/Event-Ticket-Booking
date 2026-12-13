import { useMemo } from 'react';
import type { ApiClient } from '../api/apiClient';
import { useAuth } from './useAuth';

/**
 * Wraps the authenticated `apiFetch` helper in the `ApiClient` interface expected by API modules.
 */
export const useApiClient = (): ApiClient => {
  const { apiFetch } = useAuth();

  return useMemo<ApiClient>(
    () => ({
      request: apiFetch,
      resetUnauthorizedGuard: () => {},
      setOnUnauthorized: () => {},
    }),
    [apiFetch],
  );
};
