import type { JSX } from 'react';

export interface TicketPrinterLoaderProps {
  message: string;
}

/**
 * Encore thermal ticket-printer loading overlay (respects prefers-reduced-motion via CSS).
 */
export const TicketPrinterLoader = ({ message }: TicketPrinterLoaderProps): JSX.Element => (
  <div className="encore-ld" role="status" aria-live="polite">
    <div className="encore-pn">
      <div className="encore-pbody">
        <span className="encore-led" />
        <div className="encore-slot" />
      </div>
      <div className="encore-win">
        <div className="encore-pt">
          <b>Encore</b>
          <i className="encore-l" style={{ width: '80%' }} />
          <i className="encore-l" style={{ width: '55%' }} />
          <i className="encore-l" style={{ width: '68%' }} />
          <div className="encore-bc" />
          <span className="encore-cut" />
        </div>
      </div>
      <p>{message}</p>
    </div>
  </div>
);
