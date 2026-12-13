import fs from 'node:fs';
import path from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { App } from '../src/App';
import { createApiClient } from '../src/api/apiClient';
import type { FetchLike } from '../src/auth/authClient';
import { saveStoredToken } from '../src/auth/tokenStorage';
import { createTestJwt } from './mocks/jwtHelper';
import { server } from './mocks/server';

const collectTsFiles = (dir: string): string[] => {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return collectTsFiles(fullPath);
    }
    return /\.(ts|tsx)$/.test(entry.name) ? [fullPath] : [];
  });
};

describe('Group H — Security and safety', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('66. renders server error text containing <script>alert(1)</script> as plain text, never HTML', async () => {
    const user = userEvent.setup();
    const xssPayload = '<script>alert(1)</script>';
    server.use(
      http.post('/api/auth/login', () =>
        HttpResponse.json(
          { statusCode: 400, code: 'VALIDATION_ERROR', message: xssPayload },
          { status: 400 },
        ),
      ),
    );

    const { container } = render(<App initialEntries={['/login']} />);
    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(xssPayload);
    expect(container.querySelector('script')).toBeNull();
  });

  it('67. token never appears in the page URL, DOM, or console output', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const secretToken = createTestJwt({ sub: 'u-sec', role: 'USER', jti: 'unique-secret-jti-67' });

    server.use(
      http.post('/api/auth/login', () =>
        HttpResponse.json({
          token: secretToken,
          user: { id: 'u-sec', email: 'user@example.com', role: 'USER' },
        }),
      ),
    );

    const user = userEvent.setup();
    render(<App initialEntries={['/login']} />);

    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /log out/i })).toBeInTheDocument();
    });

    expect(window.location.href).not.toContain(secretToken);
    expect(document.body.innerHTML).not.toContain(secretToken);

    const logs = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
      .flat()
      .map(String)
      .join(' ');
    expect(logs).not.toContain(secretToken);
  });

  it('68. no use of dangerouslySetInnerHTML anywhere in frontend/src', () => {
    const srcDir = path.resolve(__dirname, '..', 'src');
    const sourceFiles = collectTsFiles(srcDir);

    expect(sourceFiles.length).toBeGreaterThan(0);
    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('dangerouslySetInnerHTML');
    }
  });

  it('69. API client ignores any attempt to override Authorization header from caller code', async () => {
    const fetchMock = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const client = createApiClient({
      baseUrl: '/api',
      getToken: () => 'real.stored.token',
      fetchFn: fetchMock,
    });

    await client.request('/events', {
      method: 'GET',
      headers: {
        Authorization: 'Bearer spoofed.attacker.token',
        authorization: 'Bearer lowercase.spoof',
      },
    });

    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer real.stored.token');
  });

  it('70. 500 server error messages shown to user do not include raw server internals', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/api/auth/login', () =>
        HttpResponse.json(
          {
            statusCode: 500,
            code: 'INTERNAL_SERVER_ERROR',
            message: 'PrismaClientKnownRequestError: SELECT * FROM users',
          },
          { status: 500 },
        ),
      ),
    );

    render(<App initialEntries={['/login']} />);
    await user.type(screen.getByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText('Password'), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveTextContent(/Prisma|SELECT|users/i);
    expect(alert).toHaveTextContent(/something went wrong|try again/i);
  });

  it('71. app never sends credentials to an address outside configured API base URL', async () => {
    const requestedUrls: string[] = [];
    const fetchSpy: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      return globalThis.fetch(input, init);
    };

    saveStoredToken(createTestJwt({ sub: 'u-url', role: 'USER' }));
    render(<App fetchFn={fetchSpy} initialEntries={['/']} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /log out/i })).toBeInTheDocument();
    });

    expect(requestedUrls.length).toBeGreaterThan(0);
    for (const url of requestedUrls) {
      expect(url.startsWith('/api/')).toBe(true);
    }
  });
});
