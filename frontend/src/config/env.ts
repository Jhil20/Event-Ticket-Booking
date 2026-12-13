const DEFAULT_API_BASE_URL = '/api';

const normalizeBaseUrl = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return DEFAULT_API_BASE_URL;
  }
  return trimmed.replace(/\/+$/, '') || '/';
};

const readNodeTestEnv = (key: string): string | undefined => {
  const proc: unknown = Reflect.get(globalThis, 'process');
  if (typeof proc !== 'object' || proc === null) {
    return undefined;
  }
  const env: unknown = Reflect.get(proc, 'env');
  if (typeof env !== 'object' || env === null) {
    return undefined;
  }
  const value: unknown = Reflect.get(env, key);
  return typeof value === 'string' ? value : undefined;
};

const isAbsoluteOrProtocolRelative = (path: string): boolean =>
  /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path.trim());

/**
 * Resolves the configured API base URL from Vite or Node test environment variables.
 * Never holds secrets or credentials.
 */
export const getApiBaseUrl = (): string => {
  const runtimeOverride = readNodeTestEnv('VITE_API_BASE_URL');
  if (runtimeOverride !== undefined) {
    return normalizeBaseUrl(runtimeOverride);
  }

  if (typeof __ENCORE_API_BASE_URL__ === 'string') {
    return normalizeBaseUrl(__ENCORE_API_BASE_URL__);
  }

  return DEFAULT_API_BASE_URL;
};

/**
 * Builds a request URL relative to the configured API base URL while rejecting absolute URLs.
 */
export const buildApiUrl = (path: string, baseUrlOverride?: string): string => {
  if (isAbsoluteOrProtocolRelative(path)) {
    throw new Error('API paths must be relative to the configured API base URL');
  }
  const normalizedBase = (baseUrlOverride ?? getApiBaseUrl()).replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
};
