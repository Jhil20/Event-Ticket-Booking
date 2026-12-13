import { useRef, useState, type FormEvent, type JSX } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, NetworkError } from '../api/errors';
import { Alert } from '../components/Alert';
import { AuthSplitLayout } from '../components/AuthSplitLayout';
import { Button } from '../components/Button';
import { TextField } from '../components/TextField';
import { useAuth } from '../hooks/useAuth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import {
  getPasswordStrength,
  validateEmail,
  validateRegisterPassword,
} from '../validation/authValidation';

/**
 * Encore Registration page with controlled inputs, M2 password byte/complexity rules,
 * Encore 3-segment strength meter, 409 email-field error mapping, and redirect to Login on success.
 */
export const RegisterPage = (): JSX.Element => {
  useDocumentTitle('Encore — Sign up');

  const { register, clearSessionMessage } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [emailError, setEmailError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isSubmittingRef = useRef(false);
  const strength = getPasswordStrength(password);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isSubmittingRef.current) {
      return;
    }

    clearSessionMessage();
    const nextEmailError = validateEmail(email);
    const nextPasswordError = validateRegisterPassword(password);
    setEmailError(nextEmailError);
    setPasswordError(nextPasswordError);
    setFormError('');

    if (nextEmailError || nextPasswordError) {
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      await register({ email: email.trim(), password });
      const nextQuery = searchParams.get('next');
      const loginPath = nextQuery ? `/login?next=${encodeURIComponent(nextQuery)}` : '/login';
      void navigate(loginPath, { replace: true });
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.statusCode === 409) {
          setEmailError(error.userMessage);
        } else {
          setFormError(error.userMessage);
        }
      } else if (error instanceof NetworkError) {
        setFormError(error.message);
      } else {
        setFormError('Unable to create account right now. Please try again.');
      }
    } finally {
      setPassword('');
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const nextQuery = searchParams.get('next');
  const loginLink = nextQuery ? `/login?next=${encodeURIComponent(nextQuery)}` : '/login';

  return (
    <AuthSplitLayout>
      <section aria-labelledby="register-heading">
        <h1
          id="register-heading"
          className="font-display text-[2rem] leading-[1.1] font-bold tracking-[-0.02em] text-[#f5eee2]"
        >
          Create your account
        </h1>
        <p className="mt-2 mb-6 text-sm text-[#a79fb6]">
          It takes under a minute. No card needed until you pay.
        </p>

        {formError && (
          <Alert tone="error" className="mb-4">
            {formError}
          </Alert>
        )}

        <form noValidate onSubmit={(e) => void handleSubmit(e)}>
          <TextField
            id="s-email"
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
            id="s-pw"
            name="password"
            type="password"
            label="Password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            allowPasswordToggle
            value={password}
            error={passwordError}
            onChange={(e) => {
              const nextVal = e.target.value;
              setPassword(nextVal);
              if (passwordError) {
                setPasswordError(validateRegisterPassword(nextVal));
              }
            }}
            onBlur={() => {
              if (password.length > 0) {
                setPasswordError(validateRegisterPassword(password));
              }
            }}
            hint={
              <div>
                <div aria-hidden="true" className="mt-1 flex gap-1">
                  {[0, 1, 2].map((segment) => {
                    const active = segment < strength.score;
                    const colorClass = !active
                      ? 'bg-[#ffffff2e]'
                      : strength.score === 3
                        ? 'bg-[#2ecc8f]'
                        : 'bg-[#ffb547]';
                    return <i key={segment} className={`h-1 flex-1 rounded-sm ${colorClass}`} />;
                  })}
                </div>
                <p className="mt-1.5 text-xs text-[#a79fb6]">{strength.hint}</p>
              </div>
            }
          />

          <Button
            type="submit"
            isLoading={isSubmitting}
            loadingLabel="Creating account…"
            className="mt-2 w-full"
          >
            Create account
          </Button>
        </form>

        <p className="mt-6 text-center text-sm text-[#a79fb6]">
          Already have an account?{' '}
          <Link to={loginLink} className="encore-focus font-semibold text-[#f5eee2] underline">
            Log in
          </Link>
        </p>
      </section>
    </AuthSplitLayout>
  );
};
