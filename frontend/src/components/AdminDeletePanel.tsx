import type { JSX } from 'react';

export interface AdminDeletePanelProps {
  eventName: string;
  bookedCount?: number;
  conflictError?: string | null;
  isDeleting: boolean;
  onConfirmDelete: () => void;
  onCancel: () => void;
}

/**
 * Inline delete confirmation and booking-conflict alert panel matching Encore Admin_ events.html.
 */
export const AdminDeletePanel = ({
  eventName,
  bookedCount = 0,
  conflictError = null,
  isDeleting,
  onConfirmDelete,
  onCancel,
}: AdminDeletePanelProps): JSX.Element => {
  const isBlocked = bookedCount > 0 || Boolean(conflictError);

  if (isBlocked) {
    return (
      <div className="encore-admin-al is-err" role="alert">
        <div>
          <strong>This event can’t be deleted.</strong>{' '}
          {bookedCount > 0
            ? `“${eventName}” has ${bookedCount} booked ${bookedCount === 1 ? 'seat' : 'seats'}. Existing bookings prevent deletion.`
            : (conflictError ?? 'This event has existing bookings.')}
        </div>
        <div className="encore-admin-ab">
          <button
            type="button"
            className="encore-focus encore-admin-btn is-ghost"
            onClick={onCancel}
          >
            Close
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="encore-admin-al" role="alert">
      <div>
        <strong>Delete “{eventName}”?</strong> This action can’t be undone.
      </div>
      <div className="encore-admin-ab">
        <button
          type="button"
          className="encore-focus encore-admin-btn is-danger"
          disabled={isDeleting}
          onClick={onConfirmDelete}
        >
          {isDeleting ? 'Deleting...' : 'Yes, delete event'}
        </button>
        <button
          type="button"
          className="encore-focus encore-admin-btn is-ghost"
          disabled={isDeleting}
          onClick={onCancel}
        >
          Keep event
        </button>
      </div>
    </div>
  );
};
