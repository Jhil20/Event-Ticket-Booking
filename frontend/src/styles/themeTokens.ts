export const ENCORE_TOKENS = {
  bg: '#120d1c',
  surface: '#1d1630',
  text: '#f5eee2',
  muted: '#a79fb6',
  accent: '#ffb547',
  paper: '#f6ecd9',
  ink: '#1c1426',
  error: '#ff7a8a',
  ok: '#2ecc8f',
} as const;

export interface ContrastPair {
  name: string;
  foreground: string;
  background: string;
  minRatio: number;
}

export const ENCORE_CONTRAST_PAIRS: readonly ContrastPair[] = [
  {
    name: 'Primary text on theatre background',
    foreground: ENCORE_TOKENS.text,
    background: ENCORE_TOKENS.bg,
    minRatio: 4.5,
  },
  {
    name: 'Primary text on card surface',
    foreground: ENCORE_TOKENS.text,
    background: ENCORE_TOKENS.surface,
    minRatio: 4.5,
  },
  {
    name: 'Muted text on theatre background',
    foreground: ENCORE_TOKENS.muted,
    background: ENCORE_TOKENS.bg,
    minRatio: 4.5,
  },
  {
    name: 'Muted text on card surface',
    foreground: ENCORE_TOKENS.muted,
    background: ENCORE_TOKENS.surface,
    minRatio: 4.5,
  },
  {
    name: 'Button ink on amber accent',
    foreground: ENCORE_TOKENS.ink,
    background: ENCORE_TOKENS.accent,
    minRatio: 4.5,
  },
  {
    name: 'Ticket ink on paper stock',
    foreground: ENCORE_TOKENS.ink,
    background: ENCORE_TOKENS.paper,
    minRatio: 4.5,
  },
  {
    name: 'Error text on theatre background',
    foreground: ENCORE_TOKENS.error,
    background: ENCORE_TOKENS.bg,
    minRatio: 4.5,
  },
  {
    name: 'Success indicator on theatre background',
    foreground: ENCORE_TOKENS.ok,
    background: ENCORE_TOKENS.bg,
    minRatio: 4.5,
  },
];

const toLinearChannel = (hexByte: number): number => {
  const srgb = hexByte / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
};

const parseHexRgb = (hex: string): [number, number, number] => {
  const normalized = hex.replace('#', '');
  if (normalized.length !== 6) {
    throw new Error(`Expected 6-digit hex color, got: ${hex}`);
  }
  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  return [r, g, b];
};

/**
 * Computes WCAG 2.1 relative luminance for a 6-digit sRGB hex color.
 */
export const getRelativeLuminance = (hex: string): number => {
  const [r, g, b] = parseHexRgb(hex);
  return 0.2126 * toLinearChannel(r) + 0.7152 * toLinearChannel(g) + 0.0722 * toLinearChannel(b);
};

/**
 * Computes WCAG 2.1 contrast ratio (1..21) between foreground and background hex colors.
 */
export const getContrastRatio = (foregroundHex: string, backgroundHex: string): number => {
  const l1 = getRelativeLuminance(foregroundHex);
  const l2 = getRelativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
};
