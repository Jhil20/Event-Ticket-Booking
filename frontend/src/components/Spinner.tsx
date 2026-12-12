import type { JSX } from 'react';

export interface SpinnerProps {
  label?: string;
}

/**
 * Accessible loading indicator used while verifying persisted sessions.
 */
export const Spinner = ({ label = 'Loading...' }: SpinnerProps): JSX.Element => (
  <div role="status" aria-live="polite" className="inline-flex items-center gap-3 text-[#f5eee2]">
    <span
      aria-hidden="true"
      className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-[#ffb547] border-t-transparent"
    />
    <span className="text-sm font-medium text-[#a79fb6]">{label}</span>
  </div>
);
