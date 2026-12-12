import type { CSSProperties, JSX } from 'react';

export interface EncoreTicketCardProps {
  notchBackground?: string;
  className?: string;
}

/**
 * Static tilted paper ticket preview matching Encore's login/signup split-screen design.
 */
export const EncoreTicketCard = ({
  notchBackground = '#1d1630',
  className = '',
}: EncoreTicketCardProps): JSX.Element => (
  <div
    aria-hidden="true"
    style={{ '--notch-bg': notchBackground } as CSSProperties}
    className={`encore-ticket-notches relative flex aspect-[1.9] w-full max-w-[380px] -rotate-4 rounded-2xl bg-[#f6ecd9] text-[13px] text-[#1c1426] shadow-[0_30px_60px_-24px_rgba(0,0,0,0.75)] ${className}`}
  >
    <div className="min-w-0 flex-1 p-5 sm:px-6">
      <span className="inline-block rounded-full bg-[#ffb547] px-3 py-0.5 text-xs font-semibold">
        Concert
      </span>
      <p className="font-display my-2.5 text-[24px] leading-[1.05] font-bold tracking-tight sm:text-[26px]">
        Neon Parade Live
      </p>
      <p className="text-sm leading-snug opacity-75">
        Riverfront Arena
        <br />
        Sat 20 Dec, 8:00 pm
        <br />
        Seat C6
      </p>
    </div>
    <div className="grid w-[27%] place-items-center border-l-2 border-dashed border-[#1c142055] text-center text-[15px] leading-none font-extrabold">
      ADMIT
      <br />
      ONE
    </div>
  </div>
);
