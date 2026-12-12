import { setupServer } from 'msw/node';
import { handlers } from './handlers';

/**
 * Shared Mock Service Worker server for Node/Jest integration tests.
 */
export const server = setupServer(...handlers);
