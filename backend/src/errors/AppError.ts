/**
 * Unified JSON shape returned by all API error responses.
 */
export interface ErrorResponse {
  statusCode: number;
  code: string;
  message: string;
}

/**
 * Base operational error handled explicitly by the central error middleware.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Request validation failure mapped to HTTP 400.
 */
export class ValidationError extends AppError {
  constructor(message: string) {
    super(400, 'VALIDATION_ERROR', message);
  }
}

/**
 * Authentication failure mapped to HTTP 401.
 */
export class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized', code = 'UNAUTHORIZED') {
    super(401, code, message);
  }
}

/**
 * Authorization failure mapped to HTTP 403.
 */
export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden', code = 'FORBIDDEN') {
    super(403, code, message);
  }
}

/**
 * Unmatched route or missing resource error mapped to HTTP 404.
 */
export class NotFoundError extends AppError {
  constructor(message = 'Route not found') {
    super(404, 'NOT_FOUND', message);
  }
}

/**
 * Resource conflict error (e.g., duplicate email) mapped to HTTP 409.
 */
export class ConflictError extends AppError {
  constructor(message = 'Resource already exists', code = 'CONFLICT') {
    super(409, code, message);
  }
}
