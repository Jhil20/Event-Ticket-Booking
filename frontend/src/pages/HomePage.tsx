import type { JSX } from 'react';
import { Navigate } from 'react-router-dom';
import { TicketJourneyStage } from '../components/TicketJourneyStage';
import { useAuth } from '../hooks/useAuth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/**
 * Encore Home landing showcase for logged-out visitors; authenticated users go straight to /events.
 */
export const HomePage = (): JSX.Element => {
  useDocumentTitle('Encore — Event Ticket Booking');
  const { status, user } = useAuth();

  if (status === 'authenticated') {
    return <Navigate to={user?.role === 'ADMIN' ? '/admin' : '/events'} replace />;
  }

  return <TicketJourneyStage ctaHref="/login?next=%2Fevents" ctaLabel="Sign in to browse events" />;
};
