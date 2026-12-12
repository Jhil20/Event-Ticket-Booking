import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App';
import { saveStoredToken } from '../src/auth/tokenStorage';
import { createTestJwt } from './mocks/jwtHelper';

describe('Group F — App shell and navigation', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('51. logged out: shell shows Login and Register links and no private links', () => {
    render(<App initialEntries={['/']} />);

    const nav = screen.getByRole('navigation', { name: /main navigation/i });
    expect(nav).toHaveTextContent(/log in/i);
    expect(nav).toHaveTextContent(/sign up/i);
    expect(screen.queryByRole('link', { name: /^events$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^admin$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /log out/i })).not.toBeInTheDocument();
  });

  it('52. logged in as USER: shows user links and Logout button, no Admin link', async () => {
    saveStoredToken(createTestJwt({ sub: 'u1', role: 'USER' }));
    render(<App initialEntries={['/']} />);

    expect(await screen.findByRole('button', { name: /log out/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^events$/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^admin$/i })).not.toBeInTheDocument();
  });

  it('53. logged in as ADMIN: shows Admin link as well', async () => {
    saveStoredToken(createTestJwt({ sub: 'a1', role: 'ADMIN' }));
    render(<App initialEntries={['/']} />);

    expect(await screen.findByRole('button', { name: /log out/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^events$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^admin$/i })).toBeInTheDocument();
  });

  it('54. current page link is marked with aria-current="page"', () => {
    render(<App initialEntries={['/login']} />);

    const loginLinks = screen.getAllByRole('link', { name: /^log in$/i });
    const navLoginLink = loginLinks.find((link) => link.getAttribute('aria-current') === 'page');
    expect(navLoginLink).toBeDefined();
    expect(navLoginLink).toHaveAttribute('aria-current', 'page');
  });

  it('55. document.title changes with the route', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/']} />);

    expect(document.title).toMatch(/encore/i);

    await user.click(screen.getByRole('link', { name: /^log in$/i }));
    await waitFor(() => {
      expect(document.title).toMatch(/log in/i);
    });

    await user.click(screen.getByRole('link', { name: /^sign up$/i }));
    await waitFor(() => {
      expect(document.title).toMatch(/sign up/i);
    });
  });

  it('56. focus moves to main heading or main region after a route change', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/']} />);

    await user.click(screen.getByRole('link', { name: /^log in$/i }));

    const loginHeading = await screen.findByRole('heading', { level: 1, name: /welcome back/i });
    await waitFor(() => {
      const main = screen.getByRole('main');
      expect(document.activeElement === loginHeading || main.contains(document.activeElement)).toBe(
        true,
      );
    });
  });

  it('57. skip-to-content link works with keyboard Tab', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/']} />);

    await user.tab();
    const skipLink = screen.getByRole('link', { name: /skip to main content/i });
    expect(skipLink).toHaveFocus();
    expect(skipLink).toHaveAttribute('href', '#main-content');
  });

  it('58. mobile menu opens, closes on Escape and on route change, and is keyboard reachable', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/']} />);

    const menuButton = screen.getByRole('button', { name: /menu|navigation/i });
    expect(menuButton).toHaveAttribute('aria-expanded', 'false');

    await user.click(menuButton);
    expect(menuButton).toHaveAttribute('aria-expanded', 'true');

    await user.keyboard('{Escape}');
    expect(menuButton).toHaveAttribute('aria-expanded', 'false');
    expect(menuButton).toHaveFocus();

    await user.click(menuButton);
    expect(menuButton).toHaveAttribute('aria-expanded', 'true');

    const mobileNav = document.getElementById('mobile-nav');
    expect(mobileNav).not.toBeNull();
    const mobileLoginLink = mobileNav?.querySelector('a[href="/login"]');
    expect(mobileLoginLink).not.toBeNull();
    if (mobileLoginLink) {
      await user.click(mobileLoginLink);
    }

    await waitFor(() => {
      expect(menuButton).toHaveAttribute('aria-expanded', 'false');
    });
  });

  it('59. shell has exactly one main landmark, one nav landmark, and one header landmark', () => {
    const routes = ['/', '/login', '/register', '/unauthorized', '/missing'];
    for (const route of routes) {
      const { unmount } = render(<App initialEntries={[route]} />);
      expect(screen.getAllByRole('banner')).toHaveLength(1);
      expect(screen.getAllByRole('navigation')).toHaveLength(1);
      expect(screen.getAllByRole('main')).toHaveLength(1);
      unmount();
    }
  });
});
