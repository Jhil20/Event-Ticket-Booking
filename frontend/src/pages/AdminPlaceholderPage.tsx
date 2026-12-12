import type { JSX } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../components/Card';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/**
 * Admin-only management placeholder screen (full CRUD & seat tools arrive in M12).
 */
export const AdminPlaceholderPage = (): JSX.Element => {
  useDocumentTitle('Encore — Admin Dashboard');

  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <Card>
        <span className="inline-block rounded-full bg-[#2ecc8f] px-3 py-0.5 text-xs font-semibold text-[#1c1426]">
          Admin Only
        </span>
        <h1 className="font-display mt-3 text-3xl font-bold text-[#f5eee2]">Admin Dashboard</h1>
        <p className="mt-3 text-base text-[#a79fb6]">
          Event creation, updates, deletion, and seat allocation tools arrive in M12.
        </p>
        <Link
          to="/events"
          className="encore-focus mt-6 inline-flex rounded-full bg-[#f5eee2] px-5 py-2.5 text-sm font-semibold text-[#120d1c] hover:bg-[#ffb547]"
        >
          Go to Events
        </Link>
      </Card>
    </div>
  );
};
