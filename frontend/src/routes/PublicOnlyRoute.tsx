import type { JSX } from 'react';
import { Navigate, Outlet, useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { resolveAuthenticatedRedirect } from './redirectUtils';

/**
 * Redirects already-authenticated users away from `/login` and `/register`.
 */
export const PublicOnlyRoute = (): JSX.Element => {
  const { status, user } = useAuth();
  const [searchParams] = useSearchParams();

  if (status === 'authenticated') {
    const nextPath = resolveAuthenticatedRedirect(user?.role, searchParams.get('next'));
    return <Navigate to={nextPath} replace />;
  }

  return <Outlet />;
};
