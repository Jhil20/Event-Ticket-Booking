import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AUTH_TOKEN_STORAGE_KEY, getStoredToken, saveStoredToken } from '../src/auth/tokenStorage';
import { AuthProvider } from '../src/context/AuthContext';
import { useAuth } from '../src/hooks/useAuth';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

const AuthProbe = () => {
  const { user, status, isLoading, login, logout } = useAuth();

  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="user">{user ? JSON.stringify(user) : 'null'}</span>
      <button
        type="button"
        onClick={() => {
          void login({ email: 'user@example.com', password: 'StrongPass123!' });
        }}
      >
        Trigger Login
      </button>
      <button
        type="button"
        onClick={() => {
          void logout();
        }}
      >
        Trigger Logout
      </button>
    </div>
  );
};

const renderWithAuth = () =>
  render(
    <MemoryRouter initialEntries={['/probe']}>
      <AuthProvider>
        <Routes>
          <Route path="/probe" element={<AuthProbe />} />
          <Route path="/login" element={<h1>Login Screen</h1>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );

describe('Group B — Auth state and session', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('11. initial state with no stored token is logged out', () => {
    renderWithAuth();

    expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated');
    expect(screen.getByTestId('user')).toHaveTextContent('null');
  });

  it('12. valid stored token restores logged-in state after reload (remount)', async () => {
    const token = createTestJwt({ sub: 'user-id-12', role: 'USER' });
    saveStoredToken(token);

    const firstRender = renderWithAuth();
    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    });
    expect(screen.getByTestId('user')).toHaveTextContent('user-id-12');
    firstRender.unmount();

    renderWithAuth();
    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    });
    expect(screen.getByTestId('user')).toHaveTextContent('USER');
  });

  it('13. expired stored token is cleared and the user is logged out', async () => {
    const expiredToken = createTestJwt({
      sub: 'user-id-expired',
      role: 'USER',
      iat: Math.floor(Date.now() / 1000) - 7200,
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    saveStoredToken(expiredToken);

    let meCalled = false;
    server.use(
      http.get('/api/auth/me', () => {
        meCalled = true;
        return HttpResponse.json({ user: { id: 'should-not-happen', role: 'USER' } });
      }),
    );

    renderWithAuth();

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated');
    });
    expect(getStoredToken()).toBeNull();
    expect(meCalled).toBe(false);
  });

  it('14. malformed or tampered stored token is cleared and does not crash', async () => {
    saveStoredToken('not.a-valid-base64url.jwt');

    renderWithAuth();

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated');
    });
    expect(getStoredToken()).toBeNull();
  });

  it('15. login stores the token in localStorage and sets the user', async () => {
    const user = userEvent.setup();
    renderWithAuth();

    await user.click(screen.getByRole('button', { name: /trigger login/i }));

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    });
    expect(getStoredToken()).not.toBeNull();
    expect(screen.getByTestId('user')).toHaveTextContent('user@example.com');
  });

  it('16. logout clears the token and user and redirects to Login', async () => {
    const user = userEvent.setup();
    renderWithAuth();

    await user.click(screen.getByRole('button', { name: /trigger login/i }));
    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    });

    await user.click(screen.getByRole('button', { name: /trigger logout/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: /login screen/i })).toBeInTheDocument();
    });
    expect(getStoredToken()).toBeNull();
  });

  it('17. logout in one tab logs out other tabs via storage event', async () => {
    const token = createTestJwt({ sub: 'user-id-tab', role: 'USER' });
    saveStoredToken(token);

    renderWithAuth();
    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    });

    act(() => {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: AUTH_TOKEN_STORAGE_KEY,
          oldValue: token,
          newValue: null,
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated');
    });
    expect(screen.getByTestId('user')).toHaveTextContent('null');
  });

  it('18. user object never contains password or passwordHash', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/api/auth/login', () =>
        HttpResponse.json({
          token: createTestJwt({ sub: 'u-safe', role: 'USER' }),
          user: {
            id: 'u-safe',
            email: 'user@example.com',
            role: 'USER',
            password: 'leaked-password',
            passwordHash: '$2b$10$leakedhash',
          },
        }),
      ),
    );

    renderWithAuth();
    await user.click(screen.getByRole('button', { name: /trigger login/i }));

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    });

    const userText = screen.getByTestId('user').textContent ?? '';
    expect(userText).not.toContain('password');
    expect(userText).not.toContain('passwordHash');
    expect(userText).not.toContain('$2b$10$');
  });

  it('19. role and email come from the server response, not from anything typed into a form', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/api/auth/login', () =>
        HttpResponse.json({
          token: createTestJwt({ sub: 'server-id', role: 'ADMIN' }),
          user: {
            id: 'server-id',
            email: 'server-canonical@example.com',
            role: 'ADMIN',
            createdAt: '2026-12-12T10:00:00.000Z',
          },
        }),
      ),
    );

    renderWithAuth();
    await user.click(screen.getByRole('button', { name: /trigger login/i }));

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    });
    expect(screen.getByTestId('user')).toHaveTextContent('server-canonical@example.com');
    expect(screen.getByTestId('user')).toHaveTextContent('ADMIN');
    expect(screen.getByTestId('user')).not.toHaveTextContent('user@example.com');
  });
});
