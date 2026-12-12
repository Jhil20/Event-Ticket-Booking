import type { JSX } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../components/Card';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/**
 * Protected events placeholder screen (full listing and search UI arrives in M10).
 */
export const EventsPlaceholderPage = (): JSX.Element => {
  useDocumentTitle('Encore — Upcoming Events');

  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <Card>
        <span className="inline-block rounded-full bg-[#ffb547] px-3 py-0.5 text-xs font-semibold text-[#1c1426]">
          Coming in M10
        </span>
        <h1 className="font-display mt-3 text-3xl font-bold text-[#f5eee2]">Upcoming Events</h1>
        <p className="mt-3 text-base text-[#a79fb6]">
          You are signed in. The live event discovery, filtering, and ticket booking dashboard
          arrives in the next milestone.
        </p>
        <Link
          to="/"
          className="encore-focus mt-6 inline-flex rounded-full bg-[#f5eee2] px-5 py-2.5 text-sm font-semibold text-[#120d1c] hover:bg-[#ffb547]"
        >
          Back to Encore showcase
        </Link>
      </Card>
    </div>
  );
};
