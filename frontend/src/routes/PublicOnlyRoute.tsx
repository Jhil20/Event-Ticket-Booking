import type { JSX } from 'react';
import { Navigate, Outlet, useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { sanitizeNextPath } from './redirectUtils';

/**
 * Redirects already-authenticated users away from `/login` and `/register`.
 */
export const PublicOnlyRoute = (): JSX.Element => {
  const { status } = useAuth();
  const [searchParams] = useSearchParams();

  if (status === 'authenticated') {
    const nextPath = sanitizeNextPath(searchParams.get('next'));
    return <Navigate to={nextPath} replace />;
  }

  return <Outlet />;
};
