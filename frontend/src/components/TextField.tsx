import { useId, useState, type InputHTMLAttributes, type JSX, type ReactNode } from 'react';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  id?: string;
  label: string;
  error?: string;
  hint?: ReactNode;
  allowPasswordToggle?: boolean;
}

/**
 * Accessible controlled text input following Encore's dark theatre field styling,
 * linking errors and hints via `aria-describedby` and supporting password visibility toggle.
 */
export const TextField = ({
  id,
  label,
  error,
  hint,
  type = 'text',
  allowPasswordToggle = false,
  className = '',
  ...inputProps
}: TextFieldProps): JSX.Element => {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const descriptionId = `${inputId}-desc`;

  const [showPassword, setShowPassword] = useState(false);
  const isPasswordType = type === 'password';
  const effectiveType = isPasswordType && showPassword ? 'text' : type;

  return (
    <div className="mb-4">
      <label htmlFor={inputId} className="mb-1.5 block text-sm font-semibold text-[#f5eee2]">
        {label}
      </label>

      <div className="relative">
        <input
          id={inputId}
          type={effectiveType}
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby={hint || error ? descriptionId : undefined}
          className={`encore-focus h-12 w-full rounded-xl border bg-[#1d1630] px-3.5 text-base text-[#f5eee2] placeholder-[#a79fb6]/80 ${
            error ? 'border-[#ff7a8a]' : 'border-[#ffffff2e]'
          } ${allowPasswordToggle && isPasswordType ? 'pr-20' : ''} ${className}`}
          {...inputProps}
        />

        {allowPasswordToggle && isPasswordType && (
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            aria-pressed={showPassword}
            className="encore-focus absolute top-1.5 right-1.5 h-9 rounded-lg px-3 text-sm font-semibold text-[#a79fb6] hover:text-[#f5eee2]"
          >
            {showPassword ? 'Hide' : 'Show'}
          </button>
        )}
      </div>

      <div id={descriptionId}>
        {hint && <div className="mt-1.5 text-xs text-[#a79fb6]">{hint}</div>}

        <div aria-live="polite" className="mt-1.5 min-h-[1.2em] text-sm text-[#ff7a8a]">
          {error ?? ''}
        </div>
      </div>
    </div>
  );
};
