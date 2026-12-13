import { useRef, useState, type FormEvent, type JSX } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, NetworkError } from '../api/errors';
import { Alert } from '../components/Alert';
import { AuthSplitLayout } from '../components/AuthSplitLayout';
import { Button } from '../components/Button';
import { TextField } from '../components/TextField';
import { useAuth } from '../hooks/useAuth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { resolveAuthenticatedRedirect } from '../routes/redirectUtils';
import { validateEmail, validateLoginPassword } from '../validation/authValidation';

/**
 * Encore Login page with controlled inputs, M2 validation, single-flight double-submit guard,
 * uniform 401 credential feedback, and safe `?next=` return redirection.
 */
export const LoginPage = (): JSX.Element => {
  useDocumentTitle('Encore — Log in');

  const { login, sessionMessage, clearSessionMessage } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [emailError, setEmailError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isSubmittingRef = useRef(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isSubmittingRef.current) {
      return;
    }

    clearSessionMessage();
    const nextEmailError = validateEmail(email);
    const nextPasswordError = validateLoginPassword(password);
    setEmailError(nextEmailError);
    setPasswordError(nextPasswordError);
    setFormError('');

    if (nextEmailError || nextPasswordError) {
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const loggedInUser = await login({ email: email.trim(), password });
      const target = resolveAuthenticatedRedirect(loggedInUser.role, searchParams.get('next'));
      void navigate(target, { replace: true });
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.userMessage);
      } else if (error instanceof NetworkError) {
        setFormError(error.message);
      } else {
        setFormError('Unable to log in right now. Please try again.');
      }
    } finally {
      setPassword('');
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const nextQuery = searchParams.get('next');
  const registerLink = nextQuery ? `/register?next=${encodeURIComponent(nextQuery)}` : '/register';

  return (
    <AuthSplitLayout>
      <section aria-labelledby="login-heading">
        <h1
          id="login-heading"
          className="font-display text-[2rem] leading-[1.1] font-bold tracking-[-0.02em] text-[#f5eee2]"
        >
          Welcome back
        </h1>
        <p className="mt-2 mb-6 text-sm text-[#a79fb6]">
          Log in to see your tickets and finish booking.
        </p>

        {sessionMessage && !formError && (
          <Alert tone="info" className="mb-4">
            {sessionMessage}
          </Alert>
        )}

        {formError && (
          <Alert tone="error" className="mb-4">
            {formError}
          </Alert>
        )}

        <form noValidate onSubmit={(e) => void handleSubmit(e)}>
          <TextField
            id="l-email"
            name="email"
            type="email"
            label="Email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            error={emailError}
            onChange={(e) => {
              const nextVal = e.target.value;
              setEmail(nextVal);
              if (emailError) {
                setEmailError(validateEmail(nextVal));
              }
            }}
            onBlur={() => {
              if (email.length > 0) {
                setEmailError(validateEmail(email));
              }
            }}
          />

          <TextField
            id="l-pw"
            name="password"
            type="password"
            label="Password"
            autoComplete="current-password"
            placeholder="Your password"
            allowPasswordToggle
            value={password}
            error={passwordError}
            onChange={(e) => {
              const nextVal = e.target.value;
              setPassword(nextVal);
              if (passwordError) {
                setPasswordError(validateLoginPassword(nextVal));
              }
            }}
            onBlur={() => {
              if (password.length > 0) {
                setPasswordError(validateLoginPassword(password));
              }
            }}
          />

          <Button
            type="submit"
            isLoading={isSubmitting}
            loadingLabel="Logging in…"
            className="mt-2 w-full"
          >
            Log in
          </Button>
        </form>

        <p className="mt-6 text-center text-sm text-[#a79fb6]">
          New to Encore?{' '}
          <Link to={registerLink} className="encore-focus font-semibold text-[#f5eee2] underline">
            Create an account
          </Link>
        </p>
      </section>
    </AuthSplitLayout>
  );
};
