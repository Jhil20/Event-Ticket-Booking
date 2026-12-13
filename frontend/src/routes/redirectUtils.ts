const INTERNAL_ORIGIN = 'https://encore.local';

const hasControlCharacters = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const DEFAULT_AUTHENTICATED_PATH = '/events';

/**
 * Sanitizes a `?next=` redirect target so only safe same-origin relative paths are allowed.
 * Rejects external URLs, protocol-relative (`//`) paths, backslashes, and control characters.
 */
export const sanitizeNextPath = (rawNext: string | null | undefined): string => {
  if (!rawNext) {
    return DEFAULT_AUTHENTICATED_PATH;
  }

  const trimmed = rawNext.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    hasControlCharacters(trimmed)
  ) {
    return DEFAULT_AUTHENTICATED_PATH;
  }

  try {
    const parsed = new URL(trimmed, INTERNAL_ORIGIN);
    if (parsed.origin !== INTERNAL_ORIGIN) {
      return DEFAULT_AUTHENTICATED_PATH;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return DEFAULT_AUTHENTICATED_PATH;
  }
};

/**
 * Builds `/login?next=<encodedPath>` while preserving query/hash and preventing open redirects.
 */
export const buildLoginRedirectUrl = (pathname: string, search = '', hash = ''): string => {
  const safeTarget = sanitizeNextPath(`${pathname}${search}${hash}`);
  if (safeTarget === '/' || safeTarget.startsWith('/login') || safeTarget.startsWith('/register')) {
    return '/login';
  }
  return `/login?next=${encodeURIComponent(safeTarget)}`;
};
