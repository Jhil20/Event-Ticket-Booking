import type { JSX } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../components/Card';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/**
 * 404 Not Found screen rendered for unmatched client routes.
 */
export const NotFoundPage = (): JSX.Element => {
  useDocumentTitle('Encore — Page Not Found');

  return (
    <div className="mx-auto max-w-xl px-4 py-16 sm:px-6">
      <Card className="text-center">
        <span className="inline-block rounded-full border border-[#ffffff2e] bg-[#120d1c] px-3 py-1 text-xs font-semibold text-[#a79fb6]">
          404 · Not Found
        </span>
        <h1 className="font-display mt-4 text-3xl font-bold text-[#f5eee2]">Page not found</h1>
        <p className="mt-3 text-base text-[#a79fb6]">
          That ticket stub doesn’t match any route on Encore.
        </p>
        <Link
          to="/"
          className="encore-focus mt-6 inline-flex rounded-full bg-[#ffb547] px-5 py-2.5 text-sm font-bold text-[#1c1426]"
        >
          Back to Home
        </Link>
      </Card>
    </div>
  );
};
