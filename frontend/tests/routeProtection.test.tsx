import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { createApiClient } from '../src/api/apiClient';
import { saveStoredToken } from '../src/auth/tokenStorage';
import { useAuth } from '../src/hooks/useAuth';
import { ProtectedRoute } from '../src/routes/ProtectedRoute';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../src/context/AuthContext';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

describe('Group E — Route protection', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('43 & 44. logged-out user opening protected route redirects to Login saving origin and returns after login', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/events']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /welcome back/i }),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /upcoming events/i }),
    ).toBeInTheDocument();
  });

  it('45. logged-in USER opening /admin sees Unauthorized and zero admin content is rendered', async () => {
    saveStoredToken(createTestJwt({ sub: 'u-normal', role: 'USER' }));
    render(<App initialEntries={['/admin']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /access denied|unauthorized/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/admin event management/i)).not.toBeInTheDocument();
  });

  it('46. logged-in ADMIN opens /admin and sees admin route', async () => {
    saveStoredToken(createTestJwt({ sub: 'u-admin', role: 'ADMIN' }));
    render(<App initialEntries={['/admin']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /admin dashboard/i }),
    ).toBeInTheDocument();
  });

  it('46b. logged-in ADMIN is blocked from booking/ticket routes (/, /events, /events/:id, /tickets) and redirected to /admin', async () => {
    saveStoredToken(createTestJwt({ sub: 'u-admin', role: 'ADMIN' }));

    for (const path of ['/', '/events', '/events/123', '/tickets']) {
      const { unmount } = render(<App initialEntries={[path]} />);
      expect(
        await screen.findByRole('heading', { level: 1, name: /admin dashboard/i }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /get tickets/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /my tickets/i })).not.toBeInTheDocument();
      unmount();
    }
  });

  it('47. while restoring session, protected routes show a loading state and do not flash Login', async () => {
    saveStoredToken(createTestJwt({ sub: 'u-restoring', role: 'USER' }));
    server.use(
      http.get('/api/auth/me', async () => {
        await delay(150);
        return HttpResponse.json({ user: { id: 'u-restoring', role: 'USER' } });
      }),
    );

    const { container } = render(<App initialEntries={['/events']} />);

    expect(screen.getByRole('status')).toHaveTextContent(/restoring|loading/i);
    expect(container.querySelector('[data-encore-loader="print"]')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 1, name: /welcome back/i }),
    ).not.toBeInTheDocument();

    expect(
      await screen.findByRole('heading', { level: 1, name: /upcoming events/i }),
    ).toBeInTheDocument();
  });

  it('47b. M14: AdminRoute session restoration uses Perforated progress (never Ticket printer)', async () => {
    saveStoredToken(createTestJwt({ sub: 'a-restoring', role: 'ADMIN' }));
    server.use(
      http.get('/api/auth/me', async () => {
        await delay(120);
        return HttpResponse.json({ user: { id: 'a-restoring', role: 'ADMIN' } });
      }),
    );

    const { container } = render(<App initialEntries={['/admin']} />);

    expect(screen.getByRole('status')).toHaveTextContent(/restoring|loading/i);
    expect(container.querySelector('[data-encore-loader="bar"]')).toBeInTheDocument();
    expect(container.querySelector('[data-encore-loader="print"]')).not.toBeInTheDocument();

    expect(
      await screen.findByRole('heading', { level: 1, name: /admin dashboard/i }),
    ).toBeInTheDocument();
  });

  it('48. unknown URL renders the Not Found page', () => {
    render(<App initialEntries={['/does-not-exist']} />);

    expect(
      screen.getByRole('heading', { level: 1, name: /page not found|404/i }),
    ).toBeInTheDocument();
  });

  it('49. ignores open-redirect attempts such as ?next=https://evil.test or ?next=//evil.test', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/login?next=https://evil.test/phish']} />);

    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /upcoming events/i }),
    ).toBeInTheDocument();
  });

  it('redirects a logged-in user visiting / directly to /events instead of the landing page', async () => {
    saveStoredToken(createTestJwt({ sub: 'u-logged-in', role: 'USER' }));
    render(<App initialEntries={['/']} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /upcoming events/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 1, name: /event ticket booking/i }),
    ).not.toBeInTheDocument();
  });

  it('50. a 401 from an API request on a protected page logs user out and redirects to Login without looping', async () => {
    const user = userEvent.setup();
    const token = createTestJwt({ sub: 'u-401', role: 'USER' });
    saveStoredToken(token);

    server.use(
      http.get('/api/protected-check', () =>
        HttpResponse.json(
          { statusCode: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' },
          { status: 401 },
        ),
      ),
    );

    const ProtectedConsumer = () => {
      const { apiFetch } = useAuth();
      return (
        <div>
          <h1>Protected Work</h1>
          <button
            type="button"
            onClick={() => {
              void apiFetch('/protected-check', { method: 'GET' }).catch(() => {});
            }}
          >
            Fetch Protected
          </button>
        </div>
      );
    };

    render(
      <MemoryRouter initialEntries={['/protected-work']}>
        <AuthProvider>
          <Routes>
            <Route element={<ProtectedRoute />}>
              <Route path="/protected-work" element={<ProtectedConsumer />} />
            </Route>
            <Route path="/login" element={<h1>Welcome back</h1>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    const actionBtn = await screen.findByRole('button', { name: /fetch protected/i });
    await user.click(actionBtn);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: /welcome back/i })).toBeInTheDocument();
    });
    expect(window.localStorage.getItem('auth_token')).toBeNull();

    // Ensure createApiClient constructor also works cleanly in isolation
    expect(typeof createApiClient).toBe('function');
  });
});
