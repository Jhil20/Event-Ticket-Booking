import { createSeededRandom } from './categoryTheme';

export interface SeatCell {
  label: string;
  taken: boolean;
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
 * Generates a deterministic Encore theatre seat layout sized to match the event availability.
 * Guarantees at least `Math.min(maxSelectable, seatsAvailable)` selectable free seats.
 */
export const buildSeatLayout = (
  seed: string,
  seatsAvailable: number,
  maxSelectable: number,
): SeatLayout => {
  const safeAvailable = Math.max(0, seatsAvailable);
  const cols =
    safeAvailable > 120
      ? 12
      : safeAvailable > 40
        ? 10
        : safeAvailable >= 8
          ? 8
          : Math.max(4, safeAvailable);
  const visualCapacity =
    safeAvailable <= 0
      ? 24
      : Math.min(96, Math.max(cols * 2, Math.ceil(Math.min(safeAvailable, 72) / cols) * cols));
  const rowCount = Math.ceil(visualCapacity / cols);
  const tierLabel =
    safeAvailable > 200 ? 'Large venue' : safeAvailable > 60 ? 'Mid-size venue' : 'Intimate venue';

  const rand = createSeededRandom(seed);
  const aisleIndices = getAisleIndices(cols);

  const allLabels: string[] = [];
  for (let r = 0; r < rowCount; r += 1) {
    const rowLabel = String.fromCharCode(65 + r);
    for (let c = 0; c < cols; c += 1) {
      allLabels.push(`${rowLabel}${c + 1}`);
    }
  }

  const targetFreeCount = Math.min(
    allLabels.length,
    safeAvailable <= 0
      ? 0
      : Math.max(
          Math.min(maxSelectable, safeAvailable),
          Math.min(safeAvailable, Math.round(allLabels.length * 0.65)),
        ),
  );

  const takenSet = new Set<string>();
  const targetTakenCount = allLabels.length - targetFreeCount;
  if (targetTakenCount > 0) {
    const shuffled = [...allLabels].sort(() => rand() - 0.5);
    for (let i = 0; i < targetTakenCount; i += 1) {
      const label = shuffled[i];
      if (label) takenSet.add(label);
    }
  }

  const rows: SeatRow[] = [];
  const freeSeatLabels: string[] = [];

  for (let r = 0; r < rowCount; r += 1) {
    const rowLabel = String.fromCharCode(65 + r);
    const seats: SeatCell[] = [];
    for (let c = 0; c < cols; c += 1) {
      const label = `${rowLabel}${c + 1}`;
      const taken = takenSet.has(label);
      if (!taken) {
        freeSeatLabels.push(label);
      }
      seats.push({
        label,
        taken,
        aisleAfter: aisleIndices.includes(c),
      });
    }
    rows.push({ rowLabel, seats });
  }

  return { rows, cols, tierLabel, freeSeatLabels };
};
