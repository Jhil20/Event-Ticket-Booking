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
 * Interactive scroll-driven Encore ticket journey landing showcase using native
 * scroll progress and CSS 3D transforms without external GSAP/Lenis scripts.
 */
export const TicketJourneyStage = ({ ctaHref, ctaLabel }: TicketJourneyStageProps): JSX.Element => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const confettiFiredRef = useRef(false);

  const [progress, setProgress] = useState(0);
  const [selectedEventOverride, setSelectedEventOverride] = useState<number | null>(null);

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
    let particles: ConfettiParticle[] = Array.from({ length: 120 }, (_, i) => ({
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
        p.life -= 0.01;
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

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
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

  const isDesktop = typeof window === 'undefined' ? true : window.innerWidth > 760;
  const entryT = easedSegment(progress, 0, 0.12);
  const splitT = easedSegment(progress, 0.36, 0.46);
  const centerT = easedSegment(progress, 0.76, 0.86);
  const sideFactor = splitT * (1 - centerT);
  const sideX = isDesktop ? -22 : 0;
  const sideY = isDesktop ? -2 : -22;
  const sideScale = isDesktop ? 0.78 : 0.62;
  const ticketScale = lerp(1, sideScale, sideFactor) * (1 + 0.12 * centerT);
  const ticketRotateY = 180 * easedSegment(progress, 0.12, 0.24);
  const heroOpacity = 1 - segment(progress, 0, 0.08);
  const mapOpacity = segment(progress, 0.38, 0.44) - segment(progress, 0.74, 0.8);
  const railOpacity = progress < 0.2 ? 1 : Math.max(0.25, 1 - segment(progress, 0.4, 0.44));
  const revealedRows = Math.floor(segment(progress, 0.4, 0.5) * (SEAT_ROWS + 0.99));
  const holdSecondsLeft = 300 - Math.round(segment(progress, 0.58, 0.72) * 95);
  const stampProgress = easedSegment(progress, 0.72, 0.755);
  const tearProgress = easedSegment(progress, 0.86, 0.92);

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
      <div ref={trackRef} className="relative min-h-[260vh]">
        <section
          aria-label="Encore interactive ticket preview"
          className="sticky top-16 flex h-[calc(100vh-4rem)] min-h-[560px] flex-col items-center justify-center overflow-hidden bg-[#120d1c] px-4"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 transition-all duration-500"
            style={{
              background:
                'radial-gradient(55% 45% at 50% 55%, color-mix(in srgb, var(--acc) 26%, transparent), transparent 70%)',
            }}
          />

          <div
            className="relative z-10 max-w-3xl text-center transition-opacity"
            style={{ opacity: heroOpacity }}
          >
            <h1 className="text-4xl font-extrabold tracking-tight text-[#f5eee2] sm:text-6xl">
              <span className="mb-3 block text-xs font-semibold tracking-[0.2em] text-[#ffb547] uppercase">
                Encore · Event Ticket Booking
              </span>
              Your night out
              <br />
              starts with a ticket.
            </h1>
            <p className="mx-auto mt-4 max-w-xl text-base text-[#a79fb6] sm:text-lg">
              Concerts, films, comedy and the big game. Book it in two taps.
            </p>
          </div>

          <div className="relative z-10 mt-6 flex w-full max-w-5xl flex-col items-center justify-center gap-8 md:flex-row">
            <div
              className="w-full max-w-[380px] transition-transform duration-150"
              style={{
                perspective: '1400px',
                transform: `translate(${sideX * sideFactor}%, ${lerp(6, 0, entryT) * (1 - sideFactor) + sideY * sideFactor}%) scale(${ticketScale}) rotate(${lerp(-6, 0, entryT)}deg)`,
              }}
            >
              <div
                className="relative aspect-[1.9] w-full transition-transform duration-200"
                style={{
                  transformStyle: 'preserve-3d',
                  transform: `rotateY(${ticketRotateY}deg)`,
                }}
              >
                <div
                  className="encore-ticket-notches absolute inset-0 flex flex-col justify-between rounded-[1.1em] p-6 text-[#1c1426] shadow-2xl"
                  style={
                    {
                      '--notch-bg': '#120d1c',
                      backfaceVisibility: 'hidden',
                      background: 'linear-gradient(135deg, var(--acc), #ff5d8f)',
                    } as CSSProperties
                  }
                >
                  <small className="text-sm font-semibold tracking-wide">Encore presents</small>
                  <b className="text-4xl leading-[0.85] font-extrabold tracking-tighter sm:text-5xl">
                    ADMIT
                    <br />
                    ONE
                  </b>
                  <i aria-hidden="true" className="encore-barcode block" />
                </div>

                <div
                  className="encore-ticket-notches absolute inset-0 flex rounded-[1.1em] bg-[#f6ecd9] text-[#1c1426] shadow-2xl"
                  style={
                    {
                      '--notch-bg': '#120d1c',
                      backfaceVisibility: 'hidden',
                      transform: 'rotateY(180deg)',
                    } as CSSProperties
                  }
                >
                  <div className="relative min-w-0 flex-1 p-5">
                    <span
                      className="inline-block rounded-full px-3 py-0.5 text-xs font-semibold"
                      style={{ backgroundColor: 'var(--acc)' }}
                    >
                      {activeEvent?.kind}
                    </span>
                    <p className="font-display my-2 text-2xl leading-tight font-bold">
                      {activeEvent?.title}
                    </p>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                      <div>
                        <dt className="opacity-65">Venue</dt>
                        <dd className="font-semibold">{activeEvent?.venue}</dd>
                      </div>
                      <div>
                        <dt className="opacity-65">Date</dt>
                        <dd className="font-semibold">{activeEvent?.date}</dd>
                      </div>
                      <div>
                        <dt className="opacity-65">Seat</dt>
                        <dd className="font-semibold">{progress > 0.54 ? 'C6' : 'Not picked'}</dd>
                      </div>
                      <div>
                        <dt className="opacity-65">Price</dt>
                        <dd className="font-semibold">{activeEvent?.price}</dd>
                      </div>
                    </dl>
                    <div
                      aria-hidden="true"
                      className="absolute right-4 bottom-3 rounded border-4 border-[#d62f4b] px-2 py-0.5 text-xl font-extrabold tracking-wider text-[#d62f4b]"
                      style={{
                        opacity: Math.min(1, stampProgress * 3),
                        transform: `rotate(-14deg) scale(${lerp(3.2, 1, stampProgress)})`,
                      }}
                    >
                      PAID
                    </div>
                  </div>

                  <div
                    className={`flex w-[27%] origin-bottom-left flex-col items-center justify-center gap-2 rounded-r-[1.1em] border-l-2 border-dashed border-[#1c142055] bg-[#f6ecd9] p-3 ${
                      progress > 0.8 && progress < 0.9 ? 'encore-qr-scan' : ''
                    }`}
                    style={{
                      transform: `translate(${tearProgress * 16}px, ${tearProgress * 24}px) rotate(${tearProgress * 14}deg)`,
                    }}
                  >
                    <div
                      aria-hidden="true"
                      className="relative grid aspect-square w-full grid-cols-9 gap-px overflow-hidden"
                      style={{ opacity: Math.max(0.2, segment(progress, 0.72, 0.78)) }}
                    >
                      {qrCells.map((isDark, idx) => (
                        <i key={idx} className={isDark ? 'bg-[#1c1426]' : 'bg-transparent'} />
                      ))}
                    </div>
                    <small className="text-[11px] font-semibold">Gate 4</small>
                  </div>
                </div>
              </div>
            </div>

            {mapOpacity > 0.05 && (
              <div
                aria-label="Seat map preview"
                className="w-full max-w-[420px] text-center transition-opacity"
                style={{ opacity: mapOpacity }}
              >
                <div
                  className="mx-[8%] mb-4 h-8 rounded-t-full border-t-2 pt-1.5 text-xs text-[#a79fb6]"
                  style={{
                    borderColor: 'var(--acc)',
                    background: 'linear-gradient(#1d1630, transparent)',
                  }}
                >
                  Stage
                </div>
                <div className="space-y-1.5">
                  {Array.from({ length: SEAT_ROWS }, (_, r) => (
                    <div key={r} className="flex items-center justify-center gap-1.5">
                      <em className="w-4 text-xs text-[#a79fb6] not-italic">{ROW_LETTERS[r]}</em>
                      {seats
                        .filter((seat) => seat.row === r)
                        .map((seat) => {
                          const visible = seat.row < revealedRows;
                          const taken = seat.isTaken && progress > 0.5;
                          const booked = seat.isChosen && progress > 0.72;
                          const locked = seat.isChosen && progress > 0.58 && progress <= 0.72;
                          const selected = seat.isChosen && progress > 0.54 && progress <= 0.58;
                          return (
                            <span
                              key={`${seat.row}-${seat.col}`}
                              className={`h-5 w-5 rounded-t-md rounded-b-sm border transition-all ${
                                seat.col === 4 ? 'mr-2.5' : ''
                              } ${visible ? 'scale-100 opacity-100' : 'scale-50 opacity-0'} ${
                                booked
                                  ? 'border-[#2ecc8f] bg-[#2ecc8f]'
                                  : locked
                                    ? 'border-[#ffb547] bg-[#ffb547]'
                                    : selected
                                      ? 'encore-seat-selected border-[#ffb547] bg-[#ffb547]'
                                      : taken
                                        ? 'border-transparent bg-[#a79fb6]/35'
                                        : 'border-[#ffffff22] bg-[#1d1630]'
                              }`}
                            />
                          );
                        })}
                    </div>
                  ))}
                </div>
                <div className="mt-3 inline-block rounded-full border border-[#ffffff2e] bg-[#1d1630] px-4 py-1.5 text-xs text-[#f5eee2]">
                  {chipLabel}
                </div>
              </div>
            )}
          </div>

          <div
            role="group"
            aria-label="Choose a showcase category"
            className="relative z-10 mt-6 flex flex-wrap justify-center gap-2"
            style={{ opacity: railOpacity }}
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
                  className={`encore-focus rounded-full border px-4 py-1.5 text-sm font-semibold transition ${
                    active
                      ? 'border-transparent bg-[#ffb547] text-[#1c1426]'
                      : 'border-[#ffffff2e] bg-[#1d1630] text-[#f5eee2] hover:bg-[#2a2142]'
                  }`}
                >
                  {ev.kind}
                </button>
              );
            })}
          </div>

          <div className="relative z-10 mt-6 flex w-full max-w-5xl items-end justify-between gap-4 px-2">
            <div className="max-w-md">
              <h2 className="font-display text-xl font-bold text-[#f5eee2] sm:text-3xl">
                {activeStep?.[0]}
              </h2>
              <p className="mt-1 text-sm text-[#a79fb6]">{activeStep?.[1]}</p>
            </div>
            <div aria-hidden="true" className="hidden gap-2 sm:flex">
              {JOURNEY_STEPS.map((_, index) => (
                <span
                  key={index}
                  className={`h-2 w-2 rounded-full transition-transform ${
                    index === activeStepIndex ? 'scale-150 bg-[#ffb547]' : 'bg-[#ffffff2e]'
                  }`}
                />
              ))}
            </div>
          </div>

          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-20"
          />
        </section>
      </div>

      <section className="flex min-h-[55vh] flex-col items-center justify-center px-6 py-20 text-center">
        <h2 className="font-display max-w-xl text-3xl leading-tight font-bold tracking-tight text-[#f5eee2] sm:text-5xl">
          That was the fun part. Booking is plain and fast.
        </h2>
        <p className="mt-4 max-w-md text-base text-[#a79fb6]">
          The animation lives here on the landing page. Choosing a seat, holding it for five minutes
          and paying are quiet, simple screens.
        </p>
        <Link
          to={ctaHref}
          className="encore-focus mt-8 inline-flex min-h-12 items-center rounded-full bg-[#f5eee2] px-7 py-3.5 text-base font-semibold text-[#120d1c] transition hover:bg-[#ffb547]"
        >
          {ctaLabel}
        </Link>
      </section>
    </div>
  );
};
