export const MAX_EMAIL_LENGTH = 254;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_UTF8_BYTES = 72;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UPPERCASE_REGEX = /[A-Z]/;
const DIGIT_REGEX = /[0-9]/;
const SPECIAL_CHAR_REGEX = /[^A-Za-z0-9\s]/;

export interface PasswordStrengthInfo {
  score: 0 | 1 | 2 | 3;
  hint: string;
}

/**
 * Computes exact UTF-8 byte length so passwords match backend bcrypt's 72-byte limit.
 */
export const getUtf8ByteLength = (value: string): number => new TextEncoder().encode(value).length;

/**
 * Validates email after trimming outer whitespace (matching M2 `normalizedEmailSchema`).
 */
export const validateEmail = (email: string): string => {
  const trimmed = email.trim();
  if (trimmed.length === 0) {
    return 'Enter your email address.';
  }
  if (trimmed.length > MAX_EMAIL_LENGTH) {
    return `Email must be at most ${MAX_EMAIL_LENGTH} characters.`;
  }
  if (!EMAIL_REGEX.test(trimmed)) {
    return 'That email doesn’t look right. Check for typos.';
  }
  return '';
};

/**
 * Validates registration password without trimming (matching M2 `registerPasswordSchema`).
 */
export const validateRegisterPassword = (password: string): string => {
  if (password.length === 0) {
    return 'Choose a password.';
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (getUtf8ByteLength(password) > MAX_PASSWORD_UTF8_BYTES) {
    return `Password must be at most ${MAX_PASSWORD_UTF8_BYTES} bytes.`;
  }
  if (!UPPERCASE_REGEX.test(password)) {
    return 'Password must include at least one uppercase letter.';
  }
  if (!DIGIT_REGEX.test(password)) {
    return 'Password must include at least one numeric digit.';
  }
  if (!SPECIAL_CHAR_REGEX.test(password)) {
    return 'Password must include at least one special character.';
  }
  return '';
};

/**
 * Validates login password without trimming (matching M2 `loginSchema`).
 */
export const validateLoginPassword = (password: string): string => {
  if (password.length === 0) {
    return 'Enter your password.';
  }
  return '';
};

/**
 * Evaluates password strength for the Encore 3-segment meter and requirement guidance.
 */
export const getPasswordStrength = (password: string): PasswordStrengthInfo => {
  if (password.length === 0) {
    return {
      score: 0,
      hint: 'Use 8+ characters (max 72 bytes) with an uppercase letter, number, and symbol.',
    };
  }

  let score: 0 | 1 | 2 | 3 = 0;
  if (
    password.length >= MIN_PASSWORD_LENGTH &&
    getUtf8ByteLength(password) <= MAX_PASSWORD_UTF8_BYTES
  ) {
    score = 1;
  }
  if (score === 1 && UPPERCASE_REGEX.test(password) && DIGIT_REGEX.test(password)) {
    score = 2;
  }
  if (score === 2 && SPECIAL_CHAR_REGEX.test(password)) {
    score = 3;
  }

  const hints: Record<0 | 1 | 2 | 3, string> = {
    0:
      getUtf8ByteLength(password) > MAX_PASSWORD_UTF8_BYTES
        ? 'Too long. Shorten password to continue.'
        : 'Too short. Add more characters.',
    1: 'Okay. Add an uppercase letter and a numeric digit.',
    2: 'Almost there. Add a special character (e.g. !@#).',
    3: 'Strong password. Meets all Encore security rules.',
  };

  return { score, hint: hints[score] };
};
