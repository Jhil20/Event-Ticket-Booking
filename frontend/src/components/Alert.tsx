import type { JSX, ReactNode } from 'react';

export type AlertTone = 'error' | 'success' | 'info';

export interface AlertProps {
  tone?: AlertTone;
  children: ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<AlertTone, string> = {
  error: 'border-[#ff7a8a]/70 bg-[#ff7a8a]/10 text-[#ff7a8a]',
  success: 'border-[#2ecc8f]/70 bg-[#2ecc8f]/10 text-[#2ecc8f]',
  info: 'border-[#ffb547]/70 bg-[#ffb547]/10 text-[#f5eee2]',
};

/**
 * Accessible alert banner announcing errors (`role="alert"`) or status notices (`role="status"`).
 */
export const Alert = ({ tone = 'error', children, className = '' }: AlertProps): JSX.Element => (
  <div
    role={tone === 'error' ? 'alert' : 'status'}
    aria-live={tone === 'error' ? 'assertive' : 'polite'}
    className={`rounded-xl border px-4 py-3 text-sm font-medium ${TONE_CLASSES[tone]} ${className}`}
  >
    {children}
  </div>
);
