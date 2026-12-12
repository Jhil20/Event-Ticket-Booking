import type { FetchLike } from '../auth/authClient';
import { getApiBaseUrl } from '../config/env';
import { ApiError, NetworkError, parseBackendError } from './errors';

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: HeadersInit;
  skipUnauthorizedHandler?: boolean;
}

export interface ApiClientConfig {
  baseUrl?: string;
  getToken: () => string | null;
  onUnauthorized?: () => void;
  fetchFn?: FetchLike;
}

export interface ApiClient {
  request<T>(path: string, options?: ApiRequestOptions): Promise<T>;
  resetUnauthorizedGuard(): void;
  setOnUnauthorized(handler: (() => void) | undefined): void;
}

const isAbsoluteOrProtocolRelative = (path: string): boolean =>
  /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path.trim());

const buildTargetUrl = (baseUrl: string, path: string): string => {
  if (isAbsoluteOrProtocolRelative(path)) {
    throw new Error('API paths must be relative to the configured API base URL');
  }
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
};

const readParsedBody = async (
  response: Response,
): Promise<{ parsed: unknown; invalidJson: boolean }> => {
  if (response.status === 204) {
    return { parsed: undefined, invalidJson: false };
  }

  if (typeof response.text === 'function') {
    const rawText = await response.text();
    if (rawText.trim().length === 0) {
      return { parsed: undefined, invalidJson: false };
    }
    try {
      const parsed: unknown = JSON.parse(rawText);
      return { parsed, invalidJson: false };
    } catch {
      return { parsed: undefined, invalidJson: true };
    }
  }

  if (typeof response.json === 'function') {
    try {
      const parsed: unknown = await response.json();
      return { parsed, invalidJson: false };
    } catch {
      return { parsed: undefined, invalidJson: true };
    }
  }

  return { parsed: undefined, invalidJson: false };
};

/**
 * Creates a centralized HTTP client that enforces base URL routing, injects Authorization
 * solely from `getToken()`, isolates network vs server errors, and deduplicates 401 handling.
 */
export const createApiClient = (config: ApiClientConfig): ApiClient => {
  const baseUrl = (config.baseUrl ?? getApiBaseUrl()).replace(/\/+$/, '');
  const activeFetch: FetchLike = config.fetchFn ?? ((input, init) => globalThis.fetch(input, init));

  let unauthorizedNotified = false;
  let onUnauthorizedHandler = config.onUnauthorized;

  const triggerUnauthorizedOnce = (): void => {
    if (unauthorizedNotified) {
      return;
    }
    unauthorizedNotified = true;
    onUnauthorizedHandler?.();
  };

  return {
    resetUnauthorizedGuard(): void {
      unauthorizedNotified = false;
    },

    setOnUnauthorized(handler: (() => void) | undefined): void {
      onUnauthorizedHandler = handler;
    },

    async request<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
      const url = buildTargetUrl(baseUrl, path);
      const incomingHeaders = new Headers(options.headers);
      const headers: Record<string, string> = {};

      incomingHeaders.forEach((value, key) => {
        // Caller/component code may never forge or override Authorization.
        if (key.toLowerCase() !== 'authorization') {
          headers[key] = value;
        }
      });

      const token = config.getToken();
      if (token && token.trim().length > 0) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      let serializedBody: string | undefined;
      if (options.body !== undefined) {
        serializedBody = JSON.stringify(options.body);
        if (!incomingHeaders.has('content-type')) {
          headers['Content-Type'] = 'application/json';
        }
      }

      let response: Response;
      try {
        response = await activeFetch(url, {
          method: options.method ?? 'GET',
          headers,
          ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        });
      } catch {
        throw new NetworkError();
      }

      let bodyResult: { parsed: unknown; invalidJson: boolean };
      try {
        bodyResult = await readParsedBody(response);
      } catch {
        throw new NetworkError();
      }

      if (!response.ok) {
        if (response.status === 401 && !options.skipUnauthorizedHandler) {
          triggerUnauthorizedOnce();
        }

        if (bodyResult.invalidJson) {
          throw new ApiError(
            response.status,
            'INVALID_RESPONSE',
            response.status >= 500 ? '' : 'Unexpected server response',
          );
        }

        throw parseBackendError(response.status, bodyResult.parsed);
      }

      if (bodyResult.invalidJson) {
        throw new ApiError(response.status, 'INVALID_RESPONSE', 'Unexpected server response');
      }

      return bodyResult.parsed as T;
    },
  };
};
