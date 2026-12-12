export const GENERIC_SERVER_ERROR_MESSAGE = 'Something went wrong on our end. Please try again.';

export const GENERIC_NETWORK_ERROR_MESSAGE =
  'Unable to reach the server. Check your connection and try again.';

interface BackendErrorShape {
  statusCode: number;
  code: string;
  message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Typed HTTP error returned when the backend responds with a non-2xx status code.
 * 5xx responses are sanitized so internal database or stack details never reach the UI.
 */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly isServerError: boolean;
  readonly userMessage: string;

  constructor(statusCode: number, code: string, rawMessage: string) {
    const isServerError = statusCode >= 500;
    const safeMessage = isServerError
      ? GENERIC_SERVER_ERROR_MESSAGE
      : rawMessage.trim() || 'Request failed';
    super(safeMessage);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.isServerError = isServerError;
    this.userMessage = safeMessage;
  }
}

/**
 * Error thrown when a request fails at the transport layer before receiving an HTTP response.
 */
export class NetworkError extends Error {
  constructor(message = GENERIC_NETWORK_ERROR_MESSAGE) {
    super(message);
    this.name = 'NetworkError';
  }
}

/**
 * Parses a backend `{ statusCode, code, message }` payload into a typed `ApiError`.
 */
export const parseBackendError = (status: number, payload: unknown): ApiError => {
  if (isRecord(payload)) {
    const parsed: Partial<BackendErrorShape> = {
      statusCode: typeof payload['statusCode'] === 'number' ? payload['statusCode'] : status,
      code: typeof payload['code'] === 'string' ? payload['code'] : 'HTTP_ERROR',
      message: typeof payload['message'] === 'string' ? payload['message'] : '',
    };
    return new ApiError(
      parsed.statusCode ?? status,
      parsed.code ?? 'HTTP_ERROR',
      parsed.message ?? '',
    );
  }

  return new ApiError(
    status,
    status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'HTTP_ERROR',
    status >= 500 ? GENERIC_SERVER_ERROR_MESSAGE : 'Request failed',
  );
};
