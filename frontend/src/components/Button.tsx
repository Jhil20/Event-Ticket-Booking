import type { ButtonHTMLAttributes, JSX, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  isLoading?: boolean;
  loadingLabel?: string;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[#ffb547] text-[#1c1426] font-extrabold hover:brightness-105 disabled:opacity-60 disabled:cursor-wait',
  secondary:
    'border border-[#ffffff2e] bg-[#1d1630] text-[#f5eee2] font-semibold hover:bg-[#2a2142] disabled:opacity-60',
  ghost: 'bg-transparent text-[#f5eee2] font-semibold hover:bg-[#1d1630] disabled:opacity-60',
};

/**
 * Accessible Encore button supporting primary amber CTA, secondary surface, and loading states.
 */
export const Button = ({
  variant = 'primary',
  isLoading = false,
  loadingLabel,
  disabled,
  className = '',
  type = 'button',
  children,
  ...props
}: ButtonProps): JSX.Element => (
  <button
    type={type}
    disabled={Boolean(disabled || isLoading)}
    className={`encore-focus encore-btn-ticket${isLoading ? ' is-busy' : ''} inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-5 py-3 text-base transition ${VARIANT_CLASSES[variant]} ${className}`}
    {...props}
  >
    {isLoading && loadingLabel ? loadingLabel : children}
  </button>
);
