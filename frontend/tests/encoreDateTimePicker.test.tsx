import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe, toHaveNoViolations } from 'jest-axe';
import { useState } from 'react';
import { EncoreDateTimePicker } from '../src/components/EncoreDateTimePicker';

expect.extend(toHaveNoViolations);

const PickerHarness = ({ initialValue = '2027-06-15T19:30' }: { initialValue?: string }) => {
  const [value, setValue] = useState(initialValue);
  return (
    <div>
      <label htmlFor="dt-input">Date and time</label>
      <EncoreDateTimePicker id="dt-input" value={value} onChange={setValue} />
      <output data-testid="dt-value">{value}</output>
    </div>
  );
};

describe('EncoreDateTimePicker', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date(2026, 11, 13, 14, 20, 0, 0),
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'nextTick',
        'queueMicrotask',
        'performance',
      ],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('opens custom dark-theatre popover, selects a future date/time, and passes axe accessibility', async () => {
    const user = userEvent.setup();
    const { container } = render(<PickerHarness initialValue="2026-12-20T19:30" />);

    const trigger = screen.getByRole('button', { name: /date and time/i });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: /choose date and time/i })).toBeInTheDocument();

    // Past day in current month (e.g. 12 Dec 2026) must be disabled
    const pastDay = screen.getByRole('button', { name: /12 december 2026/i });
    expect(pastDay).toBeDisabled();

    // Previous month button must be disabled in current month (Dec 2026)
    expect(screen.getByRole('button', { name: /previous month/i })).toBeDisabled();

    // Future day (25 Dec 2026) is enabled and selectable
    const futureDay = screen.getByRole('button', { name: /25 december 2026/i });
    expect(futureDay).toBeEnabled();
    await user.click(futureDay);

    await user.selectOptions(screen.getByLabelText(/hour/i), '9');
    await user.selectOptions(screen.getByLabelText(/minute/i), '45');
    await user.click(screen.getByRole('button', { name: /^pm$/i }));

    expect(screen.getByTestId('dt-value')).toHaveTextContent('2026-12-25T21:45');

    const results = await axe(container);
    expect(results).toHaveNoViolations();

    await user.click(screen.getByRole('button', { name: /^done$/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('disables past times when today is selected and auto-advances expired times', async () => {
    const user = userEvent.setup();
    render(<PickerHarness initialValue="2026-12-20T09:15" />);

    await user.click(screen.getByRole('button', { name: /date and time/i }));
    await user.click(screen.getByRole('button', { name: /13 december 2026/i }));

    // Current time is 14:20 -> 09:15 AM is in the past, so selecting today bumps to > 14:20
    const nextValue = screen.getByTestId('dt-value').textContent ?? '';
    expect(nextValue.startsWith('2026-12-13T')).toBe(true);
    const [, timePart = ''] = nextValue.split('T');
    expect(timePart > '14:20').toBe(true);

    // AM toggle must be disabled on Dec 13 after noon
    expect(screen.getByRole('button', { name: /^am$/i })).toBeDisabled();
  });
});
