export type SeatOccupancyState = 'free' | 'taken' | 'mine';

export interface SeatCell {
  label: string;
  state: SeatOccupancyState;
  aisleAfter: boolean;
}

export interface SeatRow {
  rowLabel: string;
  seats: SeatCell[];
}

export interface SeatLayout {
  rows: SeatRow[];
  cols: number;
  tierLabel: string;
  freeSeatLabels: string[];
}

const getAisleIndices = (cols: number): number[] => {
  if (cols >= 12) return [Math.floor(cols / 3) - 1, Math.floor((2 * cols) / 3) - 1];
  if (cols >= 8) return [Math.floor(cols / 2) - 1];
  return [];
};

/**
 * Builds a clean theatre seat grid sized from total event capacity.
 * Taken and already-booked-by-you seats come strictly from backend occupancy arrays.
 */
export const buildSeatLayout = (
  capacity: number,
  takenSeats: readonly string[] = [],
  mySeats: readonly string[] = [],
): SeatLayout => {
  const safeCapacity = Math.max(0, capacity);
  const cols =
    safeCapacity > 120
      ? 12
      : safeCapacity > 40
        ? 10
        : safeCapacity >= 8
          ? 8
          : Math.max(4, safeCapacity || 4);
  const visualCapacity =
    safeCapacity <= 0
      ? 24
      : Math.min(96, Math.max(cols * 2, Math.ceil(Math.min(safeCapacity, 72) / cols) * cols));
  const rowCount = Math.ceil(visualCapacity / cols);
  const tierLabel =
    safeCapacity > 200 ? 'Large venue' : safeCapacity > 60 ? 'Mid-size venue' : 'Intimate venue';

  const aisleIndices = getAisleIndices(cols);
  const takenSet = new Set(takenSeats.map((seat) => seat.toUpperCase()));
  const mySet = new Set(mySeats.map((seat) => seat.toUpperCase()));

  const rows: SeatRow[] = [];
  const freeSeatLabels: string[] = [];

  for (let r = 0; r < rowCount; r += 1) {
    const rowLabel = String.fromCharCode(65 + r);
    const seats: SeatCell[] = [];
    for (let c = 0; c < cols; c += 1) {
      const label = `${rowLabel}${c + 1}`;
      const state: SeatOccupancyState = mySet.has(label)
        ? 'mine'
        : takenSet.has(label)
          ? 'taken'
          : 'free';
      if (state === 'free') {
        freeSeatLabels.push(label);
      }
      seats.push({
        label,
        state,
        aisleAfter: aisleIndices.includes(c),
      });
    }
    rows.push({ rowLabel, seats });
  }

  return { rows, cols, tierLabel, freeSeatLabels };
};
