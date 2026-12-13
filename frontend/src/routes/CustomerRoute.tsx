import type { JSX } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Spinner } from '../components/Spinner';
import { useAuth } from '../hooks/useAuth';
import { buildLoginRedirectUrl } from './redirectUtils';

/**
 * Guards customer-only booking and ticket routes (`/events`, `/events/:id`, `/tickets`).
 * Redirects unauthenticated visitors to `/login?next=...` and redirects `ADMIN` users to `/admin`
 * so administrators cannot book tickets or access customer ticket views.
 */
export const CustomerRoute = (): JSX.Element => {
  const { status, user } = useAuth();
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

  if (user?.role === 'ADMIN') {
    return <Navigate to="/admin" replace />;
  }

  return <Outlet />;
};
