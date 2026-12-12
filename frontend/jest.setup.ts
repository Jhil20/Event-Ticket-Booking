import '@testing-library/jest-dom';
import { toHaveNoViolations } from 'jest-axe';
import { server } from './tests/mocks/server';

expect.extend(toHaveNoViolations);

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});
