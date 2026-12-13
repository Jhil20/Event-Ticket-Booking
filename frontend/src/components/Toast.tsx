import { useEffect, type JSX } from 'react';

export interface ToastProps {
  message: string | null;
  onDismiss: () => void;
  durationMs?: number;
}

/**
 * Accessible transient toast notification matching the Encore reference design.
 */
export const Toast = ({
  message,
  onDismiss,
  durationMs = 3500,
}: ToastProps): JSX.Element | null => {
  useEffect(() => {
    if (!message) {
      return;
    }
    const timer = window.setTimeout(onDismiss, durationMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [message, onDismiss, durationMs]);

  if (!message) {
    return null;
  }

  return (
    <div className="encore-toast" role="status" aria-live="polite">
      {message}
    </div>
  );
};
