import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SeatMap } from '../src/components/SeatMap';

describe('SeatMap (M11 real occupancy)', () => {
  it('renders free, selected, taken, and already-booked-by-you seats from backend data', async () => {
    const onToggleSeat = jest.fn();
    const user = userEvent.setup();

    render(
      <SeatMap
        seatsAvailable={6}
        takenSeats={['A3']}
        mySeats={['A1']}
        selectedSeats={['A2']}
        onToggleSeat={onToggleSeat}
      />,
    );

    expect(screen.getByRole('button', { name: /seat a1, already booked by you/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /seat a3, taken/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /seat a2, selected/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const freeSeat = screen.getByRole('button', { name: /seat a4, free/i });
    expect(freeSeat).toBeEnabled();
    await user.click(freeSeat);
    expect(onToggleSeat).toHaveBeenCalledWith('A4');

    expect(screen.getByText(/already booked by you/i)).toBeInTheDocument();
  });
});
