import { assertTestDatabaseUrl, extractDatabaseName } from '../src/db/testGuard';
import { ensureSafeTestEnvironment } from './setup/globalSetup';

describe('Test database safety guard', () => {
  it('extracts database name from PostgreSQL connection URLs', () => {
    expect(extractDatabaseName('postgresql://user:pass@localhost:5432/ticket_booking_test')).toBe(
      'ticket_booking_test',
    );
    expect(
      extractDatabaseName('postgres://user:pass@localhost:5432/ticket_booking?schema=public'),
    ).toBe('ticket_booking');
  });

  it('allows database names ending in _test', () => {
    expect(
      assertTestDatabaseUrl(
        'postgresql://user:pass@localhost:5432/ticket_booking_test?schema=public',
      ),
    ).toBe('ticket_booking_test');
  });

  it('stops when database name does not end in _test', () => {
    expect(() =>
      assertTestDatabaseUrl('postgresql://user:pass@localhost:5432/ticket_booking'),
    ).toThrow(/_test/);

    expect(() =>
      assertTestDatabaseUrl('postgresql://user:pass@localhost:5432/ticket_booking_prod'),
    ).toThrow(/_test/);

    expect(() => assertTestDatabaseUrl('postgresql://user:pass@localhost:5432/')).toThrow();
    expect(() => assertTestDatabaseUrl(undefined)).toThrow(/DATABASE_URL/);
  });

  it('globalSetup guard refuses a non-test database name', () => {
    expect(() =>
      ensureSafeTestEnvironment({
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/ticket_booking',
      }),
    ).toThrow(/_test/);

    expect(() =>
      ensureSafeTestEnvironment({
        DATABASE_URL: undefined,
      }),
    ).toThrow(/DATABASE_URL/);

    expect(
      ensureSafeTestEnvironment({
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/ticket_booking_test',
      }),
    ).toBe('ticket_booking_test');
  });
});
