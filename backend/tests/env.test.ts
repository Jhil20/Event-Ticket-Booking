import path from 'node:path';
import dotenv from 'dotenv';
import { parseConfig } from '../src/config/env';
import { bootstrapServer } from '../src/server';

describe('Environment configuration and startup validation', () => {
  const validDevUrl = 'postgresql://user:pass@localhost:5432/ticket_booking?schema=public';
  const validTestUrl = 'postgresql://user:pass@localhost:5432/ticket_booking_test?schema=public';
  const validJwtSecret = 'test-jwt-secret-value';
  const validJwtExpiresIn = '1h';

  it('parses valid config with defaults for NODE_ENV and PORT', () => {
    const config = parseConfig({
      DATABASE_URL: validDevUrl,
      JWT_SECRET: validJwtSecret,
      JWT_EXPIRES_IN: validJwtExpiresIn,
    });

    expect(config).toEqual({
      nodeEnv: 'development',
      port: 3000,
      databaseUrl: validDevUrl,
      jwtSecret: validJwtSecret,
      jwtExpiresIn: validJwtExpiresIn,
    });
  });

  it('parses explicit NODE_ENV, PORT, and valid JWT_EXPIRES_IN formats', () => {
    for (const expiresIn of ['60s', '15m', '1h', '7d', '3600']) {
      const config = parseConfig({
        NODE_ENV: 'production',
        PORT: '8080',
        DATABASE_URL: validDevUrl,
        JWT_SECRET: validJwtSecret,
        JWT_EXPIRES_IN: expiresIn,
      });

      expect(config).toEqual({
        nodeEnv: 'production',
        port: 8080,
        databaseUrl: validDevUrl,
        jwtSecret: validJwtSecret,
        jwtExpiresIn: expiresIn,
      });
    }
  });

  it('fails validation for invalid or out-of-range PORT', () => {
    for (const badPort of ['abc', '0', '-1', '65536', '3000.5']) {
      expect(() =>
        parseConfig({
          PORT: badPort,
          DATABASE_URL: validDevUrl,
          JWT_SECRET: validJwtSecret,
          JWT_EXPIRES_IN: validJwtExpiresIn,
        }),
      ).toThrow(/PORT/i);
    }
  });

  it('missing or empty DATABASE_URL stops config parsing', () => {
    expect(() =>
      parseConfig({
        PORT: '3000',
        NODE_ENV: 'development',
        JWT_SECRET: validJwtSecret,
        JWT_EXPIRES_IN: validJwtExpiresIn,
      }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      parseConfig({
        PORT: '3000',
        DATABASE_URL: '',
        JWT_SECRET: validJwtSecret,
        JWT_EXPIRES_IN: validJwtExpiresIn,
      }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      parseConfig({
        PORT: '3000',
        DATABASE_URL: '   ',
        JWT_SECRET: validJwtSecret,
        JWT_EXPIRES_IN: validJwtExpiresIn,
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('rejects non-PostgreSQL or malformed DATABASE_URL', () => {
    expect(() =>
      parseConfig({
        DATABASE_URL: 'mysql://user:pass@localhost:3306/ticket_booking',
        JWT_SECRET: validJwtSecret,
        JWT_EXPIRES_IN: validJwtExpiresIn,
      }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      parseConfig({
        DATABASE_URL: 'not-a-valid-url',
        JWT_SECRET: validJwtSecret,
        JWT_EXPIRES_IN: validJwtExpiresIn,
      }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      parseConfig({
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/',
        JWT_SECRET: validJwtSecret,
        JWT_EXPIRES_IN: validJwtExpiresIn,
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('rejects non-_test database URL when NODE_ENV is test', () => {
    expect(() =>
      parseConfig({
        NODE_ENV: 'test',
        DATABASE_URL: validDevUrl,
        JWT_SECRET: validJwtSecret,
        JWT_EXPIRES_IN: validJwtExpiresIn,
      }),
    ).toThrow(/_test/);

    const testConfig = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: validTestUrl,
      JWT_SECRET: validJwtSecret,
      JWT_EXPIRES_IN: validJwtExpiresIn,
    });
    expect(testConfig.nodeEnv).toBe('test');
    expect(testConfig.databaseUrl).toBe(validTestUrl);
  });

  it('missing or blank JWT_SECRET stops config parsing and startup before binding a port', async () => {
    for (const badSecret of [undefined, '', '   ']) {
      expect(() =>
        parseConfig({
          PORT: '3000',
          NODE_ENV: 'development',
          DATABASE_URL: validDevUrl,
          JWT_SECRET: badSecret,
          JWT_EXPIRES_IN: validJwtExpiresIn,
        }),
      ).toThrow(/JWT_SECRET/);
    }

    const listenSpy = jest.fn();

    await expect(
      bootstrapServer({
        rawEnv: {
          PORT: '3000',
          NODE_ENV: 'development',
          DATABASE_URL: validDevUrl,
          JWT_EXPIRES_IN: validJwtExpiresIn,
        },
        listen: listenSpy,
      }),
    ).rejects.toThrow(/JWT_SECRET/);

    expect(listenSpy).not.toHaveBeenCalled();
  });

  it('missing or invalid JWT_EXPIRES_IN stops config parsing and startup before binding a port', async () => {
    for (const badExpiresIn of [undefined, '', '   ', '0', '0s', '-1h', '1.5h', 'forever']) {
      expect(() =>
        parseConfig({
          PORT: '3000',
          NODE_ENV: 'development',
          DATABASE_URL: validDevUrl,
          JWT_SECRET: validJwtSecret,
          JWT_EXPIRES_IN: badExpiresIn,
        }),
      ).toThrow(/JWT_EXPIRES_IN/);
    }

    const listenSpy = jest.fn();

    await expect(
      bootstrapServer({
        rawEnv: {
          PORT: '3000',
          NODE_ENV: 'development',
          DATABASE_URL: validDevUrl,
          JWT_SECRET: validJwtSecret,
        },
        listen: listenSpy,
      }),
    ).rejects.toThrow(/JWT_EXPIRES_IN/);

    expect(listenSpy).not.toHaveBeenCalled();
  });

  it('missing DATABASE_URL stops startup before binding a port', async () => {
    const listenSpy = jest.fn();

    await expect(
      bootstrapServer({
        rawEnv: {
          PORT: '3000',
          NODE_ENV: 'development',
          JWT_SECRET: validJwtSecret,
          JWT_EXPIRES_IN: validJwtExpiresIn,
        },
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
    expect(config.jwtSecret.length).toBeGreaterThan(0);
    expect(config.jwtExpiresIn).toBe('1h');
  });
});
