import type { JSX } from 'react';
import { buildPaginationItems, PAGE_SIZE_OPTIONS } from '../utils/pagination';

export interface PaginationBarProps {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  onPageChange: (nextPage: number) => void;
}

/**
 * Shared Encore pagination bar displaying compact ellipsis page buttons and range summary.
 */
export const PaginationBar = ({
  page,
  limit,
  totalItems,
  totalPages,
  onPageChange,
}: PaginationBarProps): JSX.Element | null => {
  if (totalItems === 0 || totalPages <= 1) {
    return null;
  }

  const safePage = Math.min(totalPages, Math.max(1, page));
  const items = buildPaginationItems(safePage, totalPages);
  const rangeStart = (safePage - 1) * limit + 1;
  const rangeEnd = Math.min(totalItems, safePage * limit);

  return (
    <nav className="encore-pg" aria-label="Event pages">
      <button
        type="button"
        className="encore-focus"
        disabled={safePage <= 1}
        aria-label="Previous page"
        onClick={() => onPageChange(safePage - 1)}
      >
        ‹ Prev
      </button>

      {items.map((item, idx) =>
        item === 'ellipsis' ? (
          <span key={`ellipsis-${idx}`} className="encore-pg-ellipsis" aria-hidden="true">
            …
          </span>
        ) : (
          <button
            key={item}
            type="button"
            className="encore-focus"
            aria-label={`Page ${item}`}
            aria-current={item === safePage ? 'page' : undefined}
            onClick={() => onPageChange(item)}
          >
            {item}
          </button>
        ),
      )}

      <button
        type="button"
        className="encore-focus"
        disabled={safePage >= totalPages}
        aria-label="Next page"
        onClick={() => onPageChange(safePage + 1)}
      >
        Next ›
      </button>

      <span className="encore-pg-summary">
        Showing {rangeStart} to {rangeEnd} of {totalItems} {totalItems === 1 ? 'event' : 'events'} ·
        Page {safePage} of {totalPages}
      </span>
    </nav>
  );
};

export interface PageSizeSelectorProps {
  limit: number;
  onLimitChange: (nextLimit: number) => void;
}

/**
 * Compact per-page selector styled cleanly for both normal user and admin event lists.
 */
export const PageSizeSelector = ({ limit, onLimitChange }: PageSizeSelectorProps): JSX.Element => (
  <label className="encore-pg-size">
    <span>Per page</span>
    <select
      aria-label="Events per page"
      className="encore-focus"
      value={limit}
      onChange={(e) => onLimitChange(Number.parseInt(e.target.value, 10))}
    >
      {PAGE_SIZE_OPTIONS.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  </label>
);
