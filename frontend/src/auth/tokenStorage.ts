export const AUTH_TOKEN_STORAGE_KEY = 'auth_token';

/**
 * Reads the persisted JWT from localStorage so sessions survive site revisits.
 */
export const getStoredToken = (): string | null => {
  try {
    const token = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    return token && token.trim().length > 0 ? token : null;
  } catch {
    return null;
  }
};

/**
 * Saves a JWT into localStorage across browser reloads and revisits.
 */
export const saveStoredToken = (token: string): void => {
  window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
};

/**
 * Removes any persisted JWT from localStorage.
 */
export const clearStoredToken = (): void => {
  try {
    window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors in restricted environments.
  }
};
