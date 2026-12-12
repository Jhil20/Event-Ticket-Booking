import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { hashAuthToken, type TokenRevocationStore } from '../auth/tokenRevocationStore';
import type { AuthenticatedUser, TokenVerifier, VerifiedAuthToken } from '../auth/tokenService';
import { UnauthorizedError } from '../errors/AppError';

export const UNAUTHENTICATED_MESSAGE = 'Unauthorized';

const WHITESPACE_REGEX = /\s/;

/**
 * Fail-closed verifier used when an optional verifier dependency is omitted.
 */
export const failClosedTokenVerifier: TokenVerifier = {
  verify: () => {
    throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
  },
};

/**
 * Extracts a three-segment JWT from an Authorization: Bearer <token> header.
 */
export const extractBearerToken = (authorizationHeader: string | undefined): string => {
  if (!authorizationHeader) {
    throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
  }

  const parts = authorizationHeader.split(' ');
  if (parts.length !== 2) {
    throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
  }

  const [scheme, token] = parts;
  if (!scheme || !token || scheme.toLowerCase() !== 'bearer' || WHITESPACE_REGEX.test(token)) {
    throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
  }

  const segments = token.split('.');
  if (segments.length !== 3 || segments.some((segment) => segment.length === 0)) {
    throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE);
  }

  return token;
};

/**
 * Verifies the Bearer token through TokenVerifier (and optional revocation store) and sets req.user to { id, role } only.
 */
export const authenticate = (
  tokenVerifier: TokenVerifier,
  tokenRevocationStore?: TokenRevocationStore,
): RequestHandler => {
  return (req: Request, _res: Response, next: NextFunction): void | Promise<void> => {
    let token: string;
    let verified: VerifiedAuthToken;
    try {
      token = extractBearerToken(req.get('authorization'));
      verified = tokenVerifier.verify(token);
    } catch {
      next(new UnauthorizedError(UNAUTHENTICATED_MESSAGE));
      return;
    }

    const attachUserAndProceed = (): void => {
      const user: AuthenticatedUser = {
        id: verified.sub,
        role: verified.role,
      };
      req.user = user;
      next();
    };

    if (!tokenRevocationStore) {
      attachUserAndProceed();
      return;
    }

    return tokenRevocationStore
      .isRevoked(hashAuthToken(token))
      .then((revoked) => {
        if (revoked) {
          next(new UnauthorizedError(UNAUTHENTICATED_MESSAGE));
          return;
        }
        attachUserAndProceed();
      })
      .catch((err: unknown) => {
        next(err);
      });
  };
};
