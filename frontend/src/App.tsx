import type { JSX } from 'react';

/**
 * Root foundation shell for the Event Ticket Booking frontend.
 */
export const App = (): JSX.Element => {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <section className="max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center shadow-lg">
        <h1 className="text-3xl font-bold tracking-tight">Event Ticket Booking</h1>
        <p className="mt-3 text-sm text-slate-400">
          Frontend foundation initialized with React, TypeScript, and Tailwind CSS.
        </p>
      </section>
    </main>
  );
};
