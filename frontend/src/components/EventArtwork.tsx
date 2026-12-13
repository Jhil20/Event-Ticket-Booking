import { useId, type JSX } from 'react';
import { createSeededRandom, getCategoryMeta, type EventCategory } from '../utils/categoryTheme';

export interface EventArtworkProps {
  category: EventCategory;
  seed: string;
}

/**
 * Pure SVG poster artwork matching the Encore dark-theatre aesthetic, keyed deterministically
 * from the event code/ID and styled with the category palette.
 */
export const EventArtwork = ({ category, seed }: EventArtworkProps): JSX.Element => {
  const gradientId = useId();
  const rand = createSeededRandom(seed);
  const [startColor, endColor, accent] = getCategoryMeta(category).gradient;

  return (
    <svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={startColor} />
          <stop offset="1" stopColor={endColor} />
        </linearGradient>
      </defs>
      <rect width="400" height="240" fill={`url(#${gradientId})`} />

      {category === 'concert' && (
        <>
          {Array.from({ length: 5 }, (_, i) => {
            const x = 30 + i * 85 + rand() * 30;
            const w = 24 + rand() * 30;
            const opacity = 0.07 + rand() * 0.1;
            return (
              <polygon
                key={`beam-${i}`}
                points={`${x.toFixed(0)},0 ${(x - w).toFixed(0)},240 ${(x + w).toFixed(0)},240`}
                fill="#fff"
                opacity={opacity.toFixed(2)}
              />
            );
          })}
          <circle
            cx={(80 + rand() * 240).toFixed(0)}
            cy={(55 + rand() * 30).toFixed(0)}
            r={(28 + rand() * 22).toFixed(0)}
            fill={accent}
            opacity="0.4"
          />
          <rect y="170" width="400" height="70" fill="#0b0514" opacity="0.6" />
          {Array.from({ length: 16 }, (_, i) => {
            const x = 12 + i * 25 + rand() * 8;
            const y = 180 + rand() * 18;
            return (
              <g key={`crowd-${i}`}>
                <circle cx={x.toFixed(0)} cy={y.toFixed(0)} r="9" fill="#0b0514" />
                <rect
                  x={(x - 11).toFixed(0)}
                  y={(y + 8).toFixed(0)}
                  width="22"
                  height="60"
                  rx="10"
                  fill="#0b0514"
                />
              </g>
            );
          })}
        </>
      )}

      {category === 'conference' && (
        <>
          <polygon points="200,240 60,160 340,160" fill="#fff" opacity="0.07" />
          <rect x="70" y="30" width="260" height="130" rx="10" fill={accent} opacity="0.26" />
          <rect x="86" y="46" width="228" height="98" rx="6" fill="#fff" opacity="0.14" />
          <rect x="116" y="68" width="110" height="12" rx="4" fill="#fff" opacity="0.72" />
          <rect x="116" y="92" width="168" height="8" rx="4" fill="#fff" opacity="0.42" />
          <rect x="116" y="110" width="132" height="8" rx="4" fill="#fff" opacity="0.32" />
          {Array.from({ length: 8 }, (_, i) => (
            <rect
              key={`seat-${i}`}
              x={i * 46 + 22}
              y={(196 + rand() * 8).toFixed(0)}
              width="34"
              height="52"
              rx="12"
              fill="#020b12"
              opacity="0.85"
            />
          ))}
        </>
      )}

      {category === 'theatre' && (
        <>
          <rect width="64" height="240" fill="#000" opacity="0.28" />
          <rect x="336" width="64" height="240" fill="#000" opacity="0.28" />
          <polygon points="200,0 110,240 290,240" fill="#fff" opacity="0.15" />
          <ellipse cx="200" cy="216" rx="84" ry="14" fill={accent} opacity="0.45" />
          <line x1="200" y1="124" x2="200" y2="216" stroke="#111" strokeWidth="4" />
          <ellipse cx="200" cy="216" rx="22" ry="5" fill="#111" />
          <circle cx="200" cy="106" r="17" fill="#1b1b1b" />
          <path d="M186 100h28M185 107h30M188 114h24" stroke={accent} strokeWidth="2" />
          {Array.from({ length: 10 }, (_, i) => (
            <circle
              key={`spark-${i}`}
              cx={(90 + rand() * 220).toFixed(0)}
              cy={(30 + rand() * 150).toFixed(0)}
              r={(2 + rand() * 3).toFixed(1)}
              fill="#fff"
              opacity="0.5"
            />
          ))}
        </>
      )}

      {category === 'sports' && (
        <>
          <rect y="150" width="400" height="90" fill="#17572a" opacity="0.9" />
          <line x1="200" y1="150" x2="200" y2="240" stroke="#fff" opacity="0.6" strokeWidth="2" />
          <ellipse
            cx="200"
            cy="196"
            rx="46"
            ry="16"
            fill="none"
            stroke="#fff"
            opacity="0.6"
            strokeWidth="2"
          />
          {[44, 356].map((x) => {
            const dir = x < 200 ? 1 : -1;
            return (
              <g key={`light-${x}`}>
                <rect x={x - 3} y="40" width="6" height="110" fill="#111" opacity="0.6" />
                <rect x={x - 22} y="22" width="44" height="22" rx="4" fill="#111" opacity="0.7" />
                <polygon
                  points={`${x},44 ${x + dir * 170},150 ${x + dir * 60},150`}
                  fill="#fff"
                  opacity="0.12"
                />
              </g>
            );
          })}
          {Array.from({ length: 30 }, (_, i) => (
            <circle
              key={`fan-${i}`}
              cx={i * 14 + 6}
              cy={128 + (i % 3) * 8}
              r="5"
              fill={i % 2 === 1 ? accent : '#fff'}
              opacity="0.55"
            />
          ))}
        </>
      )}
    </svg>
  );
};
