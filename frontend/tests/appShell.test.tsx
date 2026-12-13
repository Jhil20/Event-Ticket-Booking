import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App';
import { saveStoredToken } from '../src/auth/tokenStorage';
import { createTestJwt } from './mocks/jwtHelper';

describe('Group F — App shell and navigation', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('51. logged out: shell shows Sign in and Get tickets only, no Home, Events, private links, or status box', () => {
    render(<App initialEntries={['/']} />);

    const nav = screen.getByRole('navigation', { name: /main navigation/i });
    expect(nav).toHaveTextContent(/sign in/i);
    expect(nav).toHaveTextContent(/get tickets/i);
    expect(screen.queryByRole('link', { name: /^home$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^events$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^admin$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /log out/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/not signed in/i)).not.toBeInTheDocument();
  });

  it('52. logged in as USER: shows Get tickets and Logout button, no Home, Events, Admin, or status box', async () => {
    saveStoredToken(createTestJwt({ sub: 'u1', role: 'USER' }));
    render(<App initialEntries={['/']} />);

    expect(await screen.findByRole('button', { name: /log out/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /get tickets/i })).toHaveAttribute('href', '/events');
    expect(screen.queryByRole('link', { name: /^home$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^events$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^admin$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/signed in as/i)).not.toBeInTheDocument();
  });

  it('53. logged in as ADMIN: shows unified Encore Admin header (Events, Add event, Log out) without Get tickets or My tickets', async () => {
    saveStoredToken(createTestJwt({ sub: 'a1', role: 'ADMIN' }));
    render(<App initialEntries={['/admin']} />);

    expect(await screen.findByRole('button', { name: /log out/i })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: /main navigation/i });
    expect(within(nav).getByRole('link', { name: /^events$/i })).toHaveAttribute('href', '/admin');
    expect(within(nav).getByRole('link', { name: /^add event$/i })).toHaveAttribute(
      'href',
      '/admin/new',
    );
    expect(within(nav).queryByRole('link', { name: /get tickets/i })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: /my tickets/i })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: /^home$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/signed in as/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    expect(within(nav).getByRole('link', { name: /^events$/i })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('53b. admin header clears Events active pill on edit page while keeping Add event active on /admin/new', async () => {
    saveStoredToken(createTestJwt({ sub: 'a1', role: 'ADMIN' }));
    const editView = render(
      <App initialEntries={['/admin/events/40000000-0000-4000-8000-000000000001/edit']} />,
    );

    const navOnEdit = await screen.findByRole('navigation', { name: /main navigation/i });
    expect(within(navOnEdit).getByRole('link', { name: /^events$/i })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(navOnEdit).getByRole('link', { name: /^add event$/i })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
    editView.unmount();

    render(<App initialEntries={['/admin/new']} />);
    const navOnNew = await screen.findByRole('navigation', { name: /main navigation/i });
    expect(within(navOnNew).getByRole('link', { name: /^events$/i })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(navOnNew).getByRole('link', { name: /^add event$/i })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('54. current page link is marked with aria-current="page"', () => {
    render(<App initialEntries={['/login']} />);

    const signInLinks = screen.getAllByRole('link', { name: /^sign in$/i });
    const navSignInLink = signInLinks.find((link) => link.getAttribute('aria-current') === 'page');
    expect(navSignInLink).toBeDefined();
    expect(navSignInLink).toHaveAttribute('aria-current', 'page');
  });

  it('55. document.title changes with the route', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/']} />);

    expect(document.title).toMatch(/encore/i);

    await user.click(screen.getByRole('link', { name: /^sign in$/i }));
    await waitFor(() => {
      expect(document.title).toMatch(/log in/i);
    });

    await user.click(screen.getByRole('link', { name: /^get tickets$/i }));
    await waitFor(() => {
      expect(document.title).toMatch(/sign up/i);
    });
  });

  it('56. focus moves to main heading or main region after a route change', async () => {
    const user = userEvent.setup();
    render(<App initialEntries={['/']} />);

    await user.click(screen.getByRole('link', { name: /^sign in$/i }));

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
