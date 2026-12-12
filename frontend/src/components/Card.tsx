import type { JSX, ReactNode } from 'react';

export interface CardProps {
  children: ReactNode;
  className?: string;
}

/**
 * Surface card container styled with Encore's dark theatre palette.
 */
export const Card = ({ children, className = '' }: CardProps): JSX.Element => (
  <div
    className={`rounded-2xl border border-[#ffffff2e] bg-[#1d1630] p-6 shadow-xl sm:p-8 ${className}`}
  >
    {children}
  </div>
);
