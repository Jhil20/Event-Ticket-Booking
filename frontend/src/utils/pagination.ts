export const PAGE_SIZE_OPTIONS = [6, 12, 24] as const;
export const DEFAULT_PAGE_SIZE = 6;

export type PaginationItem = number | 'ellipsis';

/**
 * Builds compact page buttons with ellipsis when totalPages > 7 (e.g. 1 ... 5 6 7 ... 12).
 */
export const buildPaginationItems = (currentPage: number, totalPages: number): PaginationItem[] => {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const safeCurrent = Math.min(safeTotal, Math.max(1, Math.floor(currentPage)));

  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, idx) => idx + 1);
  }

  const items: PaginationItem[] = [1];

  let start = Math.max(2, safeCurrent - 1);
  let end = Math.min(safeTotal - 1, safeCurrent + 1);

  if (safeCurrent <= 2) {
    start = 2;
    end = 3;
  } else if (safeCurrent >= safeTotal - 1) {
    start = safeTotal - 2;
    end = safeTotal - 1;
  }

  if (start > 2) {
    items.push('ellipsis');
  }

  for (let page = start; page <= end; page += 1) {
    items.push(page);
  }

  if (end < safeTotal - 1) {
    items.push('ellipsis');
  }

  items.push(safeTotal);
  return items;
};

/**
 * Parses a ?page= search parameter into a valid 1-based positive integer.
 */
export const parsePositivePageParam = (raw: string | null): number => {
  if (!raw || !/^\d+$/.test(raw)) {
    return 1;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
};

/**
 * Parses a ?limit= search parameter into one of PAGE_SIZE_OPTIONS (default 6).
 */
export const parsePageLimitParam = (raw: string | null): number => {
  if (!raw || !/^\d+$/.test(raw)) {
    return DEFAULT_PAGE_SIZE;
  }
  const parsed = Number.parseInt(raw, 10);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed) ? parsed : DEFAULT_PAGE_SIZE;
};
