import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { App } from '../src/App';
import { ENCORE_CONTRAST_PAIRS, getContrastRatio } from '../src/styles/themeTokens';

describe('Group G — Accessibility', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('60. every form input has an accessible name', () => {
    const { unmount } = render(<App initialEntries={['/register']} />);
    expect(screen.getByLabelText(/email/i)).toHaveAccessibleName();
    expect(screen.getByLabelText('Password')).toHaveAccessibleName();
    unmount();

    render(<App initialEntries={['/login']} />);
    expect(screen.getByLabelText(/email/i)).toHaveAccessibleName();
    expect(screen.getByLabelText('Password')).toHaveAccessibleName();
  });

  it('61. field errors are linked with aria-describedby and aria-invalid="true"', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/register']} />);

    await user.click(screen.getByRole('button', { name: /create account/i }));

    const emailInput = screen.getByLabelText(/email/i);
    const passwordInput = screen.getByLabelText('Password');

    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true');

    const emailDescId = emailInput.getAttribute('aria-describedby') ?? '';
    const passwordDescId = passwordInput.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(emailDescId)).toHaveTextContent(/enter your email/i);
    expect(document.getElementById(passwordDescId)).toHaveTextContent(/choose a password/i);
  });

  it('62. form-level server error is announced via role="alert"', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/login']} />);

    await user.type(screen.getByLabelText(/email/i), 'unknown@example.com');
    await user.type(screen.getByLabelText('Password'), 'WrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/invalid email or password/i);
  });

  it('63. complete register and login flows work with keyboard only', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/register']} />);

    act(() => {
      screen.getByLabelText(/email/i).focus();
    });
    await user.keyboard('keyboard@example.com');
    await user.tab();
    expect(screen.getByLabelText('Password')).toHaveFocus();
    await user.keyboard('StrongPass123!{Enter}');

    expect(
      await screen.findByRole('heading', { level: 1, name: /welcome back/i }),
    ).toBeInTheDocument();

    act(() => {
      screen.getByLabelText(/email/i).focus();
    });
    await user.keyboard('user@example.com');
    await user.tab();
    expect(screen.getByLabelText('Password')).toHaveFocus();
    await user.keyboard('StrongPass123!{Enter}');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /log out/i })).toBeInTheDocument();
    });
  });

  it('64. jest-axe reports zero accessibility violations on Home, Register, Login, and Shell', async () => {
    for (const route of ['/', '/register', '/login']) {
      const { container, unmount } = render(<App initialEntries={[route]} />);
      const results = await axe(container);
      expect(results).toHaveNoViolations();
      unmount();
    }
  });

  it('65. Encore palette text and button colors meet WCAG AA contrast ratios', () => {
    for (const pair of ENCORE_CONTRAST_PAIRS) {
      const ratio = getContrastRatio(pair.foreground, pair.background);
      expect(ratio).toBeGreaterThanOrEqual(pair.minRatio);
    }
  });
});
