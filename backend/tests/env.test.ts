import path from 'node:path';
import dotenv from 'dotenv';
import { loadEnv, parsePort } from '../src/config/env';

describe('Environment configuration', () => {
  const originalPort = process.env.PORT;

  afterEach(() => {
    if (originalPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = originalPort;
    }
  });

  it('returns default port 3000 when PORT is undefined or empty', () => {
    expect(parsePort(undefined)).toBe(3000);
    expect(parsePort('')).toBe(3000);
  });

  it('parses valid integer port numbers', () => {
    expect(parsePort('4000')).toBe(4000);
    expect(parsePort('8080')).toBe(8080);
  });

  it('falls back to 3000 for invalid or out-of-range ports', () => {
    expect(parsePort('abc')).toBe(3000);
    expect(parsePort('0')).toBe(3000);
    expect(parsePort('-1')).toBe(3000);
    expect(parsePort('65536')).toBe(3000);
  });

  it('loads PORT from .env.example cleanly via dotenv', () => {
    const parsed: Record<string, string> = {};
    const result = dotenv.config({
      path: path.resolve(__dirname, '../.env.example'),
      processEnv: parsed,
      quiet: true,
    });

    expect(result.error).toBeUndefined();
    expect(parsePort(parsed.PORT)).toBe(3000);
  });

  it('loadEnv loads backend/.env and returns resolved port', () => {
    delete process.env.PORT;
    const config = loadEnv();

    expect(config).toEqual({ port: 3000 });
  });
});
