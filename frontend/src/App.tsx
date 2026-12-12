import { useEffect, useState, type JSX } from 'react';
import {
  logoutSession,
  restoreSession,
  type AuthenticatedUser,
  type FetchLike,
} from './auth/authClient';
import { getStoredToken } from './auth/tokenStorage';

export interface AppProps {
  fetchFn?: FetchLike;
}

type SessionStatus = 'restoring' | 'authenticated' | 'unauthenticated';

interface SessionState {
  status: SessionStatus;
  token: string | null;
  user: AuthenticatedUser | null;
}

/**
 * Root shell for Event Ticket Booking with persisted session restoration and logout.
 */
export const App = ({ fetchFn }: AppProps): JSX.Element => {
  const [session, setSession] = useState<SessionState>(() => {
    const initialToken = getStoredToken();
    return {
      status: initialToken ? 'restoring' : 'unauthenticated',
      token: initialToken,
      user: null,
    };
  });
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  useEffect(() => {
    if (session.status !== 'restoring' || !session.token) {
      return;
    }

    let cancelled = false;
    const activeToken = session.token;

    void restoreSession(activeToken, fetchFn).then((restoredUser) => {
      if (cancelled) {
        return;
      }

      if (restoredUser) {
        setSession({
          status: 'authenticated',
          token: activeToken,
          user: restoredUser,
        });
      } else {
        setSession({
          status: 'unauthenticated',
          token: null,
          user: null,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [fetchFn, session.status, session.token]);

  const handleLogout = async (): Promise<void> => {
    const activeToken = session.token;
    if (!activeToken) {
      setSession({ status: 'unauthenticated', token: null, user: null });
      return;
    }

    setIsLoggingOut(true);
    try {
      await logoutSession(activeToken, fetchFn);
    } finally {
      setIsLoggingOut(false);
      setSession({ status: 'unauthenticated', token: null, user: null });
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <section className="max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center shadow-lg">
        <h1 className="text-3xl font-bold tracking-tight">Event Ticket Booking</h1>
        <p className="mt-3 text-sm text-slate-400">
          Frontend foundation initialized with React, TypeScript, and Tailwind CSS.
        </p>

        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          {session.status === 'restoring' && (
            <p className="text-sm text-slate-300">Restoring session...</p>
          )}

          {session.status === 'authenticated' && session.user && (
            <div className="flex flex-col items-center gap-3">
              <p className="text-sm font-medium text-emerald-400">
                Signed in as {session.user.role}
              </p>
              <button
                type="button"
                onClick={() => void handleLogout()}
                disabled={isLoggingOut}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {isLoggingOut ? 'Logging out...' : 'Log out'}
              </button>
            </div>
          )}

          {session.status === 'unauthenticated' && (
            <p className="text-sm text-slate-400">Not signed in. Please log in to continue.</p>
          )}
        </div>
      </section>
    </main>
  );
};
