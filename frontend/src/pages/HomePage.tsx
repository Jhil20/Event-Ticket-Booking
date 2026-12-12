import type { JSX } from 'react';
import { TicketJourneyStage } from '../components/TicketJourneyStage';
import { useAuth } from '../hooks/useAuth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/**
 * Encore Home landing showcase (Event discovery dashboard arrives in M10).
 */
export const HomePage = (): JSX.Element => {
  useDocumentTitle('Encore — Event Ticket Booking');
  const { status } = useAuth();

  return (
    <TicketJourneyStage
      ctaHref={status === 'authenticated' ? '/events' : '/login?next=%2Fevents'}
      ctaLabel={status === 'authenticated' ? 'Browse events' : 'Sign in to browse events'}
    />
  );
};
