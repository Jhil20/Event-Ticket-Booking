export const EVENT_CODE_PATTERN = /^ENC-[A-Z0-9]{6}$/;

const EVENT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_SUFFIX_LENGTH = 6;
const sessionGeneratedCodes = new Set<string>();

const defaultRandomIndex = (alphabetLength: number): number => {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const buffer = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buffer);
    return (buffer[0] ?? 0) % alphabetLength;
  }
  return Math.floor(Math.random() * alphabetLength);
};

const buildCandidateCode = (randomIndex: (len: number) => number): string => {
  let suffix = '';
  for (let i = 0; i < CODE_SUFFIX_LENGTH; i += 1) {
    const idx = randomIndex(EVENT_CODE_ALPHABET.length);
    suffix += EVENT_CODE_ALPHABET.charAt(idx);
  }
  return `ENC-${suffix}`;
};

/**
 * Generates a unique uppercase ENC-XXXXXX event code avoiding both existing event codes
 * and codes previously generated in the current browser session.
 */
export const generateUniqueEventCode = (
  existingCodes: Iterable<string> = [],
  randomIndex: (len: number) => number = defaultRandomIndex,
): string => {
  const taken = new Set<string>(sessionGeneratedCodes);
  for (const code of existingCodes) {
    const normalized = code.trim().toUpperCase();
    if (normalized.length > 0) {
      taken.add(normalized);
    }
  }

  for (let attempt = 0; attempt < 256; attempt += 1) {
    const candidate = buildCandidateCode(randomIndex);
    if (!taken.has(candidate)) {
      sessionGeneratedCodes.add(candidate);
      return candidate;
    }
  }

  const fallbackSuffix = Date.now()
    .toString(36)
    .toUpperCase()
    .slice(-CODE_SUFFIX_LENGTH)
    .padStart(CODE_SUFFIX_LENGTH, 'X');
  const fallback = `ENC-${fallbackSuffix}`;
  sessionGeneratedCodes.add(fallback);
  return fallback;
};

/**
 * Clears the session-level generated code registry (intended exclusively for isolated unit tests).
 */
export const resetGeneratedEventCodesForTest = (): void => {
  sessionGeneratedCodes.clear();
};
