import path from 'node:path';
import dotenv from 'dotenv';
import { parseConfig } from '../src/config/env';
import { bootstrapServer } from '../src/server';

describe('Environment configuration and startup validation', () => {
  const validDevUrl = 'postgresql://user:pass@localhost:5432/ticket_booking?schema=public';
  const validTestUrl = 'postgresql://user:pass@localhost:5432/ticket_booking_test?schema=public';

  it('parses valid config with defaults for NODE_ENV and PORT', () => {
    const config = parseConfig({
      DATABASE_URL: validDevUrl,
    });

    expect(config).toEqual({
      nodeEnv: 'development',
      port: 3000,
      databaseUrl: validDevUrl,
    });
  });

  it('parses explicit NODE_ENV and PORT', () => {
    const config = parseConfig({
      NODE_ENV: 'production',
      PORT: '8080',
      DATABASE_URL: validDevUrl,
    });

    expect(config).toEqual({
      nodeEnv: 'production',
      port: 8080,
      databaseUrl: validDevUrl,
    });
  });

  it('fails validation for invalid or out-of-range PORT', () => {
    for (const badPort of ['abc', '0', '-1', '65536', '3000.5']) {
      expect(() =>
        parseConfig({
          PORT: badPort,
          DATABASE_URL: validDevUrl,
        }),
      ).toThrow(/PORT/i);
    }
  });

  it('missing or empty DATABASE_URL stops config parsing', () => {
    expect(() => parseConfig({ PORT: '3000', NODE_ENV: 'development' })).toThrow(/DATABASE_URL/);
    expect(() => parseConfig({ PORT: '3000', DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
    expect(() => parseConfig({ PORT: '3000', DATABASE_URL: '   ' })).toThrow(/DATABASE_URL/);
  });

  it('rejects non-PostgreSQL or malformed DATABASE_URL', () => {
    expect(() =>
      parseConfig({ DATABASE_URL: 'mysql://user:pass@localhost:3306/ticket_booking' }),
    ).toThrow(/DATABASE_URL/);
    expect(() => parseConfig({ DATABASE_URL: 'not-a-valid-url' })).toThrow(/DATABASE_URL/);
    expect(() => parseConfig({ DATABASE_URL: 'postgresql://user:pass@localhost:5432/' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('rejects non-_test database URL when NODE_ENV is test', () => {
    expect(() =>
      parseConfig({
        NODE_ENV: 'test',
        DATABASE_URL: validDevUrl,
      }),
    ).toThrow(/_test/);

    const testConfig = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: validTestUrl,
    });
    expect(testConfig.nodeEnv).toBe('test');
    expect(testConfig.databaseUrl).toBe(validTestUrl);
  });

  it('missing DATABASE_URL stops startup before binding a port', async () => {
    const listenSpy = jest.fn();

    await expect(
      bootstrapServer({
        rawEnv: { PORT: '3000', NODE_ENV: 'development' },
        listen: listenSpy,
      }),
    ).rejects.toThrow(/DATABASE_URL/);

    expect(listenSpy).not.toHaveBeenCalled();
  });

  it('loads valid placeholder config from .env.example cleanly via dotenv', () => {
    const parsed: Record<string, string> = {};
    const result = dotenv.config({
      path: path.resolve(__dirname, '../.env.example'),
      processEnv: parsed,
      quiet: true,
    });

    expect(result.error).toBeUndefined();
    const config = parseConfig(parsed);
    expect(config.port).toBe(3000);
    expect(config.nodeEnv).toBe('development');
    expect(config.databaseUrl).toContain('ticket_booking');
  });
});
