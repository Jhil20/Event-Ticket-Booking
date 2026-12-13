import type { JSX } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { TicketPrinterLoader } from '../components/TicketPrinterLoader';
import { useAuth } from '../hooks/useAuth';
import { buildLoginRedirectUrl } from './redirectUtils';

/**
 * Guards routes requiring an authenticated user. Displays Encore's ticket printer loader while
 * session restoration is pending and redirects unauthenticated visitors to `/login?next=...`.
 */
export const ProtectedRoute = (): JSX.Element => {
  const { status } = useAuth();
  const location = useLocation();

  if (status === 'restoring') {
    return <TicketPrinterLoader message="Restoring session…" />;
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
