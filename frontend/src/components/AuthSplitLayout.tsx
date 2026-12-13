import type { JSX, ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { EncoreTicketCard } from './EncoreTicketCard';

export interface AuthSplitLayoutProps {
  children: ReactNode;
}

const getTabClass = (isActive: boolean): string =>
  `encore-focus border-b-[3px] pb-3 text-center text-base font-semibold transition -mb-px cursor-pointer bg-transparent ${
    isActive
      ? 'border-[#ffb547] text-[#f5eee2]'
      : 'border-transparent text-[#a79fb6] hover:text-[#f5eee2]'
  }`;

/**
 * Split-screen Encore authentication shell matching `Encore_ log in or sign up.html`:
 * full-height 50/50 split with decorative theatre ticket panel on desktop alongside the 400px card.
 */
export const AuthSplitLayout = ({ children }: AuthSplitLayoutProps): JSX.Element => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const nextQuery = searchParams.get('next');
  const querySuffix = nextQuery ? `?next=${encodeURIComponent(nextQuery)}` : '';
  const isLoginActive = location.pathname !== '/register';

  return (
    <div className="grid min-h-screen grid-cols-1 min-[861px]:grid-cols-2">
      <div
        aria-hidden="true"
        className="hidden flex-col justify-between bg-[#1d1630] px-12 pt-20 pb-8 min-[861px]:flex"
        style={{
          backgroundImage:
            'radial-gradient(70% 55% at 50% 55%, color-mix(in srgb, #ffb547 24%, transparent), transparent 72%)',
        }}
      >
        <div />

        <div className="flex justify-center py-8">
          <EncoreTicketCard notchBackground="#1d1630" />
        </div>

        <blockquote className="max-w-[26em] text-base text-[#a79fb6]">
          An account keeps your tickets in one place and lets you hold a seat for five minutes while
          you pay.
        </blockquote>
      </div>

      <div className="grid place-items-center px-6 pt-20 pb-8">
        <div className="w-full max-w-[400px]">
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="mb-7 grid grid-cols-2 border-b border-[#ffffff2e]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={isLoginActive}
              onClick={() => void navigate(`/login${querySuffix}`)}
              className={getTabClass(isLoginActive)}
            >
              Log in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!isLoginActive}
              onClick={() => void navigate(`/register${querySuffix}`)}
              className={getTabClass(!isLoginActive)}
            >
              Sign up
            </button>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
};
