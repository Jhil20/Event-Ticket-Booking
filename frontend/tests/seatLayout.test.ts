import { buildSeatLayout } from '../src/utils/seatLayout';

describe('buildSeatLayout (M11 real occupancy)', () => {
  it('sizes the grid from total capacity and marks only backend taken/my seats', () => {
    const layout = buildSeatLayout(10, ['A3', 'B1'], ['A1']);

    expect(layout.rows.length).toBeGreaterThan(0);
    expect(layout.cols).toBeGreaterThanOrEqual(4);

    const byLabel = new Map(
      layout.rows.flatMap((row) => row.seats.map((seat) => [seat.label, seat] as const)),
    );

    expect(byLabel.get('A1')?.state).toBe('mine');
    expect(byLabel.get('A3')?.state).toBe('taken');
    expect(byLabel.get('B1')?.state).toBe('taken');
    expect(byLabel.get('A2')?.state).toBe('free');

    expect(layout.freeSeatLabels).toContain('A2');
    expect(layout.freeSeatLabels).not.toContain('A1');
    expect(layout.freeSeatLabels).not.toContain('A3');
    expect(layout.freeSeatLabels).not.toContain('B1');
  });

  it('does not invent random taken seats when occupancy arrays are empty', () => {
    const layout = buildSeatLayout(8, [], []);
    const allSeats = layout.rows.flatMap((row) => row.seats);
    expect(allSeats.every((seat) => seat.state === 'free')).toBe(true);
    expect(layout.freeSeatLabels).toHaveLength(allSeats.length);
  });
});
