import { useEffect, useRef, useState, type JSX } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useRouteFocus } from '../hooks/useRouteFocus';

const navLinkClass = ({ isActive }: { isActive: boolean }): string =>
  `encore-focus rounded-lg px-3 py-2 text-sm font-semibold transition ${
    isActive
      ? 'bg-[#ffb547] text-[#1c1426]'
      : 'text-[#f5eee2] hover:bg-[#1d1630] hover:text-[#ffb547]'
  }`;

/**
 * Responsive Encore application shell rendering one header landmark, one nav landmark,
 * skip-to-content link, role-aware navigation, mobile Escape-capable drawer, and one main landmark.
 */
export const AppShell = (): JSX.Element => {
  const { user, status, logout } = useAuth();
  const location = useLocation();
  useRouteFocus();

  const [openedOnPath, setOpenedOnPath] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  const isMobileMenuOpen = openedOnPath === location.pathname;

  useEffect(() => {
    if (!isMobileMenuOpen) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpenedOnPath(null);
        menuButtonRef.current?.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isMobileMenuOpen]);

  const handleLogoutClick = async (): Promise<void> => {
    setIsLoggingOut(true);
    try {
      await logout();
    } finally {
      setIsLoggingOut(false);
      setOpenedOnPath(null);
    }
  };

  const sessionStatusText =
    status === 'restoring'
      ? 'Restoring session...'
      : status === 'authenticated' && user
        ? `Signed in as ${user.role}`
        : 'Not signed in';

  const renderLinks = (closeOnSelect: boolean): JSX.Element => (
    <>
      <NavLink
        to="/"
        end
        className={navLinkClass}
        onClick={() => closeOnSelect && setOpenedOnPath(null)}
      >
        Home
      </NavLink>

      {status === 'authenticated' && (
        <NavLink
          to="/events"
          className={navLinkClass}
          onClick={() => closeOnSelect && setOpenedOnPath(null)}
        >
          Events
        </NavLink>
      )}

      {status === 'authenticated' && user?.role === 'ADMIN' && (
        <NavLink
          to="/admin"
          className={navLinkClass}
          onClick={() => closeOnSelect && setOpenedOnPath(null)}
        >
          Admin
        </NavLink>
      )}

      {status === 'unauthenticated' && (
        <>
          <NavLink
            to="/login"
            className={navLinkClass}
            onClick={() => closeOnSelect && setOpenedOnPath(null)}
          >
            Log in
          </NavLink>
          <NavLink
            to="/register"
            className={navLinkClass}
            onClick={() => closeOnSelect && setOpenedOnPath(null)}
          >
            Sign up
          </NavLink>
        </>
      )}
    </>
  );

  return (
    <div className="min-h-screen bg-[#120d1c] text-[#f5eee2]">
      <a
        href="#main-content"
        className="encore-focus sr-only fixed top-2 left-2 z-50 rounded-lg bg-[#ffb547] px-4 py-2 text-sm font-bold text-[#1c1426] focus:not-sr-only"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 border-b border-[#ffffff22] bg-[#120d1c]/95 backdrop-blur">
        <nav
          aria-label="Main navigation"
          className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6"
        >
          <Link
            to="/"
            className="encore-focus font-display text-2xl font-bold tracking-tight text-[#f5eee2]"
          >
            Encore
          </Link>

          <div className="hidden items-center gap-2 md:flex">
            {renderLinks(false)}

            <span className="ml-2 rounded-full border border-[#ffffff2e] bg-[#1d1630] px-3 py-1 text-xs font-medium text-[#a79fb6]">
              {status === 'authenticated' && user?.email
                ? `${user.email} · ${sessionStatusText}`
                : sessionStatusText}
            </span>

            {status === 'authenticated' && (
              <button
                type="button"
                onClick={() => void handleLogoutClick()}
                disabled={isLoggingOut}
                className="encore-focus ml-1 rounded-full bg-[#f5eee2] px-4 py-2 text-sm font-semibold text-[#120d1c] transition hover:bg-[#ffb547] disabled:opacity-60"
              >
                {isLoggingOut ? 'Logging out...' : 'Log out'}
              </button>
            )}
          </div>

          <button
            ref={menuButtonRef}
            type="button"
            aria-expanded={isMobileMenuOpen}
            aria-controls="mobile-nav"
            aria-label={isMobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() =>
              setOpenedOnPath((prev) => (prev === location.pathname ? null : location.pathname))
            }
            className="encore-focus inline-flex h-10 items-center justify-center rounded-lg border border-[#ffffff2e] bg-[#1d1630] px-3 text-sm font-semibold text-[#f5eee2] md:hidden"
          >
            {isMobileMenuOpen ? 'Close' : 'Menu'}
          </button>

          {isMobileMenuOpen && (
            <div
              id="mobile-nav"
              className="flex w-full flex-col gap-2 border-t border-[#ffffff22] pt-3 pb-1 md:hidden"
            >
              {renderLinks(true)}
              <p className="px-3 py-1 text-xs text-[#a79fb6]">{sessionStatusText}</p>
              {status === 'authenticated' && (
                <button
                  type="button"
                  onClick={() => void handleLogoutClick()}
                  disabled={isLoggingOut}
                  className="encore-focus mt-1 w-full rounded-xl bg-[#f5eee2] px-4 py-2.5 text-sm font-semibold text-[#120d1c] disabled:opacity-60"
                >
                  {isLoggingOut ? 'Logging out...' : 'Log out'}
                </button>
              )}
            </div>
          )}
        </nav>
      </header>

      <main id="main-content" tabIndex={-1} className="outline-none">
        <Outlet />
      </main>
    </div>
  );
};
