const rupeesWholeFormatter = new Intl.NumberFormat('en-IN', {
  maximumFractionDigits: 0,
});

const rupeesDecimalFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Formats integer paise from the backend into INR currency text (e.g. 240000 -> "₹2,400").
 */
export const formatInrFromPaise = (paise: number): string => {
  const safePaise = Number.isFinite(paise) ? paise : 0;
  const rupees = safePaise / 100;
  const formatted =
    safePaise % 100 === 0
      ? rupeesWholeFormatter.format(rupees)
      : rupeesDecimalFormatter.format(rupees);
  return `₹${formatted}`;
};

/**
 * Converts a rupee input string into non-negative integer paise, returning undefined when empty/invalid.
 */
export const rupeesInputToPaise = (raw: string): number | undefined => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined;
  }
  const paise = Math.round(parsed * 100);
  return Number.isSafeInteger(paise) ? paise : undefined;
};

/**
 * Formats a YYYY-MM-DD local date input as an ISO 8601 UTC string at the start of that local day.
 */
export const localDateToIsoStart = (dateStr: string): string | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const d = new Date(year, month, day, 0, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};

/**
 * Formats a YYYY-MM-DD local date input as an ISO 8601 UTC string at the end of that local day.
 */
export const localDateToIsoEnd = (dateStr: string): string | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const d = new Date(year, month, day, 23, 59, 59, 999);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};

/**
 * Formats a Date object as YYYY-MM-DD in local time for `<input type="date">`.
 */
export const toLocalDateInput = (date: Date): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

/**
 * Formats a YYYY-MM-DD string briefly for filter dropdown summaries.
 */
export const formatShortFilterDate = (dateStr: string): string => {
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) {
    return dateStr;
  }
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

/**
 * Formats an event ISO timestamp matching the Encore reference style ("Sun, 20 Dec, 8:00 pm").
 */
export const formatEventDate = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  const datePart = d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  const timePart = d
    .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
    .toLowerCase();
  return `${datePart}, ${timePart}`;
};
