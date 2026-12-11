import path from 'node:path';
import dotenv from 'dotenv';

export const DEFAULT_PORT = 3000;

/**
 * Parses a port string into a valid TCP port number, falling back to DEFAULT_PORT.
 */
export const parsePort = (rawPort: string | undefined): number => {
  if (!rawPort) {
    return DEFAULT_PORT;
  }

  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    return DEFAULT_PORT;
  }

  return parsed;
};

/**
 * Loads environment variables from backend/.env and returns resolved runtime config.
 */
export const loadEnv = (): { port: number } => {
  dotenv.config({
    path: path.resolve(__dirname, '../../.env'),
    quiet: true,
  });

  return {
    port: parsePort(process.env.PORT),
  };
};
