import { useEffect, useRef, useState, type JSX } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useRouteFocus } from '../hooks/useRouteFocus';
import { PerforatedProgressLoader } from './EncoreLoaders';

const navLinkClass = ({ isActive }: { isActive: boolean }): string =>
  `encore-focus text-[0.95rem] transition ${
    isActive ? 'font-semibold text-[#ffb547]' : 'text-[#f5eee2] hover:text-[#ffb547]'
  }`;

const adminPillClass = (isActive: boolean): string =>
  `encore-focus encore-admin-nav-link${isActive ? ' is-active' : ''}`;

const getTicketsCtaClass =
  'encore-focus rounded-full bg-[#f5eee2] px-[18px] py-[9px] text-[0.95rem] font-semibold text-[#120d1c] transition hover:bg-[#ffb547]';

/**
 * Responsive Encore application shell rendering the unified role-aware header:
 * - Unauthenticated: `Encore`, `Sign in`, `Get tickets`
 * - Customer (`USER`): `Encore`, `My tickets`, `Get tickets`, `Log out`
 * - Admin (`ADMIN`): `Encore Admin`, `Events`, `Add event`, avatar badge, `Log out` (no booking/ticket links)
 */
export const AppShell = (): JSX.Element => {
  const { user, status, logout } = useAuth();
  const location = useLocation();
  useRouteFocus();

  const [openedOnPath, setOpenedOnPath] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isNavigating, setIsNavigating] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const prevPathnameRef = useRef<string>(location.pathname);

  useEffect(() => {
    if (prevPathnameRef.current === location.pathname) {
      return;
    }
    prevPathnameRef.current = location.pathname;
    setIsNavigating(true);
    const timer = window.setTimeout(() => {
      setIsNavigating(false);
    }, 260);
    return () => {
      window.clearTimeout(timer);
    };
  }, [location.pathname]);

  const isMobileMenuOpen = openedOnPath === location.pathname;
  const isHomeRoute = location.pathname === '/';
  const isAuthRoute = location.pathname === '/login' || location.pathname === '/register';
  const isOverlayHeader = isHomeRoute || isAuthRoute;
  const isAdmin = status === 'authenticated' && user?.role === 'ADMIN';
  const isCustomer = status === 'authenticated' && user?.role !== 'ADMIN';
  const isAdminEventsActive =
    location.pathname === '/admin' ||
    (location.pathname.startsWith('/admin/events/') && !location.pathname.endsWith('/edit'));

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

  const renderLinks = (closeOnSelect: boolean): JSX.Element => (
    <>
      {isAdmin && (
        <div className="flex items-center gap-[6px]">
          <Link
            to="/admin"
            aria-current={isAdminEventsActive ? 'page' : undefined}
            className={adminPillClass(isAdminEventsActive)}
            onClick={() => closeOnSelect && setOpenedOnPath(null)}
          >
            Events
          </Link>
          <NavLink
            to="/admin/new"
            className={({ isActive }) => adminPillClass(isActive)}
            onClick={() => closeOnSelect && setOpenedOnPath(null)}
          >
            Add event
          </NavLink>
        </div>
      )}

      {isCustomer && (
        <>
          <NavLink
            to="/tickets"
            className={navLinkClass}
            onClick={() => closeOnSelect && setOpenedOnPath(null)}
          >
            My tickets
          </NavLink>
          <NavLink
            to="/events"
            className={getTicketsCtaClass}
            onClick={() => closeOnSelect && setOpenedOnPath(null)}
          >
            Get tickets
          </NavLink>
        </>
      )}

      {status === 'unauthenticated' && (
        <>
          <NavLink
            to="/login"
            className={navLinkClass}
            onClick={() => closeOnSelect && setOpenedOnPath(null)}
          >
            Sign in
          </NavLink>
          <NavLink
            to="/register"
            className={getTicketsCtaClass}
            onClick={() => closeOnSelect && setOpenedOnPath(null)}
          >
            Get tickets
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

      <header className={isOverlayHeader ? 'encore-nav' : 'encore-app-header'}>
        <nav
          aria-label="Main navigation"
          className="flex flex-wrap items-center justify-between gap-4"
        >
          <Link to={isAdmin ? '/admin' : '/'} className="encore-focus encore-logo text-[#f5eee2]">
            Encore
            {isAdmin && <small className="encore-admin-logo-badge">Admin</small>}
          </Link>

          <div className="hidden items-center gap-[18px] md:flex">
            {renderLinks(false)}

            {isAdmin && (
              <span className="encore-admin-av" title="Box office admin" aria-hidden="true">
                A
              </span>
            )}

            {status === 'authenticated' && (
              <button
                type="button"
                onClick={() => void handleLogoutClick()}
                disabled={isLoggingOut}
                className="encore-focus text-[0.95rem] font-semibold text-[#f5eee2] transition hover:text-[#ffb547] disabled:opacity-60"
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
            className="encore-focus inline-flex h-10 items-center justify-center rounded-full border border-[#ffffff22] bg-[#1d1630]/90 px-4 text-sm font-semibold text-[#f5eee2] md:hidden"
          >
            {isMobileMenuOpen ? 'Close' : 'Menu'}
          </button>

          {isMobileMenuOpen && (
            <div
              id="mobile-nav"
              className="flex w-full flex-col gap-3 rounded-2xl border border-[#ffffff22] bg-[#1d1630] p-4 shadow-xl md:hidden"
            >
              {renderLinks(true)}
              {status === 'authenticated' && (
                <button
                  type="button"
                  onClick={() => void handleLogoutClick()}
                  disabled={isLoggingOut}
                  className="encore-focus text-left text-[0.95rem] font-semibold text-[#f5eee2] hover:text-[#ffb547] disabled:opacity-60"
                >
                  {isLoggingOut ? 'Logging out...' : 'Log out'}
                </button>
              )}
            </div>
          )}
        </nav>
      </header>

      <main id="main-content" tabIndex={-1} className="outline-none">
        {isNavigating && !isOverlayHeader && (
          <div className="mx-auto max-w-[1180px] px-[clamp(16px,4vw,48px)] pt-2">
            <PerforatedProgressLoader inline decorative />
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
};
