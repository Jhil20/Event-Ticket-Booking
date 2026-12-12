import type { JSX } from 'react';
import { BrowserRouter, MemoryRouter } from 'react-router-dom';
import type { FetchLike } from './auth/authClient';
import { AuthProvider } from './context/AuthContext';
import { AppRouter } from './routes/AppRouter';

export interface AppProps {
  fetchFn?: FetchLike;
  initialEntries?: string[];
}

/**
 * Root Encore SPA composition wiring routing, authentication context, and the application shell.
 */
export const App = ({ fetchFn, initialEntries }: AppProps): JSX.Element => {
  const content = (
    <AuthProvider fetchFn={fetchFn}>
      <AppRouter />
    </AuthProvider>
  );

  if (initialEntries) {
    return <MemoryRouter initialEntries={initialEntries}>{content}</MemoryRouter>;
  }

  return <BrowserRouter>{content}</BrowserRouter>;
};
