import type { JSX } from 'react';
import type { EventCategory } from '../utils/categoryTheme';

export interface StageDiagramProps {
  category: EventCategory;
}

/**
 * Pure SVG stage/pitch/screen orientation diagram matching the Encore booking view.
 */
export const StageDiagram = ({ category }: StageDiagramProps): JSX.Element => (
  <svg viewBox="0 0 400 80" aria-hidden="true">
    {category === 'concert' && (
      <>
        <polygon points="40,64 80,26 320,26 360,64" style={{ fill: 'var(--c)' }} opacity="0.3" />
        <polygon
          points="40,64 80,26 320,26 360,64"
          fill="none"
          style={{ stroke: 'var(--c)' }}
          strokeWidth="3"
        />
        {[70, 113, 156, 200, 244, 287, 330].map((x) => (
          <g key={x}>
            <circle cx={x} cy="14" r="5" style={{ fill: 'var(--c)' }} />
            <polygon
              points={`${x},14 ${x - 22},64 ${x + 22},64`}
              style={{ fill: 'var(--c)' }}
              opacity="0.16"
            />
          </g>
        ))}
        <rect x="26" y="32" width="16" height="32" rx="3" fill="currentColor" opacity="0.4" />
        <rect x="358" y="32" width="16" height="32" rx="3" fill="currentColor" opacity="0.4" />
        <text
          x="200"
          y="52"
          fontSize="11"
          fill="currentColor"
          fontFamily="Bricolage Grotesque, sans-serif"
          textAnchor="middle"
        >
          Stage
        </text>
      </>
    )}

    {category === 'conference' && (
      <>
        <path
          d="M40 56 Q200 0 360 56 L360 70 Q200 16 40 70Z"
          style={{ fill: 'var(--c)' }}
          opacity="0.25"
        />
        <path
          d="M40 56 Q200 0 360 56"
          fill="none"
          style={{ stroke: 'var(--c)' }}
          strokeWidth="5"
          strokeLinecap="round"
        />
        <text
          x="200"
          y="52"
          fontSize="11"
          fill="currentColor"
          fontFamily="Bricolage Grotesque, sans-serif"
          textAnchor="middle"
        >
          Main screen
        </text>
      </>
    )}

    {category === 'theatre' && (
      <>
        <polygon points="200,0 150,44 250,44" fill="#fff" opacity="0.14" />
        <rect
          x="118"
          y="44"
          width="164"
          height="22"
          rx="4"
          style={{ fill: 'var(--c)' }}
          opacity="0.35"
        />
        <rect x="108" y="10" width="12" height="56" fill="currentColor" opacity="0.3" />
        <rect x="280" y="10" width="12" height="56" fill="currentColor" opacity="0.3" />
        <line x1="200" y1="22" x2="200" y2="44" stroke="currentColor" strokeWidth="3" />
        <circle cx="200" cy="18" r="7" style={{ fill: 'var(--c)' }} />
        <text
          x="200"
          y="60"
          fontSize="11"
          fill="currentColor"
          fontFamily="Bricolage Grotesque, sans-serif"
          textAnchor="middle"
        >
          Stage
        </text>
      </>
    )}

    {category === 'sports' && (
      <>
        <rect
          x="50"
          y="6"
          width="300"
          height="56"
          rx="8"
          style={{ fill: 'var(--c)' }}
          opacity="0.22"
        />
        <rect
          x="50"
          y="6"
          width="300"
          height="56"
          rx="8"
          fill="none"
          style={{ stroke: 'var(--c)' }}
          strokeWidth="2"
        />
        <line x1="200" y1="6" x2="200" y2="62" style={{ stroke: 'var(--c)' }} strokeWidth="2" />
        <circle
          cx="200"
          cy="34"
          r="12"
          fill="none"
          style={{ stroke: 'var(--c)' }}
          strokeWidth="2"
        />
        <rect
          x="50"
          y="20"
          width="26"
          height="28"
          fill="none"
          style={{ stroke: 'var(--c)' }}
          strokeWidth="2"
        />
        <rect
          x="324"
          y="20"
          width="26"
          height="28"
          fill="none"
          style={{ stroke: 'var(--c)' }}
          strokeWidth="2"
        />
        <text
          x="200"
          y="78"
          fontSize="11"
          fill="currentColor"
          fontFamily="Bricolage Grotesque, sans-serif"
          textAnchor="middle"
        >
          Pitch
        </text>
      </>
    )}
  </svg>
);
