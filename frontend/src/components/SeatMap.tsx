import { useMemo, type JSX } from 'react';
import { buildSeatLayout } from '../utils/seatLayout';

export interface SeatMapProps {
  seatsAvailable: number;
  takenSeats: readonly string[];
  mySeats: readonly string[];
  selectedSeats: readonly string[];
  onToggleSeat: (seatLabel: string) => void;
  disabled?: boolean;
}

const seatAriaSuffix = (state: 'free' | 'taken' | 'mine', isSelected: boolean): string => {
  if (state === 'mine') return ', already booked by you';
  if (state === 'taken') return ', taken';
  if (isSelected) return ', selected';
  return ', free';
};

/**
 * Interactive Encore seat map driven by live backend occupancy.
 * Selection drives the exact seats submitted to POST /api/events/:id/book.
 */
export const SeatMap = ({
  seatsAvailable,
  takenSeats,
  mySeats,
  selectedSeats,
  onToggleSeat,
  disabled = false,
}: SeatMapProps): JSX.Element => {
  const capacity = seatsAvailable + takenSeats.length + mySeats.length;
  const layout = useMemo(
    () => buildSeatLayout(capacity, takenSeats, mySeats),
    [capacity, takenSeats, mySeats],
  );

  const selectedSet = useMemo(() => new Set(selectedSeats), [selectedSeats]);
  const gapPx = layout.cols >= 12 ? 3 : layout.cols >= 10 ? 4 : 5;

  return (
    <div>
      <p className="encore-vt">
        {layout.tierLabel}: {layout.rows.length} rows of {layout.cols} seats preview
      </p>
      <div className="encore-sw">
        <div
          role="group"
          aria-label="Seat map"
          style={{
            minWidth: `${layout.cols * 24 + 44}px`,
            ['--g' as string]: `${gapPx}px`,
          }}
        >
          {layout.rows.map((row) => (
            <div className="encore-sr" key={row.rowLabel}>
              <em>{row.rowLabel}</em>
              {row.seats.map((seat) => {
                const isSelected = selectedSet.has(seat.label);
                const isOccupied = seat.state === 'taken' || seat.state === 'mine';
                const className = [
                  'encore-s',
                  'encore-focus',
                  seat.aisleAfter ? 'is-aisle' : '',
                  seat.state === 'mine' ? 'is-mine' : '',
                ]
                  .filter((part) => part.length > 0)
                  .join(' ');

                return (
                  <button
                    key={seat.label}
                    type="button"
                    className={className}
                    aria-pressed={isSelected}
                    aria-label={`Seat ${seat.label}${seatAriaSuffix(seat.state, isSelected)}`}
                    disabled={isOccupied || disabled}
                    onClick={() => onToggleSeat(seat.label)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="encore-lg">
        <span>
          <i aria-hidden="true" />
          Free
        </span>
        <span>
          <i
            style={{ background: 'var(--c, var(--acc))', borderColor: 'var(--c, var(--acc))' }}
            aria-hidden="true"
          />
          Yours now
        </span>
        <span>
          <i
            style={{
              background: 'color-mix(in srgb, var(--mut) 35%, transparent)',
              borderColor: 'transparent',
            }}
            aria-hidden="true"
          />
          Taken
        </span>
        <span>
          <i style={{ background: 'var(--ok)', borderColor: 'var(--ok)' }} aria-hidden="true" />
          Already booked by you
        </span>
      </div>
    </div>
  );
};
