import { useMemo, type JSX } from 'react';
import { buildExplicitSeatGrid, buildSeatLayout } from '../utils/seatLayout';

export interface SeatMapProps {
  seatsAvailable: number;
  takenSeats: readonly string[];
  mySeats: readonly string[];
  selectedSeats: readonly string[];
  onToggleSeat: (seatLabel: string) => void;
  disabled?: boolean;
  legendMode?: 'customer' | 'admin';
  gridRows?: number;
  gridCols?: number;
}

const seatAriaSuffix = (
  state: 'free' | 'taken' | 'mine',
  isSelected: boolean,
  isAdmin: boolean,
): string => {
  if (isAdmin && state !== 'free') return ', booked';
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
  legendMode = 'customer',
  gridRows,
  gridCols,
}: SeatMapProps): JSX.Element => {
  const isAdmin = legendMode === 'admin';
  const capacity = seatsAvailable + takenSeats.length + mySeats.length;
  const layout = useMemo(() => {
    if (gridRows !== undefined && gridCols !== undefined) {
      return buildExplicitSeatGrid(gridRows, gridCols, takenSeats, mySeats);
    }
    return buildSeatLayout(capacity, takenSeats, mySeats);
  }, [capacity, gridCols, gridRows, mySeats, takenSeats]);

  const selectedSet = useMemo(() => new Set(selectedSeats), [selectedSeats]);
  const gapPx = layout.cols >= 20 ? 2 : layout.cols >= 12 ? 3 : layout.cols >= 10 ? 4 : 5;
  const hasExplicitGrid = gridRows !== undefined && gridCols !== undefined;

  return (
    <div>
      <p className="encore-vt">
        {hasExplicitGrid
          ? `${layout.tierLabel}: ${layout.rows.length} rows of ${layout.cols} seats, ${layout.rows.length * layout.cols} seats in total`
          : `${layout.tierLabel}: ${layout.rows.length} rows of ${layout.cols} seats preview`}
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
                  isAdmin && isOccupied ? 'is-booked' : seat.state === 'mine' ? 'is-mine' : '',
                ]
                  .filter((part) => part.length > 0)
                  .join(' ');

                return (
                  <button
                    key={seat.label}
                    type="button"
                    className={className}
                    aria-pressed={isSelected}
                    aria-label={`Seat ${seat.label}${seatAriaSuffix(seat.state, isSelected, isAdmin)}`}
                    disabled={isOccupied || disabled}
                    onClick={() => onToggleSeat(seat.label)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {isAdmin ? (
        <div className="encore-lg">
          <span>
            <i aria-hidden="true" />
            Free
          </span>
          <span>
            <i style={{ background: 'var(--ok)', borderColor: 'var(--ok)' }} aria-hidden="true" />
            Booked
          </span>
        </div>
      ) : (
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
      )}
    </div>
  );
};
