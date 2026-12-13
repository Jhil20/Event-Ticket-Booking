import { useMemo, type JSX } from 'react';
import { buildSeatLayout } from '../utils/seatLayout';

export interface SeatMapProps {
  seed: string;
  seatsAvailable: number;
  selectedSeats: readonly string[];
  maxSelectable: number;
  onToggleSeat: (seatLabel: string) => void;
  disabled?: boolean;
}

/**
 * Interactive Encore seat map replicating the theatre seat grid from `Encore_ events (1).html`.
 * Selection drives the real ticket quantity submitted to `POST /api/events/:id/book`.
 */
export const SeatMap = ({
  seed,
  seatsAvailable,
  selectedSeats,
  maxSelectable,
  onToggleSeat,
  disabled = false,
}: SeatMapProps): JSX.Element => {
  const layout = useMemo(
    () => buildSeatLayout(seed, seatsAvailable, maxSelectable),
    [seed, seatsAvailable, maxSelectable],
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
                return (
                  <button
                    key={seat.label}
                    type="button"
                    className={`encore-s encore-focus${seat.aisleAfter ? ' is-aisle' : ''}`}
                    aria-pressed={isSelected}
                    aria-label={`Seat ${seat.label}${seat.taken ? ', taken' : isSelected ? ', selected' : ', free'}`}
                    disabled={seat.taken || disabled}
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
      </div>
    </div>
  );
};
