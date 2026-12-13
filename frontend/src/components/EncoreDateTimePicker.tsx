import { useEffect, useMemo, useRef, useState, type JSX } from 'react';

export interface EncoreDateTimePickerProps {
  id: string;
  value: string;
  onChange: (nextLocalValue: string) => void;
  invalid?: boolean;
  disablePast?: boolean;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const HOURS_12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
const MINUTES = Array.from({ length: 60 }, (_, idx) => idx);

interface ParsedLocalDateTime {
  year: number;
  month: number; // 0-11
  day: number;
  hour24: number;
  minute: number;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

const parseLocalDateTime = (raw: string): ParsedLocalDateTime | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour24 = Number(match[4]);
  const minute = Number(match[5]);
  const probe = new Date(year, month, day, hour24, minute, 0, 0);
  if (
    Number.isNaN(probe.getTime()) ||
    probe.getFullYear() !== year ||
    probe.getMonth() !== month ||
    probe.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day, hour24, minute };
};

const formatLocalValue = (parts: ParsedLocalDateTime): string =>
  `${parts.year}-${pad2(parts.month + 1)}-${pad2(parts.day)}T${pad2(parts.hour24)}:${pad2(parts.minute)}`;

const formatDisplayDateTime = (raw: string): string => {
  const parsed = parseLocalDateTime(raw);
  if (!parsed) {
    return 'Choose date and time';
  }
  const d = new Date(parsed.year, parsed.month, parsed.day, parsed.hour24, parsed.minute, 0, 0);
  const datePart = d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const timePart = d
    .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
    .toLowerCase();
  return `${datePart}, ${timePart}`;
};

const isSameCalendarDay = (a: Date, b: { year: number; month: number; day: number }): boolean =>
  a.getFullYear() === b.year && a.getMonth() === b.month && a.getDate() === b.day;

const toHour12AndPeriod = (hour24: number): { hour12: number; period: 'AM' | 'PM' } => {
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const mod = hour24 % 12;
  return { hour12: mod === 0 ? 12 : mod, period };
};

const toHour24 = (hour12: number, period: 'AM' | 'PM'): number => {
  if (period === 'AM') {
    return hour12 === 12 ? 0 : hour12;
  }
  return hour12 === 12 ? 12 : hour12 + 12;
};

const isTimeInPastAt = (
  parts: ParsedLocalDateTime,
  nowMs: number,
  disablePast: boolean,
): boolean => {
  if (!disablePast) {
    return false;
  }
  const candidate = new Date(parts.year, parts.month, parts.day, parts.hour24, parts.minute, 0, 0);
  return candidate.getTime() <= nowMs;
};

const clampFutureTimeOnDate = (
  year: number,
  month: number,
  day: number,
  baseParts: ParsedLocalDateTime,
  nowMs: number,
  disablePast: boolean,
): ParsedLocalDateTime => {
  const candidate: ParsedLocalDateTime = {
    year,
    month,
    day,
    hour24: baseParts.hour24,
    minute: baseParts.minute,
  };
  if (!isTimeInPastAt(candidate, nowMs, disablePast)) {
    return candidate;
  }
  const nextMinuteDate = new Date(nowMs + 5 * 60_000);
  return {
    year,
    month,
    day,
    hour24: nextMinuteDate.getHours(),
    minute: nextMinuteDate.getMinutes(),
  };
};

/**
 * Custom Encore dark-theatre Date & Time picker replacing native browser `<input type="datetime-local">`,
 * preventing selection of previous calendar dates and past times on the current day.
 */
export const EncoreDateTimePicker = ({
  id,
  value,
  onChange,
  invalid = false,
  disablePast = true,
}: EncoreDateTimePickerProps): JSX.Element => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const parsedValue = useMemo(() => parseLocalDateTime(value), [value]);
  const [isOpen, setIsOpen] = useState(false);
  const [referenceNowMs, setReferenceNowMs] = useState<number>(() => Date.now());

  const refDate = new Date(referenceNowMs);
  const todayStart = new Date(
    refDate.getFullYear(),
    refDate.getMonth(),
    refDate.getDate(),
    0,
    0,
    0,
    0,
  );

  const [viewYear, setViewYear] = useState(parsedValue?.year ?? refDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(parsedValue?.month ?? refDate.getMonth());

  const handleToggleOpen = (): void => {
    const nowMs = Date.now();
    setReferenceNowMs(nowMs);
    if (!isOpen) {
      const nowDate = new Date(nowMs);
      const anchor = parsedValue ?? {
        year: nowDate.getFullYear(),
        month: nowDate.getMonth(),
        day: nowDate.getDate(),
        hour24: nowDate.getHours(),
        minute: nowDate.getMinutes(),
      };
      setViewYear(anchor.year);
      setViewMonth(anchor.month);
    }
    setIsOpen((prev) => !prev);
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleOutsideClick = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const currentParts: ParsedLocalDateTime = parsedValue ?? {
    year: refDate.getFullYear(),
    month: refDate.getMonth(),
    day: refDate.getDate(),
    hour24: Math.min(23, refDate.getHours() + 1),
    minute: 0,
  };

  const { hour12: selectedHour12, period: selectedPeriod } = toHour12AndPeriod(currentParts.hour24);
  const isTodaySelected = isSameCalendarDay(todayStart, currentParts);

  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });

  const canGoPrevMonth =
    !disablePast ||
    viewYear > todayStart.getFullYear() ||
    (viewYear === todayStart.getFullYear() && viewMonth > todayStart.getMonth());

  const stepMonth = (delta: number): void => {
    const nextDate = new Date(viewYear, viewMonth + delta, 1);
    if (
      disablePast &&
      (nextDate.getFullYear() < todayStart.getFullYear() ||
        (nextDate.getFullYear() === todayStart.getFullYear() &&
          nextDate.getMonth() < todayStart.getMonth()))
    ) {
      return;
    }
    setViewYear(nextDate.getFullYear());
    setViewMonth(nextDate.getMonth());
  };

  const handleSelectDay = (day: number): void => {
    const dayDate = new Date(viewYear, viewMonth, day, 0, 0, 0, 0);
    if (disablePast && dayDate.getTime() < todayStart.getTime()) {
      return;
    }
    const updated = clampFutureTimeOnDate(
      viewYear,
      viewMonth,
      day,
      currentParts,
      referenceNowMs,
      disablePast,
    );
    onChange(formatLocalValue(updated));
  };

  const handleHourChange = (nextHour12: number): void => {
    const nextHour24 = toHour24(nextHour12, selectedPeriod);
    const candidate: ParsedLocalDateTime = { ...currentParts, hour24: nextHour24 };
    if (isTodaySelected && isTimeInPastAt(candidate, referenceNowMs, disablePast)) {
      const bumped = clampFutureTimeOnDate(
        candidate.year,
        candidate.month,
        candidate.day,
        candidate,
        referenceNowMs,
        disablePast,
      );
      onChange(formatLocalValue(bumped));
      return;
    }
    onChange(formatLocalValue(candidate));
  };

  const handleMinuteChange = (nextMinute: number): void => {
    const candidate: ParsedLocalDateTime = { ...currentParts, minute: nextMinute };
    if (isTodaySelected && isTimeInPastAt(candidate, referenceNowMs, disablePast)) {
      return;
    }
    onChange(formatLocalValue(candidate));
  };

  const handlePeriodChange = (nextPeriod: 'AM' | 'PM'): void => {
    const nextHour24 = toHour24(selectedHour12, nextPeriod);
    const candidate: ParsedLocalDateTime = { ...currentParts, hour24: nextHour24 };
    if (isTodaySelected && isTimeInPastAt(candidate, referenceNowMs, disablePast)) {
      const bumped = clampFutureTimeOnDate(
        candidate.year,
        candidate.month,
        candidate.day,
        candidate,
        referenceNowMs,
        disablePast,
      );
      onChange(formatLocalValue(bumped));
      return;
    }
    onChange(formatLocalValue(candidate));
  };

  const isAmDisabled =
    disablePast &&
    isTodaySelected &&
    new Date(currentParts.year, currentParts.month, currentParts.day, 11, 59, 0, 0).getTime() <=
      referenceNowMs;

  return (
    <div className="encore-dt-wrap" ref={containerRef}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="encore-focus encore-admin-in encore-dt-trigger"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-invalid={invalid}
        onClick={handleToggleOpen}
      >
        <span>{formatDisplayDateTime(value)}</span>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="18" rx="3" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      </button>

      {isOpen && (
        <div className="encore-dt-pop" role="dialog" aria-label="Choose date and time">
          <div className="encore-dt-head">
            <button
              type="button"
              className="encore-focus encore-dt-nav"
              aria-label="Previous month"
              disabled={!canGoPrevMonth}
              onClick={() => stepMonth(-1)}
            >
              ‹
            </button>
            <strong className="encore-dt-month">{monthLabel}</strong>
            <button
              type="button"
              className="encore-focus encore-dt-nav"
              aria-label="Next month"
              onClick={() => stepMonth(1)}
            >
              ›
            </button>
          </div>

          <div className="encore-dt-weekdays" aria-hidden="true">
            {WEEKDAYS.map((dayName) => (
              <span key={dayName}>{dayName}</span>
            ))}
          </div>

          <div className="encore-dt-grid">
            {Array.from({ length: firstWeekday }, (_, idx) => (
              <span key={`empty-${idx}`} aria-hidden="true" />
            ))}
            {Array.from({ length: daysInMonth }, (_, idx) => {
              const dayNum = idx + 1;
              const cellDate = new Date(viewYear, viewMonth, dayNum, 0, 0, 0, 0);
              const isPastDay = disablePast && cellDate.getTime() < todayStart.getTime();
              const isSelectedDay =
                parsedValue !== null &&
                parsedValue.year === viewYear &&
                parsedValue.month === viewMonth &&
                parsedValue.day === dayNum;
              const isToday = isSameCalendarDay(todayStart, {
                year: viewYear,
                month: viewMonth,
                day: dayNum,
              });
              const dayAriaLabel = cellDate.toLocaleDateString('en-IN', {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
              });

              return (
                <button
                  key={dayNum}
                  type="button"
                  disabled={isPastDay}
                  aria-disabled={isPastDay}
                  aria-pressed={isSelectedDay}
                  aria-label={dayAriaLabel}
                  className={[
                    'encore-focus',
                    'encore-dt-day',
                    isSelectedDay ? 'is-selected' : '',
                    isToday ? 'is-today' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => handleSelectDay(dayNum)}
                >
                  {dayNum}
                </button>
              );
            })}
          </div>

          <div className="encore-dt-time">
            <label className="encore-dt-time-field">
              <span>Hour</span>
              <select
                aria-label="Hour"
                className="encore-focus"
                value={selectedHour12}
                onChange={(e) => handleHourChange(Number.parseInt(e.target.value, 10))}
              >
                {HOURS_12.map((hr) => {
                  const candidateHour24 = toHour24(hr, selectedPeriod);
                  const maxPossibleTimeForHour = new Date(
                    currentParts.year,
                    currentParts.month,
                    currentParts.day,
                    candidateHour24,
                    59,
                    0,
                    0,
                  );
                  const hourDisabled =
                    disablePast &&
                    isTodaySelected &&
                    maxPossibleTimeForHour.getTime() <= referenceNowMs;
                  return (
                    <option key={hr} value={hr} disabled={hourDisabled}>
                      {pad2(hr)}
                    </option>
                  );
                })}
              </select>
            </label>

            <label className="encore-dt-time-field">
              <span>Minute</span>
              <select
                aria-label="Minute"
                className="encore-focus"
                value={currentParts.minute}
                onChange={(e) => handleMinuteChange(Number.parseInt(e.target.value, 10))}
              >
                {MINUTES.map((min) => {
                  const minDisabled =
                    disablePast &&
                    isTodaySelected &&
                    new Date(
                      currentParts.year,
                      currentParts.month,
                      currentParts.day,
                      currentParts.hour24,
                      min,
                      0,
                      0,
                    ).getTime() <= referenceNowMs;
                  return (
                    <option key={min} value={min} disabled={minDisabled}>
                      {pad2(min)}
                    </option>
                  );
                })}
              </select>
            </label>

            <div className="encore-dt-period" role="group" aria-label="Time period">
              <button
                type="button"
                className="encore-focus"
                disabled={isAmDisabled}
                aria-pressed={selectedPeriod === 'AM'}
                onClick={() => handlePeriodChange('AM')}
              >
                AM
              </button>
              <button
                type="button"
                className="encore-focus"
                aria-pressed={selectedPeriod === 'PM'}
                onClick={() => handlePeriodChange('PM')}
              >
                PM
              </button>
            </div>
          </div>

          <div className="encore-dt-foot">
            <button
              type="button"
              className="encore-focus encore-admin-btn is-sm"
              onClick={() => {
                setIsOpen(false);
                triggerRef.current?.focus();
              }}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
