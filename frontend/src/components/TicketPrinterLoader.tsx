import type { JSX } from 'react';
import { EncoreLoaderShell } from './EncoreLoaders';

export interface TicketPrinterLoaderProps {
  message: string;
  overlay?: boolean;
}

/**
 * Encore thermal ticket-printer loader (customer app start & post-payment only).
 */
export const TicketPrinterLoader = ({
  message,
  overlay = true,
}: TicketPrinterLoaderProps): JSX.Element => (
  <EncoreLoaderShell kind="print" message={message} overlay={overlay}>
    <div className="encore-pn" aria-hidden="true">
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
    </div>
  </EncoreLoaderShell>
);
