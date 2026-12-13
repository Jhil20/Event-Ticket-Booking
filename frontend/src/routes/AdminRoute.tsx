import type { JSX } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { PerforatedProgressLoader } from '../components/EncoreLoaders';
import { useAuth } from '../hooks/useAuth';
import { buildLoginRedirectUrl } from './redirectUtils';

/**
 * Guards routes accessible only to `ADMIN` users.
 * Note: Client-side route guards are UX convenience only; backend middleware enforces authorization.
 */
export const AdminRoute = (): JSX.Element => {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'restoring') {
    return (
      <div className="flex min-h-[60vh] items-center justify-center px-6">
        <PerforatedProgressLoader message="Restoring session…" />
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

  if (user?.role !== 'ADMIN') {
    return <Navigate to="/unauthorized" replace />;
  }

  return <Outlet />;
};
