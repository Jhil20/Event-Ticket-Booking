import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { getStoredToken } from '../src/auth/tokenStorage';
import { server } from './mocks/server';

const renderRegister = () => render(<App initialEntries={['/register']} />);

describe('Group C — Register form', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('20. renders Email and Password fields with accessible labels', () => {
    renderRegister();

    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });

  it('21. empty email shows an error and sends no request', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    server.use(
      http.post('/api/auth/register', () => {
        requestCount += 1;
        return HttpResponse.json({ user: {} }, { status: 201 });
      }),
    );

    renderRegister();
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(screen.getByText(/enter your email address/i)).toBeInTheDocument();
    expect(requestCount).toBe(0);
  });

  it('22. invalid email format shows an error and sends no request', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    server.use(
      http.post('/api/auth/register', () => {
        requestCount += 1;
        return HttpResponse.json({ user: {} }, { status: 201 });
      }),
    );

    renderRegister();
    await user.type(screen.getByLabelText(/email/i), 'not-an-email');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(screen.getByText(/email doesn’t look right|valid email/i)).toBeInTheDocument();
    expect(requestCount).toBe(0);
  });

  it('23. password shorter than 8 characters shows an error and sends no request', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    server.use(
      http.post('/api/auth/register', () => {
        requestCount += 1;
        return HttpResponse.json({ user: {} }, { status: 201 });
      }),
    );

    renderRegister();
    await user.type(screen.getByLabelText(/email/i), 'alice@example.com');
    await user.type(screen.getByLabelText('Password'), 'Ab1!xyz');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument();
    expect(requestCount).toBe(0);
  });

  it('24. password longer than 72 UTF-8 bytes shows an error (multi-byte character case)', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    server.use(
      http.post('/api/auth/register', () => {
        requestCount += 1;
        return HttpResponse.json({ user: {} }, { status: 201 });
      }),
    );

    renderRegister();
    // 18 four-byte emoji (72 bytes) + 'Aa1!' (4 bytes) = 76 UTF-8 bytes while length is only 40 code units
    const overlongMultibytePassword = `${'😀'.repeat(18)}Aa1!`;
    await user.type(screen.getByLabelText(/email/i), 'alice@example.com');
    await user.type(screen.getByLabelText('Password'), overlongMultibytePassword);
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(screen.getByText(/72 bytes/i)).toBeInTheDocument();
    expect(requestCount).toBe(0);
  });

  it('25. trims email before sending', async () => {
    const user = userEvent.setup();
    let sentBody: unknown = null;
    server.use(
      http.post('/api/auth/register', async ({ request }) => {
        sentBody = await request.json();
        return HttpResponse.json(
          {
            user: {
              id: 'u1',
              email: 'alice@example.com',
              role: 'USER',
              createdAt: '2026-12-12T10:00:00.000Z',
            },
          },
          { status: 201 },
        );
      }),
    );

    renderRegister();
    await user.type(screen.getByLabelText(/email/i), '   alice@example.com   ');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(sentBody).toEqual({
        email: 'alice@example.com',
        password: 'StrongPass123!',
      });
    });
  });

  it('26. valid input sends exactly the fields the backend expects and no role field', async () => {
    const user = userEvent.setup();
    let sentRecord: Record<string, unknown> | null = null;
    server.use(
      http.post('/api/auth/register', async ({ request }) => {
        const parsed: unknown = await request.json();
        sentRecord = parsed as Record<string, unknown>;
        return HttpResponse.json(
          {
            user: {
              id: 'u1',
              email: 'alice@example.com',
              role: 'USER',
              createdAt: '2026-12-12T10:00:00.000Z',
            },
          },
          { status: 201 },
        );
      }),
    );

    renderRegister();
    await user.type(screen.getByLabelText(/email/i), 'alice@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(sentRecord).not.toBeNull();
    });
    expect(Object.keys(sentRecord ?? {}).sort()).toEqual(['email', 'password']);
    expect(sentRecord).not.toHaveProperty('role');
  });

  it('27. submit button is disabled and shows progress while running; double click sends one request', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    server.use(
      http.post('/api/auth/register', async () => {
        requestCount += 1;
        await delay(120);
        return HttpResponse.json(
          {
            user: {
              id: 'u1',
              email: 'alice@example.com',
              role: 'USER',
              createdAt: '2026-12-12T10:00:00.000Z',
            },
          },
          { status: 201 },
        );
      }),
    );

    renderRegister();
    await user.type(screen.getByLabelText(/email/i), 'alice@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');

    const submitButton = screen.getByRole('button', { name: /create account/i });
    await user.dblClick(submitButton);

    expect(screen.getByRole('button', { name: /creating account/i })).toBeDisabled();

    await waitFor(() => {
      expect(requestCount).toBe(1);
    });
  });

  it('28. 409 duplicate email shows a clear message on the email field', async () => {
    const user = userEvent.setup();
    renderRegister();

    await user.type(screen.getByLabelText(/email/i), 'existing@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    const emailInput = screen.getByLabelText(/email/i);
    await waitFor(() => {
      expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    });
    const describedById = emailInput.getAttribute('aria-describedby') ?? '';
    expect(describedById).not.toBe('');
    expect(document.getElementById(describedById)).toHaveTextContent(
      /an account with this email already exists/i,
    );
  });

  it('29. 400 from the server shows validation error feedback', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/api/auth/register', () =>
        HttpResponse.json(
          {
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            message: 'Password must include at least one special character',
          },
          { status: 400 },
        ),
      ),
    );

    renderRegister();
    await user.type(screen.getByLabelText(/email/i), 'alice@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(
      await screen.findByText(/password must include at least one special character/i),
    ).toBeInTheDocument();
  });

  it('30. network failure shows a retry-friendly message and keeps typed email', async () => {
    const user = userEvent.setup();
    server.use(http.post('/api/auth/register', () => HttpResponse.error()));

    renderRegister();
    const emailInput = screen.getByLabelText(/email/i);
    const passwordInput = screen.getByLabelText('Password');

    await user.type(emailInput, 'alice@example.com');
    await user.type(passwordInput, 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/connection|network|try again/i);
    expect(emailInput).toHaveValue('alice@example.com');
    expect(passwordInput).toHaveValue('');
  });

  it('31. success navigates to Login with confirmation notice without logging in automatically', async () => {
    const user = userEvent.setup();
    renderRegister();

    await user.type(screen.getByLabelText(/email/i), 'alice@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /welcome back/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/account created/i)).toBeInTheDocument();
    expect(getStoredToken()).toBeNull();
  });

  it('32. password field is masked by default and has autocomplete="new-password"', () => {
    renderRegister();

    const passwordInput = screen.getByLabelText('Password');
    expect(passwordInput).toHaveAttribute('type', 'password');
    expect(passwordInput).toHaveAttribute('autocomplete', 'new-password');
  });
});
