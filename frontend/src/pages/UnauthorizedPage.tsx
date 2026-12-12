import type { JSX } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../components/Card';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/**
 * 403 Unauthorized screen shown when a standard USER opens an ADMIN-only route.
 */
export const UnauthorizedPage = (): JSX.Element => {
  useDocumentTitle('Encore — Unauthorized');

  return (
    <div className="mx-auto max-w-xl px-4 py-16 sm:px-6">
      <Card className="text-center">
        <span className="inline-block rounded-full border border-[#ff7a8a]/50 bg-[#ff7a8a]/10 px-3 py-1 text-xs font-semibold text-[#ff7a8a]">
          403 · Access Restricted
        </span>
        <h1 className="font-display mt-4 text-3xl font-bold text-[#f5eee2]">Unauthorized</h1>
        <p className="mt-3 text-base text-[#a79fb6]">
          Your account does not have permission to view this area.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            to="/"
            className="encore-focus inline-flex rounded-full bg-[#ffb547] px-5 py-2.5 text-sm font-bold text-[#1c1426]"
          >
            Back to Home
          </Link>
          <Link
            to="/events"
            className="encore-focus inline-flex rounded-full border border-[#ffffff2e] px-5 py-2.5 text-sm font-semibold text-[#f5eee2]"
          >
            View Events
          </Link>
        </div>
      </Card>
    </div>
  );
};
