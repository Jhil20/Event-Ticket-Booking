import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
} from 'react';
import { Link } from 'react-router-dom';

interface ShowcaseEvent {
  kind: string;
  title: string;
  venue: string;
  date: string;
  price: string;
  accent: string;
}

const SHOWCASE_EVENTS: readonly ShowcaseEvent[] = [
  {
    kind: 'Concert',
    title: 'Neon Parade Live',
    venue: 'Riverfront Arena',
    date: 'Sat 20 Dec, 8:00 pm',
    price: '₹2,400',
    accent: '#ffb547',
  },
  {
    kind: 'Film',
    title: 'Midnight Premiere',
    venue: 'Orbit Cinemas',
    date: 'Fri 19 Dec, 11:30 pm',
    price: '₹450',
    accent: '#4fd1e8',
  },
  {
    kind: 'Comedy',
    title: 'Laugh Riot Tour',
    venue: 'The Basement Club',
    date: 'Sun 21 Dec, 7:30 pm',
    price: '₹999',
    accent: '#b6e35a',
  },
  {
    kind: 'Sports',
    title: 'City Derby Final',
    venue: 'Metro Stadium',
    date: 'Sun 28 Dec, 6:00 pm',
    price: '₹1,800',
    accent: '#ff6b4a',
  },
];

const JOURNEY_STEPS: readonly [string, string][] = [
  ['Your ticket is on its way', 'It drops in, ready for a night out.'],
  ['Flip it over', 'Venue, date, seat and price on one side.'],
  ['Choose the night', 'Concert, film, comedy or the big game.'],
  ['Seats fill in, row by row', 'Live availability, as it happens.'],
  ['Held for five minutes', 'Your seat is locked while you pay.'],
  ['Paid and stamped', 'Confirmed. Nothing left to do.'],
  ['Torn at the gate', 'Scan the code and walk in.'],
];

const STEP_THRESHOLDS = [0, 0.12, 0.24, 0.4, 0.54, 0.72, 0.84] as const;
const SEAT_ROWS = 6;
const SEAT_COLS = 10;
const CHOSEN_SEAT = { row: 2, col: 5 };
const ROW_LETTERS = 'ABCDEF';

const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));
const segment = (progress: number, start: number, end: number): number =>
  clamp((progress - start) / (end - start));
const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const easedSegment = (progress: number, start: number, end: number): number =>
  easeInOut(segment(progress, start, end));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  c: string;
  a: number;
  va: number;
  life: number;
}

export interface TicketJourneyStageProps {
  ctaHref: string;
  ctaLabel: string;
}

/**
 * Replicates the scroll-driven Encore ticket journey landing page with exact
 * proportions, absolute stage positioning, 3D ticket geometry, seat map, and confetti.
 */
export const TicketJourneyStage = ({ ctaHref, ctaLabel }: TicketJourneyStageProps): JSX.Element => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const confettiFiredRef = useRef(false);

  const [progress, setProgress] = useState(0);
  const [selectedEventOverride, setSelectedEventOverride] = useState<number | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  const prefersReducedMotion = useMemo(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    [],
  );

  const qrCells = useMemo(() => {
    const cells: boolean[] = [];
    for (let i = 0; i < 81; i += 1) {
      const x = i % 9;
      const y = Math.floor(i / 9);
      const finder = (x < 3 && y < 3) || (x > 5 && y < 3) || (x < 3 && y > 5);
      const on = finder
        ? !((x === 1 || x === 7) && y === 1) && !(x === 1 && y === 7)
        : (i * 37 + 11) % 5 < 2;
      cells.push(on);
    }
    return cells;
  }, []);

  const seats = useMemo(() => {
    const list: Array<{ row: number; col: number; isTaken: boolean; isChosen: boolean }> = [];
    for (let r = 0; r < SEAT_ROWS; r += 1) {
      for (let c = 0; c < SEAT_COLS; c += 1) {
        const isChosen = r === CHOSEN_SEAT.row && c === CHOSEN_SEAT.col;
        const isTaken = ((r * 7 + c * 3) % 5 === 0 || (r + c) % 7 === 3) && !isChosen;
        list.push({ row: r, col: c, isTaken, isChosen });
      }
    }
    return list;
  }, []);

  const launchConfetti = useCallback((): void => {
    if (prefersReducedMotion) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const colors = ['#ffb547', '#ff5d8f', '#4fd1e8', '#b6e35a', '#f6ecd9'];
    let particles: ConfettiParticle[] = Array.from({ length: 150 }, (_, i) => ({
      x: canvas.width / 2,
      y: canvas.height / 2,
      vx: (Math.random() - 0.5) * 18,
      vy: -Math.random() * 16 - 4,
      r: Math.random() * 5 + 3,
      c: colors[i % colors.length] ?? '#ffb547',
      a: Math.random() * 6,
      va: (Math.random() - 0.5) * 0.4,
      life: 1,
    }));

    let rafId = 0;
    const step = (): void => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      particles.forEach((p) => {
        p.vy += 0.4;
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.99;
        p.a += p.va;
        p.life -= 0.008;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.a);
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.fillStyle = p.c;
        ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r);
        ctx.restore();
      });
      particles = particles.filter((p) => p.life > 0 && p.y < canvas.height + 20);
      if (particles.length > 0) {
        rafId = window.requestAnimationFrame(step);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };
    rafId = window.requestAnimationFrame(step);
    window.setTimeout(() => window.cancelAnimationFrame(rafId), 4000);
  }, [prefersReducedMotion]);

  useEffect(() => {
    let raf = 0;

    const updateFromScroll = (): void => {
      raf = 0;
      const track = trackRef.current;
      if (!track) {
        return;
      }
      const rect = track.getBoundingClientRect();
      const scrollable = Math.max(1, track.offsetHeight - window.innerHeight);
      const nextProgress = clamp(-rect.top / scrollable);
      setProgress(nextProgress);

      if (nextProgress > 0.9 && !confettiFiredRef.current) {
        confettiFiredRef.current = true;
        launchConfetti();
      } else if (nextProgress < 0.85) {
        confettiFiredRef.current = false;
      }
    };

    const onScroll = (): void => {
      if (raf === 0) {
        raf = window.requestAnimationFrame(updateFromScroll);
      }
    };

    const onResize = (): void => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      onScroll();
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      if (raf !== 0) {
        window.cancelAnimationFrame(raf);
      }
    };
  }, [launchConfetti]);

  const scrollToFraction = (fraction: number): void => {
    const track = trackRef.current;
    if (!track || typeof window.scrollTo !== 'function') {
      setProgress(fraction);
      return;
    }
    const trackTop = track.getBoundingClientRect().top + window.scrollY;
    const scrollable = Math.max(1, track.offsetHeight - window.innerHeight);
    window.scrollTo({
      top: trackTop + scrollable * fraction,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  };

  const derivedEventIndex =
    progress < 0.24 ? 0 : Math.min(3, Math.floor(segment(progress, 0.24, 0.4) * 4));
  const activeEventIndex =
    selectedEventOverride !== null && progress < 0.4 ? selectedEventOverride : derivedEventIndex;
  const activeEvent = SHOWCASE_EVENTS[activeEventIndex] ?? SHOWCASE_EVENTS[0];

  let activeStepIndex = 0;
  STEP_THRESHOLDS.forEach((threshold, index) => {
    if (progress >= threshold) {
      activeStepIndex = index;
    }
  });
  const activeStep = JOURNEY_STEPS[activeStepIndex] ?? JOURNEY_STEPS[0];

  const { width: W, height: H } = viewport;
  const desk = W > 760;
  const a = easedSegment(progress, 0, 0.12);
  const s = easedSegment(progress, 0.36, 0.46);
  const c = easedSegment(progress, 0.76, 0.86);
  const se = s * (1 - c);
  const sx = desk ? -W * 0.26 : 0;
  const sy = desk ? -H * 0.02 : -H * 0.3;
  const sc = desk ? 0.78 : 0.52;

  const tkX = sx * se;
  const tkY = lerp(H * 0.14, 0, a) * (1 - se) + sy * se;
  const tkScale = lerp(1, sc, se) * (1 + 0.14 * c);
  const tkRot = lerp(-6, 0, a);

  const rotateY = 180 * easedSegment(progress, 0.12, 0.24);
  const heroProgress = segment(progress, 0, 0.08);
  const hintOpacity = 1 - segment(progress, 0, 0.03);
  const mapOpacity = segment(progress, 0.38, 0.44) - segment(progress, 0.74, 0.8);
  const mapX = desk ? W * 0.2 : 0;
  const mapY = desk ? 0 : H * 0.1 + (1 - segment(progress, 0.38, 0.44)) * 30;
  const railOpacity = segment(progress, 0.2, 0.25) - segment(progress, 0.4, 0.44);

  const revealedRows = Math.floor(segment(progress, 0.4, 0.5) * (SEAT_ROWS + 0.99));
  const holdSecondsLeft = 300 - Math.round(segment(progress, 0.58, 0.72) * 95);
  const stampProgress = easedSegment(progress, 0.72, 0.755);
  const tearProgress = easedSegment(progress, 0.86, 0.92);
  const isScanning = progress > 0.8 && progress < 0.9;

  const chipClass =
    progress > 0.72 ? 'encore-chip b' : progress > 0.58 ? 'encore-chip h' : 'encore-chip';
  const chipLabel =
    progress > 0.72
      ? 'Seat C6 booked'
      : progress > 0.58
        ? `Seat C6 held for ${Math.floor(holdSecondsLeft / 60)}:${String(holdSecondsLeft % 60).padStart(2, '0')}`
        : progress > 0.54
          ? 'Seat C6 selected'
          : 'Pick a seat';

  return (
    <div style={{ '--acc': activeEvent?.accent ?? '#ffb547' } as CSSProperties}>
      <div ref={trackRef} className="encore-track">
        <section aria-label="Encore interactive ticket preview" className="encore-stage">
          <div aria-hidden="true" className="encore-glow" />

          <div
            className="encore-hero"
            style={{
              opacity: 1 - heroProgress,
              transform: `translateY(${-30 * heroProgress}px)`,
            }}
          >
            <h1>
              <span className="sr-only">Event Ticket Booking — </span>
              Your night out
              <br />
              starts with a ticket.
            </h1>
            <p>Concerts, films, comedy and the big game. Book it in two taps.</p>
          </div>

          <div
            className={`encore-tk${isScanning ? ' encore-qr-scan' : ''}`}
            style={{
              transform: `translate(-50%, -50%) translate(${tkX}px, ${tkY}px) scale(${tkScale}) rotate(${tkRot}deg)`,
            }}
          >
            <div className="encore-bob">
              <div className="encore-tk-in" style={{ transform: `rotateY(${rotateY}deg)` }}>
                <div className="encore-face encore-front">
                  <small>Encore presents</small>
                  <b>
                    ADMIT
                    <br />
                    ONE
                  </b>
                  <i aria-hidden="true" />
                </div>

                <div className="encore-face encore-back">
                  <div className="encore-back-main">
                    <span className="encore-tag">{activeEvent?.kind}</span>
                    <p className="encore-back-title">{activeEvent?.title}</p>
                    <dl>
                      <div>
                        <dt>Venue</dt>
                        <dd>{activeEvent?.venue}</dd>
                      </div>
                      <div>
                        <dt>Date</dt>
                        <dd>{activeEvent?.date}</dd>
                      </div>
                      <div>
                        <dt>Seat</dt>
                        <dd>{progress > 0.54 ? 'C6' : 'Not picked'}</dd>
                      </div>
                      <div>
                        <dt>Price</dt>
                        <dd>{activeEvent?.price}</dd>
                      </div>
                    </dl>
                    <div
                      aria-hidden="true"
                      className="encore-stamp"
                      style={{
                        opacity: Math.min(1, stampProgress * 3),
                        transform: `rotate(-14deg) scale(${lerp(3.2, 1, stampProgress)})`,
                      }}
                    >
                      PAID
                    </div>
                  </div>

                  <div
                    className="encore-stub"
                    style={{
                      transform: `translate(${tearProgress * 16}px, ${tearProgress * (desk ? 34 : 18)}px) rotate(${tearProgress * 14}deg)`,
                    }}
                  >
                    <div
                      aria-hidden="true"
                      className="encore-qr"
                      style={{ opacity: segment(progress, 0.72, 0.78) }}
                    >
                      {qrCells.map((isDark, idx) => (
                        <i key={idx} className={isDark ? 'k' : undefined} />
                      ))}
                    </div>
                    <small>Gate 4</small>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            aria-label="Seat map"
            className="encore-map"
            style={{
              opacity: mapOpacity,
              transform: `translate(-50%, -50%) translate(${mapX}px, ${mapY}px)`,
            }}
          >
            <div className="encore-scr">Stage</div>
            <div>
              {Array.from({ length: SEAT_ROWS }, (_, r) => (
                <div key={r} className="encore-seat-row">
                  <em>{ROW_LETTERS[r]}</em>
                  {seats
                    .filter((seat) => seat.row === r)
                    .map((seat) => {
                      const classes = ['encore-seat'];
                      if (seat.col === 4) classes.push('aisle');
                      if (seat.row < revealedRows) classes.push('on');
                      if (seat.isTaken && progress > 0.5) classes.push('tkn');
                      if (seat.isChosen) {
                        if (progress > 0.72) classes.push('bk');
                        else if (progress > 0.58) classes.push('lock');
                        else if (progress > 0.54) classes.push('sel');
                      }
                      return (
                        <div
                          key={`${seat.row}-${seat.col}`}
                          className={classes.join(' ')}
                          style={{ '--d': `${(seat.row * 3 + seat.col) * 14}ms` } as CSSProperties}
                        />
                      );
                    })}
                </div>
              ))}
            </div>
            <div className={chipClass}>{chipLabel}</div>
          </div>

          <div
            role="group"
            aria-label="Choose an event"
            className="encore-rail"
            style={{
              opacity: railOpacity,
              pointerEvents: railOpacity > 0.05 ? 'auto' : 'none',
            }}
          >
            {SHOWCASE_EVENTS.map((ev, index) => {
              const active = index === activeEventIndex;
              return (
                <button
                  key={ev.kind}
                  type="button"
                  onClick={() => {
                    setSelectedEventOverride(index);
                    scrollToFraction(0.24 + ((index + 0.5) / 4) * 0.16);
                  }}
                  aria-pressed={active}
                  className={active ? 'a' : undefined}
                >
                  {ev.kind}
                </button>
              );
            })}
          </div>

          <div className="encore-hint" style={{ opacity: hintOpacity }}>
            Scroll to follow the ticket
          </div>

          <div key={activeStepIndex} className="encore-cap in2">
            <h2>{activeStep?.[0]}</h2>
            <p>{activeStep?.[1]}</p>
          </div>

          <div aria-hidden="true" className="encore-dots">
            {JOURNEY_STEPS.map((_, index) => (
              <span key={index} className={index === activeStepIndex ? 'a' : undefined} />
            ))}
          </div>

          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-[9]"
          />
        </section>
      </div>

      <section className="encore-end" id="end">
        <h2>That was the fun part. Booking is plain and fast.</h2>
        <p>
          The animation lives here on the landing page. Choosing a seat, holding it for five minutes
          and paying are quiet, simple screens.
        </p>
        <Link className="encore-cta" to={ctaHref}>
          {ctaLabel}
        </Link>
      </section>
    </div>
  );
};
