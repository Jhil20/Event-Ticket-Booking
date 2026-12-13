import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { getStoredToken, saveStoredToken } from '../src/auth/tokenStorage';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

const renderLogin = (path = '/login') => render(<App initialEntries={[path]} />);

describe('Group D — Login form', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('33. renders Email and Password fields with accessible labels', () => {
    renderLogin();

    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });

  it('34. empty fields show errors and send no request', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    server.use(
      http.post('/api/auth/login', () => {
        requestCount += 1;
        return HttpResponse.json({ token: 'x', user: {} });
      }),
    );

    renderLogin();
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    expect(screen.getByText(/enter your email address/i)).toBeInTheDocument();
    expect(screen.getByText(/enter your password/i)).toBeInTheDocument();
    expect(requestCount).toBe(0);
  });

  it('35. valid input sends strictly email and password', async () => {
    const user = userEvent.setup();
    let sentBody: Record<string, unknown> | null = null;
    server.use(
      http.post('/api/auth/login', async ({ request }) => {
        const parsed: unknown = await request.json();
        sentBody = parsed as Record<string, unknown>;
        return HttpResponse.json({
          token: createTestJwt({ sub: 'u1', role: 'USER' }),
          user: {
            id: 'u1',
            email: 'user@example.com',
            role: 'USER',
            createdAt: '2026-12-12T10:00:00.000Z',
          },
        });
      }),
    );

    renderLogin();
    await user.type(screen.getByLabelText(/email/i), '  user@example.com  ');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    await waitFor(() => {
      expect(sentBody).toEqual({
        email: 'user@example.com',
        password: 'StrongPass123!',
      });
    });
  });

  it('36 & 37. wrong email and wrong password show the exact same generic message without saying which failed', async () => {
    const user = userEvent.setup();
    const { unmount } = renderLogin();

    await user.type(screen.getByLabelText(/email/i), 'unknown@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    const wrongEmailAlert = await screen.findByRole('alert');
    const wrongEmailMessage = wrongEmailAlert.textContent ?? '';
    expect(wrongEmailMessage).toMatch(/invalid email or password/i);
    expect(wrongEmailMessage).not.toMatch(/email not found|wrong password only/i);

    unmount();
    renderLogin();

    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'WrongPassword99!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    const wrongPasswordAlert = await screen.findByRole('alert');
    expect(wrongPasswordAlert.textContent).toBe(wrongEmailMessage);
  });

  it('38. submit is disabled during request and double click sends only once', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    server.use(
      http.post('/api/auth/login', async () => {
        requestCount += 1;
        await delay(120);
        return HttpResponse.json({
          token: createTestJwt({ sub: 'u1', role: 'USER' }),
          user: {
            id: 'u1',
            email: 'user@example.com',
            role: 'USER',
            createdAt: '2026-12-12T10:00:00.000Z',
          },
        });
      }),
    );

    renderLogin();
    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');

    const submitButton = screen.getByRole('button', { name: /^log in$/i });
    await user.dblClick(submitButton);

    const busyBtn = screen.getByRole('button', { name: /logging in/i });
    expect(busyBtn).toBeDisabled();
    expect(busyBtn).toHaveClass('encore-btn-ticket', 'is-busy');

    await waitFor(() => {
      expect(requestCount).toBe(1);
    });
  });

  it('39. success stores session and redirects to remembered ?next= target or Home', async () => {
    const user = userEvent.setup();
    renderLogin('/login?next=%2Fevents');

    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /upcoming events/i }),
    ).toBeInTheDocument();
    expect(getStoredToken()).not.toBeNull();
  });

  it('40. network failure shows a retry-friendly message', async () => {
    const user = userEvent.setup();
    server.use(http.post('/api/auth/login', () => HttpResponse.error()));

    renderLogin();
    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/connection|network|try again/i);
  });

  it('41. password is not kept in state after the request ends', async () => {
    const user = userEvent.setup();
    renderLogin();

    const passwordInput = screen.getByLabelText('Password');
    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(passwordInput, 'WrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    await screen.findByRole('alert');
    expect(passwordInput).toHaveValue('');
  });

  it('42. a logged-in user opening /login is redirected away', async () => {
    saveStoredToken(createTestJwt({ sub: 'u1', role: 'USER' }));
    renderLogin('/login');

    expect(
      await screen.findByRole('heading', { level: 1, name: /upcoming events/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 1, name: /welcome back/i }),
    ).not.toBeInTheDocument();
  });

  it('42b. logging in as ADMIN redirects to /admin (not /events)', async () => {
    server.use(
      http.post('/api/auth/login', () =>
        HttpResponse.json({
          token: createTestJwt({ sub: 'a1', role: 'ADMIN' }),
          user: {
            id: 'a1',
            email: 'admin@example.com',
            role: 'ADMIN',
            createdAt: '2026-12-12T10:00:00.000Z',
          },
        }),
      ),
    );

    const user = userEvent.setup();
    renderLogin('/login');

    await user.type(screen.getByLabelText(/email/i), 'admin@example.com');
    await user.type(screen.getByLabelText('Password'), 'AdminPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /admin dashboard/i }),
    ).toBeInTheDocument();
  });
});
