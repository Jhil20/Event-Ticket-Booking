import { useContext } from 'react';
import { AuthContext, type AuthContextValue } from '../context/authContextValue';

/**
 * Accesses the current authentication state and actions from `AuthProvider`.
 */
export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
