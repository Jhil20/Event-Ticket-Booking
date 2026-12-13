export type EventCategory = 'concert' | 'conference' | 'sports' | 'theatre';

export const EVENT_CATEGORIES: readonly EventCategory[] = [
  'concert',
  'conference',
  'sports',
  'theatre',
];

export interface CategoryMeta {
  label: string;
  accent: string;
  gradient: readonly [string, string, string];
}

export const CATEGORY_THEME: Readonly<Record<EventCategory, CategoryMeta>> = {
  concert: {
    label: 'Concert',
    accent: '#ffb547',
    gradient: ['#2a0f4a', '#d63a85', '#ffb547'],
  },
  conference: {
    label: 'Conference',
    accent: '#4fd1e8',
    gradient: ['#05202e', '#1f7a99', '#4fd1e8'],
  },
  theatre: {
    label: 'Theatre',
    accent: '#b6e35a',
    gradient: ['#1d2b0b', '#5f8f1f', '#b6e35a'],
  },
  sports: {
    label: 'Sports',
    accent: '#ff6b4a',
    gradient: ['#3a0f08', '#d9531f', '#ff6b4a'],
  },
};

export const getCategoryMeta = (category: EventCategory): CategoryMeta => CATEGORY_THEME[category];

/**
 * Computes a deterministic pseudo-random generator seeded from a string (e.g., event code or ID).
 */
export const createSeededRandom = (seedText: string): (() => number) => {
  let seed = 17;
  for (let i = 0; i < seedText.length; i += 1) {
    seed = (seed * 31 + seedText.charCodeAt(i)) % 2147483647;
  }
  if (seed <= 0) {
    seed = 7919;
  }
  return (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
};
