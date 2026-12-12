import type { JSX } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Spinner } from '../components/Spinner';
import { useAuth } from '../hooks/useAuth';
import { buildLoginRedirectUrl } from './redirectUtils';

/**
 * Guards routes requiring an authenticated user. Displays a loading spinner while
 * session restoration is pending and redirects unauthenticated visitors to `/login?next=...`.
 */
export const ProtectedRoute = (): JSX.Element => {
  const { status } = useAuth();
  const location = useLocation();

  if (status === 'restoring') {
    return (
      <div className="flex min-h-[60vh] items-center justify-center px-6">
        <Spinner label="Restoring session..." />
      </div>
    );
  }

  if (status === 'unauthenticated') {
    return (
      <Navigate
        to={buildLoginRedirectUrl(location.pathname, location.search, location.hash)}
        replace
      />
    );
  }

  return <Outlet />;
};
